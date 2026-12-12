from __future__ import annotations

import html
import json
import logging
import re
import time
from typing import Dict, Iterator, List, Tuple

import requests

from app.core.config import settings
from app.core.exceptions import BadRequestError
from app.schemas.settings import (
    AvailableEmbeddingInfo,
    AvailableModelInfo,
    EmbeddingsCatalogResponse,
    LocalEmbeddingInfo,
    LocalModelInfo,
    ModelsCatalogResponse,
)

logger = logging.getLogger(__name__)

_LIBRARY_CARD_RE = re.compile(r'<a\s+href="/library/([^"/?#]+)"[^>]*>(.*?)</a>', re.DOTALL)
_LIBRARY_DESC_RE = re.compile(r"<p[^>]*>(.*?)</p>", re.DOTALL)
_LIBRARY_SPAN_RE = re.compile(r"<span[^>]*>(.*?)</span>", re.DOTALL)
_TAG_STRIP_RE = re.compile(r"<[^>]+>")
_CACHE_TTL_SECONDS = 300


class ModelCatalogService:
    """Discovers and downloads local/remote Ollama LLMs and HuggingFace embedding models."""

    def __init__(self) -> None:
        self._ollama_cache: Tuple[float, List[Dict[str, str]]] | None = None
        self._hf_cache: Tuple[float, List[Dict[str, object]]] | None = None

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

    def fetch_remote_library(self, force: bool = False) -> List[Dict[str, str]]:
        now = time.monotonic()
        if not force and self._ollama_cache and (now - self._ollama_cache[0]) < _CACHE_TTL_SECONDS:
            return self._ollama_cache[1]

        try:
            resp = requests.get("https://ollama.com/library", timeout=8)
            resp.raise_for_status()
            body = resp.text
        except Exception as exc:  # noqa: BLE001
            logger.debug("Could not fetch ollama.com/library: %s", exc)
            return self._ollama_cache[1] if self._ollama_cache else []

        results: List[Dict[str, str]] = []
        seen: set[str] = set()
        for name, card_html in _LIBRARY_CARD_RE.findall(body):
            model_name = name.strip()
            if not model_name or model_name in seen:
                continue
            seen.add(model_name)

            desc_match = _LIBRARY_DESC_RE.search(card_html)
            desc = html.unescape(_TAG_STRIP_RE.sub("", desc_match.group(1))).strip() if desc_match else ""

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

        self._ollama_cache = (now, results)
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

    def pull_model_stream(self, model_name: str) -> Iterator[str]:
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

    def fetch_remote_embeddings(self, force: bool = False) -> List[Dict[str, object]]:
        now = time.monotonic()
        if not force and self._hf_cache and (now - self._hf_cache[0]) < _CACHE_TTL_SECONDS:
            return self._hf_cache[1]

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
            return self._hf_cache[1] if self._hf_cache else []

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

        self._hf_cache = (now, results)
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
