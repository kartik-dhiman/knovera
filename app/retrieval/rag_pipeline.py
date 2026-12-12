from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from app.db.sqlite import SQLiteStore
from app.generation.prompt_builder import build_messages, is_broad_question
from app.retrieval.context_builder import build_context
from app.retrieval.retriever import RetrievedChunk, Retriever
from app.schemas.query import Citation


def resolve_chat_doc_ids(sqlite: SQLiteStore, chat_row: Dict[str, Any]) -> Optional[List[str]]:
    """Return ready document IDs scoped to a chat's KB or explicit document list."""
    kb_id = chat_row.get("knowledge_base_id")
    if kb_id:
        doc_ids = sqlite.get_knowledge_base_document_ids(kb_id)
        doc_ids = sqlite.filter_existing_ready_document_ids(doc_ids)
    else:
        doc_ids = chat_row.get("document_ids", [])
    return doc_ids or None


def prepare_rag_prompt(
    retriever: Retriever,
    question: str,
    top_k: int,
    citation_mode: bool,
    doc_ids: Optional[List[str]] = None,
) -> Tuple[List[RetrievedChunk], str, List[Dict[str, str]], int]:
    """Retrieve chunks, build context, and construct chat messages with broad-question boosting."""
    broad = is_broad_question(question)
    effective_top_k = max(top_k * 2, 8) if broad else max(top_k, 5)
    effective_budget = 6000 if broad else 4000
    max_tokens = 1024 if broad else 512

    chunks = retriever.retrieve(
        query=question,
        top_k=effective_top_k,
        doc_ids=doc_ids,
    )
    context = build_context(chunks, max_chars=effective_budget)
    messages = build_messages(question, context, citation_mode)
    return chunks, context, messages, max_tokens


def build_citations(chunks: List[RetrievedChunk], citation_mode: bool) -> List[Citation]:
    """Convert retrieved chunks into Citation models when citation mode is enabled."""
    if not citation_mode:
        return []
    return [
        Citation(
            doc_id=c.doc_id,
            doc_name=c.doc_name,
            page=c.page,
            chunk_index=c.chunk_index,
            score=round(c.score, 3),
            excerpt=c.text.strip()[:320],
        )
        for c in chunks
    ]
