from __future__ import annotations

from fastapi import APIRouter

from app.core.container import container

router = APIRouter(prefix="/documents", tags=["documents"])


@router.get("")
def list_documents() -> dict:
    return {"items": container.documents.list_documents()}


@router.delete("/{doc_id}")
def delete_document(doc_id: str) -> dict:
    deleted_id = container.documents.delete_document(doc_id)
    return {"deleted": deleted_id}
