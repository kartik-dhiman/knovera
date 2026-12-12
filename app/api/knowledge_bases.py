from __future__ import annotations

from typing import Dict, List

from fastapi import APIRouter

from app.core.container import container
from app.schemas.knowledge_base import (
    KnowledgeBaseCreateRequest,
    KnowledgeBaseEditRequest,
    KnowledgeBaseSummary,
    KnowledgeBaseUpdateRequest,
)

router = APIRouter(prefix="/knowledge-bases", tags=["knowledge-bases"])


@router.get("", response_model=List[KnowledgeBaseSummary])
def list_knowledge_bases() -> List[KnowledgeBaseSummary]:
    return container.knowledge_bases.list_knowledge_bases()


@router.post("", response_model=KnowledgeBaseSummary)
def create_knowledge_base(payload: KnowledgeBaseCreateRequest) -> KnowledgeBaseSummary:
    return container.knowledge_bases.create_knowledge_base(payload)


@router.get("/{kb_id}", response_model=KnowledgeBaseSummary)
def get_knowledge_base(kb_id: str) -> KnowledgeBaseSummary:
    return container.knowledge_bases.get_knowledge_base(kb_id)


@router.post("/{kb_id}/documents", response_model=KnowledgeBaseSummary)
def add_documents_to_knowledge_base(kb_id: str, payload: KnowledgeBaseUpdateRequest) -> KnowledgeBaseSummary:
    return container.knowledge_bases.add_documents(kb_id, payload)


@router.patch("/{kb_id}", response_model=KnowledgeBaseSummary)
def edit_knowledge_base(kb_id: str, payload: KnowledgeBaseEditRequest) -> KnowledgeBaseSummary:
    return container.knowledge_bases.update_knowledge_base(kb_id, payload)


@router.delete("/{kb_id}")
def delete_knowledge_base(kb_id: str) -> Dict[str, str]:
    return container.knowledge_bases.delete_knowledge_base(kb_id)
