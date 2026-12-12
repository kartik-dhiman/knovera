from __future__ import annotations

from pathlib import Path
from typing import Callable, Dict, Iterator, List, Optional
from urllib.parse import urlparse

from app.core.config import settings
from app.core.exceptions import BadRequestError
from app.db.sqlite import SQLiteStore
from app.db.vector_store import VectorStore
from app.generation.llm_client import LLMClient
from app.ingestion.embedder import Embedder
from app.schemas.settings import (
    ClearDatabaseResponse,
    DatabaseInspectResponse,
    DatabaseStats,
    EmbeddingsCatalogResponse,
    GeneralSettingsResponse,
    GeneralSettingsUpdateRequest,
    ModelsCatalogResponse,
)
from app.services.database_admin_service import DatabaseAdminService
from app.services.model_catalog_service import ModelCatalogService


class SettingsService:
    """Manages runtime/persisted app settings and delegates model/DB administration."""

    def __init__(
        self,
        sqlite_store: SQLiteStore,
        vector_store: VectorStore,
        llm_client: LLMClient,
        embedder: Embedder | None = None,
        embedder_getter: Optional[Callable[[], Embedder]] = None,
        env_path: Path | None = None,
    ) -> None:
        self.llm = llm_client
        self.embedder = embedder
        self._embedder_getter = embedder_getter
        self.env_path = env_path or Path(".env")
        self.catalog = ModelCatalogService()
        self.db_admin = DatabaseAdminService(sqlite_store, vector_store)

    @staticmethod
    def _validate_ollama_url(raw_url: str) -> str:
        cleaned = raw_url.strip().rstrip("/")
        parsed = urlparse(cleaned)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise BadRequestError("ollama_base_url must be a valid http(s) URL")
        return cleaned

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

    def list_ollama_models(self) -> List[str]:
        return self.catalog.list_ollama_models()

    def get_database_stats(self) -> DatabaseStats:
        return self.db_admin.get_database_stats()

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
            base_url = self._validate_ollama_url(payload.ollama_base_url)
            settings.ollama_base_url = base_url
            self.llm.base_url = base_url
            env_updates["OLLAMA_BASE_URL"] = base_url

        if payload.embedding_model is not None:
            emb = payload.embedding_model.strip()
            if not emb:
                raise BadRequestError("embedding_model cannot be empty")
            target_embedder = self.embedder or (self._embedder_getter() if self._embedder_getter else None)
            if target_embedder is not None:
                target_embedder.set_model(emb)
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

    def get_models_catalog(self) -> ModelsCatalogResponse:
        return self.catalog.get_models_catalog()

    def pull_model_stream(self, model_name: str) -> Iterator[str]:
        return self.catalog.pull_model_stream(model_name)

    def get_embeddings_catalog(self) -> EmbeddingsCatalogResponse:
        return self.catalog.get_embeddings_catalog()

    def pull_embedding_model(self, model_name: str) -> Dict[str, str]:
        return self.catalog.pull_embedding_model(model_name)

    def inspect_database(
        self, tab: str = "documents", limit: int = 50, offset: int = 0
    ) -> DatabaseInspectResponse:
        return self.db_admin.inspect_database(tab=tab, limit=limit, offset=offset)

    def clear_database(self) -> ClearDatabaseResponse:
        return self.db_admin.clear_database()
