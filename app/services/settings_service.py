from __future__ import annotations

import html
import json
import logging
import re
from pathlib import Path
from typing import Dict, Iterator, List

import requests

from app.core.config import settings
from app.core.exceptions import BadRequestError
from app.db.sqlite import SQLiteStore
from app.db.vector_store import VectorStore
from app.generation.llm_client import LLMClient
from app.ingestion.embedder import Embedder
from app.schemas.settings import (
    AvailableEmbeddingInfo,
    AvailableModelInfo,
    ClearDatabaseResponse,
    DatabaseInspectResponse,
    DatabaseStats,
    EmbeddingsCatalogResponse,
    GeneralSettingsResponse,
    GeneralSettingsUpdateRequest,
    LocalEmbeddingInfo,
    LocalModelInfo,
    ModelsCatalogResponse,
)

logger = logging.getLogger(__name__)

_LIBRARY_CARD_RE = re.compile(
    r'<a\s+href="/library/([^"/?#]+)"[^>]*>(.*?)</a>',
    re.DOTALL,
)
_LIBRARY_DESC_RE = re.compile(r"<p[^>]*>(.*?)</p>", re.DOTALL)
_LIBRARY_SPAN_RE = re.compile(r"<span[^>]*>(.*?)</span>", re.DOTALL)
_TAG_STRIP_RE = re.compile(r"<[^>]+>")


