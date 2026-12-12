from __future__ import annotations

from fastapi import APIRouter

from app.core.container import container
from app.generation.llm_client import extractive_fallback
from app.retrieval.rag_pipeline import build_citations, prepare_rag_prompt
from app.schemas.query import QueryRequest, QueryResponse

router = APIRouter(prefix="/query", tags=["query"])


@router.post("", response_model=QueryResponse)
def query_docs(payload: QueryRequest) -> QueryResponse:
    chunks, context, prompt, max_tokens = prepare_rag_prompt(
        retriever=container.retriever,
        question=payload.question,
        top_k=payload.top_k,
        citation_mode=payload.citation_mode,
        doc_ids=payload.document_ids,
    )
    answer = container.llm.generate(prompt, max_tokens=max_tokens)

    if not answer:
        answer = extractive_fallback(payload.question, context)

    citations = build_citations(chunks, payload.citation_mode)
    return QueryResponse(answer=answer, citations=citations, used_chunks=len(chunks))
