from __future__ import annotations

import asyncio
from typing import Any, AsyncIterator, Dict, List, Tuple
from uuid import uuid4

from app.core.config import settings
from app.core.exceptions import BadRequestError, InternalError, NotFoundError
from app.db.sqlite import SQLiteStore
from app.generation.llm_client import LLMClient, extractive_fallback
from app.generation.prompt_builder import sanitize_llm_answer
from app.retrieval.rag_pipeline import build_citations, prepare_rag_prompt, resolve_chat_doc_ids
from app.retrieval.retriever import RetrievedChunk, Retriever
from app.schemas.chat import (
    ChatAskRequest,
    ChatAskResponse,
    ChatCreateRequest,
    ChatDetail,
    ChatMessage,
    ChatSettingsUpdateRequest,
    ChatSummary,
)
from app.schemas.query import Citation


class ChatService:
    """Business logic for chat lifecycle, settings, and RAG question/stream turns."""

    def __init__(self, sqlite_store: SQLiteStore, retriever: Retriever, llm_client: LLMClient) -> None:
        self.sqlite = sqlite_store
        self.retriever = retriever
        self.llm = llm_client

    @staticmethod
    def derive_title(question: str) -> str:
        cleaned = " ".join(question.strip().split())
        if not cleaned:
            return "New chat"
        words = cleaned.split(" ")
        title = cleaned if len(words) <= 2 else " ".join(words[:2])
        return title[:48]

    def _get_row_or_404(self, chat_id: str) -> Dict[str, Any]:
        row = self.sqlite.get_chat(chat_id)
        if not row:
            raise NotFoundError("Chat not found")
        return row

    def list_chats(self, include_inactive: bool = False) -> List[ChatSummary]:
        return [ChatSummary(**row) for row in self.sqlite.list_chats(include_inactive=include_inactive)]

    def create_chat(self, payload: ChatCreateRequest) -> ChatSummary:
        chat_id = str(uuid4())
        title = payload.title or "New chat"
        kb_id = payload.knowledge_base_id
        user_name = (payload.user_name or "User").strip() or "User"
        assistant_name = (payload.assistant_name or "Assistant").strip() or "Assistant"

        if kb_id:
            if not self.sqlite.get_knowledge_base(kb_id):
                raise NotFoundError("Knowledge base not found")
            valid_ids: List[str] = []
        else:
            valid_ids = self.sqlite.filter_existing_ready_document_ids(payload.document_ids)

        self.sqlite.create_chat(
            chat_id=chat_id,
            title=title,
            document_ids=valid_ids,
            knowledge_base_id=kb_id,
            user_name=user_name,
            assistant_name=assistant_name,
            citation_mode=True,
            top_k=settings.retrieval_top_k,
        )
        row = self.sqlite.get_chat(chat_id)
        if not row:
            raise InternalError("Chat was not created")
        return ChatSummary(**row)

    def get_chat_detail(self, chat_id: str) -> ChatDetail:
        row = self._get_row_or_404(chat_id)
        messages = [ChatMessage(**m) for m in self.sqlite.list_chat_messages(chat_id)]
        return ChatDetail(**row, messages=messages)

    def delete_chat(self, chat_id: str) -> Dict[str, str]:
        if not self.sqlite.delete_chat(chat_id):
            raise NotFoundError("Chat not found")
        return {"deleted": chat_id}

    def update_status(self, chat_id: str, status: str) -> ChatSummary:
        if not self.sqlite.update_chat_status(chat_id, status):
            raise NotFoundError("Chat not found")
        return ChatSummary(**self._get_row_or_404(chat_id))

    def update_settings(self, chat_id: str, payload: ChatSettingsUpdateRequest) -> ChatSummary:
        ok = self.sqlite.update_chat_settings(
            chat_id=chat_id,
            title=payload.title,
            user_name=payload.user_name,
            assistant_name=payload.assistant_name,
            citation_mode=payload.citation_mode,
            top_k=payload.top_k,
        )
        if not ok:
            raise NotFoundError("Chat not found")
        return ChatSummary(**self._get_row_or_404(chat_id))

    def prepare_turn(
        self, chat_id: str, question: str, top_k: int, citation_mode: bool
    ) -> Tuple[List[RetrievedChunk], str, str, int]:
        """Validate active chat, persist user question, and build RAG prompt."""
        row = self._get_row_or_404(chat_id)
        if row.get("status") == "inactive":
            raise BadRequestError("Chat is inactive. Reactivate it before querying.")

        if row.get("title") in {"New chat", "New KB Chat"}:
            self.sqlite.update_chat_title(chat_id, self.derive_title(question))

        self.sqlite.add_chat_message(chat_id, role="user", content=question)
        doc_ids = resolve_chat_doc_ids(self.sqlite, row)
        return prepare_rag_prompt(
            retriever=self.retriever,
            question=question,
            top_k=top_k,
            citation_mode=citation_mode,
            doc_ids=doc_ids,
        )

    def finalize_turn(
        self,
        chat_id: str,
        question: str,
        answer: str,
        context: str,
        chunks: List[RetrievedChunk],
        citation_mode: bool,
    ) -> Tuple[str, List[Citation], List[ChatMessage]]:
        """Sanitize answer, apply fallback if needed, persist assistant answer + citations, and return history."""
        sanitized = sanitize_llm_answer(answer)
        final_answer = sanitized or extractive_fallback(question, context)
        citations = build_citations(chunks, citation_mode)
        self.sqlite.add_chat_message(
            chat_id,
            role="assistant",
            content=final_answer,
            citations=[c.model_dump() for c in citations],
        )
        messages = [ChatMessage(**m) for m in self.sqlite.list_chat_messages(chat_id)]
        return final_answer, citations, messages

    def ask(self, chat_id: str, payload: ChatAskRequest) -> ChatAskResponse:
        chunks, context, prompt, max_tokens = self.prepare_turn(
            chat_id=chat_id,
            question=payload.question,
            top_k=payload.top_k,
            citation_mode=payload.citation_mode,
        )
        answer = self.llm.generate(prompt, max_tokens=max_tokens)
        final_answer, citations, messages = self.finalize_turn(
            chat_id=chat_id,
            question=payload.question,
            answer=answer,
            context=context,
            chunks=chunks,
            citation_mode=payload.citation_mode,
        )
        return ChatAskResponse(
            answer=final_answer,
            citations=[c.model_dump() for c in citations],
            used_chunks=len(chunks),
            chat_id=chat_id,
            messages=messages,
        )

    async def stream_tokens(self, prompt: str, max_tokens: int) -> AsyncIterator[str]:
        """Bridge blocking LLM stream into asyncio without blocking the event loop."""
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[str | None] = asyncio.Queue()

        def _produce() -> None:
            try:
                for token in self.llm.generate_stream(prompt, max_tokens=max_tokens):
                    loop.call_soon_threadsafe(queue.put_nowait, token)
            finally:
                loop.call_soon_threadsafe(queue.put_nowait, None)

        producer = loop.run_in_executor(None, _produce)
        while True:
            token = await queue.get()
            if token is None:
                break
            yield token
        await producer
