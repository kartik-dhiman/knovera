from __future__ import annotations

import threading
from typing import Any, Callable, Dict, TypeVar

from app.db.sqlite import SQLiteStore
from app.db.vector_store import VectorStore
from app.generation.llm_client import LLMClient
from app.ingestion.embedder import Embedder
from app.ingestion.indexer import IngestionService
from app.retrieval.retriever import Retriever
from app.services.chat_service import ChatService
from app.services.document_service import DocumentService
from app.services.knowledge_base_service import KnowledgeBaseService
from app.services.settings_service import SettingsService

T = TypeVar("T")


class Container:
    """Thread-safe lazy dependency container."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._instances: Dict[str, Any] = {}

    def _get_or_create(self, key: str, factory: Callable[[], T]) -> T:
        if key in self._instances:
            return self._instances[key]
        with self._lock:
            if key not in self._instances:
                self._instances[key] = factory()
            return self._instances[key]

    @property
    def sqlite(self) -> SQLiteStore:
        return self._get_or_create("sqlite", SQLiteStore)

    @property
    def vector(self) -> VectorStore:
        return self._get_or_create("vector", VectorStore)

    @property
    def embedder(self) -> Embedder:
        return self._get_or_create("embedder", Embedder)

    @property
    def ingestion(self) -> IngestionService:
        return self._get_or_create("ingestion", lambda: IngestionService(self.sqlite, self.vector, self.embedder))

    @property
    def retriever(self) -> Retriever:
        return self._get_or_create("retriever", lambda: Retriever(self.vector, self.embedder))

    @property
    def llm(self) -> LLMClient:
        return self._get_or_create("llm", LLMClient)

    @property
    def documents(self) -> DocumentService:
        return self._get_or_create("documents", lambda: DocumentService(self.sqlite, self.vector, self.ingestion))

    @property
    def knowledge_bases(self) -> KnowledgeBaseService:
        return self._get_or_create("knowledge_bases", lambda: KnowledgeBaseService(self.sqlite))

    @property
    def chats(self) -> ChatService:
        return self._get_or_create("chats", lambda: ChatService(self.sqlite, self.retriever, self.llm))

    @property
    def settings(self) -> SettingsService:
        return self._get_or_create(
            "settings",
            lambda: SettingsService(
                self.sqlite,
                self.vector,
                self.llm,
                embedder_getter=lambda: self.embedder,
            ),
        )


container = Container()