class SettingsService:
    """Manages runtime/persisted app settings, Ollama model discovery, and DB reset."""

    def __init__(
        self,
        sqlite_store: SQLiteStore,
        vector_store: VectorStore,
        llm_client: LLMClient,
        embedder: Embedder | None = None,
        env_path: Path | None = None,
    ) -> None:
        self.sqlite = sqlite_store
        self.vector = vector_store
        self.llm = llm_client
        self.embedder = embedder
        self.env_path = env_path or Path(".env")

    def list_local_models_detailed(self) -> List[LocalModelInfo]:
        base_url = settings.ollama_base_url.rstrip("/")
        items: List[LocalModelInfo] = []
        try:
            resp = requests.get(f"{base_url}/api/tags", timeout=3)
            resp.raise_for_status()
            for m in resp.json().get("models", []):
                name = (m.get("name") or "").strip()
                if not name:
                    continue
                size_bytes = m.get("size") or 0
                size_gb = f"{size_bytes / (1024 ** 3):.1f} GB" if size_bytes else "—"
                details = m.get("details") or {}
                digest = (m.get("digest") or "").replace("sha256:", "")[:12]
                modified = (m.get("modified_at") or "")[:19].replace("T", " ")
                items.append(
                    LocalModelInfo(
                        name=name,
                        digest=digest,
                        size_gb=size_gb,
                        parameter_size=details.get("parameter_size") or "—",
                        quantization=details.get("quantization_level") or "—",
                        family=details.get("family") or "",
                        format=details.get("format") or "",
                        modified_at=modified,
                    )
                )
        except Exception as exc:  # noqa: BLE001
            logger.debug("Could not fetch Ollama models from %s: %s", base_url, exc)
        return items

    def list_ollama_models(self) -> List[str]:
        models = [m.name for m in self.list_local_models_detailed()]
        if settings.ollama_model and settings.ollama_model not in models:
            models.insert(0, settings.ollama_model)
        return models

    def fetch_remote_library(self) -> List[Dict[str, str]]:
        """Fetch live model catalog from ollama.com/library with zero hardcoded items."""
        try:
            resp = requests.get("https://ollama.com/library", timeout=8)
            resp.raise_for_status()
            body = resp.text
        except Exception as exc:  # noqa: BLE001
            logger.debug("Could not fetch ollama.com/library: %s", exc)
            return []

        results: List[Dict[str, str]] = []
        seen: set[str] = set()
        for name, card_html in _LIBRARY_CARD_RE.findall(body):
            model_name = name.strip()
            if not model_name or model_name in seen:
                continue
            seen.add(model_name)

            desc_match = _LIBRARY_DESC_RE.search(card_html)
            desc = ""
            if desc_match:
                desc = html.unescape(_TAG_STRIP_RE.sub("", desc_match.group(1))).strip()

            spans = [
                html.unescape(_TAG_STRIP_RE.sub("", s)).strip()
                for s in _LIBRARY_SPAN_RE.findall(card_html)
            ]
            sizes = [s for s in spans if re.fullmatch(r"\d+(?:\.\d+)?b", s)]
            caps = [s for s in spans if s in {"tools", "vision", "thinking", "embedding"}]

            results.append({
                "name": model_name,
                "parameters": ", ".join(sizes[:4]) if sizes else "latest",
                "size_gb": ", ".join(caps) if caps else "ollama",
                "description": desc,
            })
        return results

    def get_models_catalog(self) -> ModelsCatalogResponse:
        local = self.list_local_models_detailed()
        local_bases = {m.name.split(":", 1)[0] for m in local}
        local_exact = {m.name for m in local}
        available = [
            AvailableModelInfo(
                name=entry["name"],
                parameters=entry["parameters"],
                size_gb=entry["size_gb"],
                description=entry["description"],
                installed=(entry["name"] in local_exact or entry["name"] in local_bases),
            )
            for entry in self.fetch_remote_library()
        ]
        return ModelsCatalogResponse(
            active_model=settings.ollama_model,
            local_models=local,
            available_models=available,
        )

    def list_local_embeddings(self) -> List[LocalEmbeddingInfo]:
        try:
            from huggingface_hub import scan_cache_dir

            cache_info = scan_cache_dir()
            items = [
                LocalEmbeddingInfo(name=repo.repo_id, size_on_disk=repo.size_on_disk_str)
                for repo in sorted(cache_info.repos, key=lambda r: r.repo_id.lower())
                if repo.repo_type == "model"
            ]
        except Exception as exc:  # noqa: BLE001
            logger.debug("Could not scan HF cache: %s", exc)
            items = []

        if settings.embedding_model and all(i.name != settings.embedding_model for i in items):
            items.insert(0, LocalEmbeddingInfo(name=settings.embedding_model, size_on_disk="active"))
        return items

    def fetch_remote_embeddings(self) -> List[Dict[str, object]]:
        """Fetch live sentence-transformers models from HuggingFace Hub API."""
        try:
            resp = requests.get(
                "https://huggingface.co/api/models",
                params={
                    "pipeline_tag": "feature-extraction",
                    "library": "sentence-transformers",
                    "sort": "downloads",
                    "direction": "-1",
                    "limit": 40,
                },
                timeout=8,
            )
            resp.raise_for_status()
            rows = resp.json()
        except Exception as exc:  # noqa: BLE001
            logger.debug("Could not fetch HuggingFace embedding models: %s", exc)
            return []

        results: List[Dict[str, object]] = []
        for row in rows:
            model_id = (row.get("id") or row.get("modelId") or "").strip()
            if not model_id:
                continue
            raw_tags = [
                t for t in (row.get("tags") or [])
                if t in {"en", "multilingual", "onnx", "safetensors"} or len(t) == 2
            ]
            results.append({
                "name": model_id,
                "downloads": int(row.get("downloads") or 0),
                "likes": int(row.get("likes") or 0),
                "tags": raw_tags[:4],
            })
        return results

    def get_embeddings_catalog(self) -> EmbeddingsCatalogResponse:
        local = self.list_local_embeddings()
        local_names = {m.name for m in local}
        available = [
            AvailableEmbeddingInfo(
                name=str(entry["name"]),
                downloads=int(entry["downloads"]),
                likes=int(entry["likes"]),
                tags=list(entry["tags"]),
                installed=str(entry["name"]) in local_names,
            )
            for entry in self.fetch_remote_embeddings()
        ]
        return EmbeddingsCatalogResponse(
            active_model=settings.embedding_model,
            local_models=local,
            available_models=available,
        )

    def pull_embedding_model(self, model_name: str) -> Dict[str, str]:
        model = model_name.strip()
        if not model:
            raise BadRequestError("Embedding model name cannot be empty")
        try:
            from sentence_transformers import SentenceTransformer

            SentenceTransformer(model)
        except Exception as exc:  # noqa: BLE001
            raise BadRequestError(f"Failed to download embedding model '{model}': {exc}") from exc
        return {"downloaded": model}

    def get_database_stats(self) -> DatabaseStats:
        counts = self.sqlite.get_stats()
        return DatabaseStats(
            sqlite_path=settings.sqlite_path,
            chroma_dir=settings.chroma_dir,
            upload_dir=settings.upload_dir,
            documents=counts["documents"],
            knowledge_bases=counts["knowledge_bases"],
            chats=counts["chats"],
            vector_chunks=self.vector.count(),
        )

    def get_settings(self) -> GeneralSettingsResponse:
        return GeneralSettingsResponse(
            ollama_model=settings.ollama_model,
            ollama_base_url=settings.ollama_base_url,
            available_models=self.list_ollama_models(),
            retrieval_top_k=settings.retrieval_top_k,
            max_context_chars=settings.max_context_chars,
            chunk_size=settings.chunk_size,
            chunk_overlap=settings.chunk_overlap,
            embedding_model=settings.embedding_model,
            database=self.get_database_stats(),
        )

    def _persist_env(self, updates: Dict[str, str]) -> None:
        if not updates:
            return
        lines = self.env_path.read_text(encoding="utf-8").splitlines() if self.env_path.exists() else []
        remaining = dict(updates)
        new_lines: List[str] = []

        for line in lines:
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in line:
                new_lines.append(line)
                continue
            key = line.split("=", 1)[0].strip()
            if key in remaining:
                new_lines.append(f"{key}={remaining.pop(key)}")
            else:
                new_lines.append(line)

        for key, value in remaining.items():
            new_lines.append(f"{key}={value}")

        self.env_path.write_text("\n".join(new_lines) + "\n", encoding="utf-8")

    def update_settings(self, payload: GeneralSettingsUpdateRequest) -> GeneralSettingsResponse:
        new_chunk_size = payload.chunk_size if payload.chunk_size is not None else settings.chunk_size
        new_chunk_overlap = payload.chunk_overlap if payload.chunk_overlap is not None else settings.chunk_overlap
        if new_chunk_overlap >= new_chunk_size:
            raise BadRequestError("chunk_overlap must be smaller than chunk_size")

        env_updates: Dict[str, str] = {}

        if payload.ollama_model is not None:
            model = payload.ollama_model.strip()
            if not model:
                raise BadRequestError("ollama_model cannot be empty")
            settings.ollama_model = model
            self.llm.model = model
            env_updates["OLLAMA_MODEL"] = model

        if payload.ollama_base_url is not None:
            base_url = payload.ollama_base_url.strip().rstrip("/")
            if not base_url:
                raise BadRequestError("ollama_base_url cannot be empty")
            settings.ollama_base_url = base_url
            self.llm.base_url = base_url
            env_updates["OLLAMA_BASE_URL"] = base_url

        if payload.embedding_model is not None:
            emb = payload.embedding_model.strip()
            if not emb:
                raise BadRequestError("embedding_model cannot be empty")
            if self.embedder is not None:
                self.embedder.set_model(emb)
            settings.embedding_model = emb
            env_updates["EMBEDDING_MODEL"] = emb

        if payload.retrieval_top_k is not None:
            settings.retrieval_top_k = payload.retrieval_top_k
            env_updates["RETRIEVAL_TOP_K"] = str(payload.retrieval_top_k)

        if payload.max_context_chars is not None:
            settings.max_context_chars = payload.max_context_chars
            env_updates["MAX_CONTEXT_CHARS"] = str(payload.max_context_chars)

        if payload.chunk_size is not None:
            settings.chunk_size = new_chunk_size
            env_updates["CHUNK_SIZE"] = str(new_chunk_size)

        if payload.chunk_overlap is not None:
            settings.chunk_overlap = new_chunk_overlap
            env_updates["CHUNK_OVERLAP"] = str(new_chunk_overlap)

        self._persist_env(env_updates)
        return self.get_settings()

    def inspect_database(
        self, tab: str = "documents", limit: int = 50, offset: int = 0
    ) -> DatabaseInspectResponse:
        stats = self.get_database_stats()
        if tab == "documents":
            items = [
                {
                    "id": d["id"],
                    "name": d["name"],
                    "status": d["status"],
                    "chunk_count": d.get("chunk_count", 0),
                }
                for d in self.sqlite.list_documents(limit=limit, offset=offset)
            ]
            total = stats.documents
        elif tab == "knowledge_bases":
            items = [
                {
                    "id": kb["id"],
                    "name": kb["name"],
                    "embedding_model": kb.get("embedding_model", ""),
                    "llm_model": kb.get("llm_model", ""),
                    "document_count": kb["document_count"],
                    "document_names": kb["document_names"],
                }
                for kb in self.sqlite.list_knowledge_bases(limit=limit, offset=offset)
            ]
            total = stats.knowledge_bases
        elif tab == "chats":
            items = [
                {
                    "id": c["id"],
                    "title": c["title"],
                    "status": c["status"],
                    "knowledge_base_name": c.get("knowledge_base_name"),
                }
                for c in self.sqlite.list_chats(include_inactive=True, limit=limit, offset=offset)
            ]
            total = stats.chats
        elif tab == "chunks":
            items = self.vector.list_chunks(limit=limit, offset=offset)
            total = stats.vector_chunks
        else:
            raise BadRequestError("Invalid database tab")

        return DatabaseInspectResponse(
            database=stats,
            tab=tab,
            total=total,
            limit=limit,
            offset=offset,
            items=items,
        )

    def clear_database(self) -> ClearDatabaseResponse:
        self.vector.clear()
        self.sqlite.clear_all()

        upload_dir = Path(settings.upload_dir)
        if upload_dir.exists():
            for item in upload_dir.iterdir():
                if item.is_file():
                    item.unlink()

        return ClearDatabaseResponse(cleared=True, database=self.get_database_stats())

    def pull_model_stream(self, model_name: str) -> Iterator[str]:
        """Stream Ollama pull progress as NDJSON lines."""
        model = model_name.strip()
        if not model:
            raise BadRequestError("Model name cannot be empty")

        base_url = settings.ollama_base_url.rstrip("/")
        try:
            with requests.post(
                f"{base_url}/api/pull",
                json={"model": model, "stream": True},
                stream=True,
                timeout=600,
            ) as resp:
                resp.raise_for_status()
                for line in resp.iter_lines(chunk_size=1):
                    if not line:
                        continue
                    text = line.decode("utf-8", errors="replace") if isinstance(line, bytes) else line
                    yield text + "\n"
        except Exception as exc:  # noqa: BLE001
            yield json.dumps({"error": f"{type(exc).__name__}: {exc}"}) + "\n"
