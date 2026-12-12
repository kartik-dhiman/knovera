from __future__ import annotations

from typing import Dict, List
from uuid import uuid4

from app.core.config import settings
from app.core.exceptions import InternalError, NotFoundError
from app.db.sqlite import SQLiteStore
from app.schemas.knowledge_base import (
    KnowledgeBaseCreateRequest,
    KnowledgeBaseEditRequest,
    KnowledgeBaseSummary,
    KnowledgeBaseUpdateRequest,
)


class KnowledgeBaseService:
    """Business logic for creating, updating, listing, and deleting knowledge bases."""

    def __init__(self, sqlite_store: SQLiteStore) -> None:
        self.sqlite = sqlite_store

    def _get_or_404(self, kb_id: str) -> KnowledgeBaseSummary:
        kb = self.sqlite.get_knowledge_base(kb_id)
        if not kb:
            raise NotFoundError("Knowledge base not found")
        return KnowledgeBaseSummary(**kb)

    def list_knowledge_bases(self) -> List[KnowledgeBaseSummary]:
        return [KnowledgeBaseSummary(**row) for row in self.sqlite.list_knowledge_bases()]

    def create_knowledge_base(self, payload: KnowledgeBaseCreateRequest) -> KnowledgeBaseSummary:
        valid_doc_ids = self.sqlite.filter_existing_ready_document_ids(payload.document_ids)
        kb_id = str(uuid4())
        self.sqlite.create_knowledge_base(
            kb_id=kb_id,
            name=payload.name.strip(),
            document_ids=valid_doc_ids,
            embedding_model=settings.embedding_model,
            llm_model=settings.ollama_model,
        )
        kb = self.sqlite.get_knowledge_base(kb_id)
        if not kb:
            raise InternalError("Knowledge base creation failed")
        return KnowledgeBaseSummary(**kb)

    def get_knowledge_base(self, kb_id: str) -> KnowledgeBaseSummary:
        return self._get_or_404(kb_id)

    def add_documents(self, kb_id: str, payload: KnowledgeBaseUpdateRequest) -> KnowledgeBaseSummary:
        self._get_or_404(kb_id)
        valid_doc_ids = self.sqlite.filter_existing_ready_document_ids(payload.document_ids)
        self.sqlite.add_documents_to_knowledge_base(kb_id=kb_id, document_ids=valid_doc_ids)
        return self._get_or_404(kb_id)

    def update_knowledge_base(self, kb_id: str, payload: KnowledgeBaseEditRequest) -> KnowledgeBaseSummary:
        self._get_or_404(kb_id)
        valid_doc_ids = self.sqlite.filter_existing_ready_document_ids(payload.document_ids)
        if not self.sqlite.update_knowledge_base(kb_id=kb_id, name=payload.name, document_ids=valid_doc_ids):
            raise NotFoundError("Knowledge base not found")
        return self._get_or_404(kb_id)

    def delete_knowledge_base(self, kb_id: str) -> Dict[str, str]:
        kb = self._get_or_404(kb_id)
        if not self.sqlite.delete_knowledge_base(kb_id):
            raise InternalError("Failed to delete knowledge base")
        return {"deleted": kb_id, "name": kb.name}
