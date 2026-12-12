from __future__ import annotations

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


class Container:
    def __init__(self) -> None:
        self.sqlite = SQLiteStore()
        self.vector = VectorStore()
        self.embedder = Embedder()
        self.ingestion = IngestionService(self.sqlite, self.vector, self.embedder)
        self.retriever = Retriever(self.vector, self.embedder)
        self.llm = LLMClient()

        self.documents = DocumentService(self.sqlite, self.vector, self.ingestion)
        self.knowledge_bases = KnowledgeBaseService(self.sqlite)
        self.chats = ChatService(self.sqlite, self.retriever, self.llm)
        self.settings = SettingsService(self.sqlite, self.vector, self.llm, embedder=self.embedder)


container = Container()
