from __future__ import annotations

import asyncio
import logging
from typing import Dict, List

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from app.core.container import container
from app.core.exceptions import AppError
from app.schemas.chat import (
    ChatAskRequest,
    ChatAskResponse,
    ChatCreateRequest,
    ChatDetail,
    ChatSettingsUpdateRequest,
    ChatStatusUpdateRequest,
    ChatSummary,
)

router = APIRouter(prefix="/chats", tags=["chats"])
logger = logging.getLogger(__name__)


@router.get("", response_model=List[ChatSummary])
def list_chats(include_inactive: bool = Query(False)) -> List[ChatSummary]:
    return container.chats.list_chats(include_inactive=include_inactive)


@router.post("", response_model=ChatSummary)
def create_chat(payload: ChatCreateRequest) -> ChatSummary:
    return container.chats.create_chat(payload)


@router.get("/{chat_id}", response_model=ChatDetail)
def get_chat(chat_id: str) -> ChatDetail:
    return container.chats.get_chat_detail(chat_id)


@router.post("/{chat_id}/ask", response_model=ChatAskResponse)
def ask_chat(chat_id: str, payload: ChatAskRequest) -> ChatAskResponse:
    return container.chats.ask(chat_id, payload)


@router.websocket("/ws/{chat_id}")
async def chat_websocket(websocket: WebSocket, chat_id: str) -> None:
    """WebSocket endpoint for streaming chat responses and citations."""
    await websocket.accept()
    loop = asyncio.get_running_loop()

    try:
        while True:
            raw_msg = await websocket.receive_json()
            try:
                req = ChatAskRequest.model_validate(raw_msg)
            except ValidationError as exc:
                await websocket.send_json({"error": exc.errors()[0].get("msg", "Invalid request")})
                continue

            question = req.question.strip()
            if not question:
                await websocket.send_json({"error": "Question cannot be empty"})
                continue

            await websocket.send_json({"type": "info", "message": "retrieving context"})
            try:
                chunks, context, prompt, stream_max_tokens = await loop.run_in_executor(
                    None,
                    container.chats.prepare_turn,
                    chat_id,
                    question,
                    req.top_k,
                    req.citation_mode,
                )
            except AppError as exc:
                await websocket.send_json({"error": exc.message})
                continue

            await websocket.send_json({"type": "info", "message": "generating answer"})
            answer = ""
            async for token in container.chats.stream_tokens(prompt, max_tokens=stream_max_tokens):
                answer += token
                await websocket.send_json({"type": "token", "content": token})

            had_tokens = bool(answer)
            final_answer, citations, messages = container.chats.finalize_turn(
                chat_id=chat_id,
                question=question,
                answer=answer,
                context=context,
                chunks=chunks,
                citation_mode=req.citation_mode,
            )
            if not had_tokens:
                await websocket.send_json({"type": "token", "content": final_answer})

            await websocket.send_json({
                "type": "complete",
                "answer": final_answer,
                "citations": [c.model_dump() for c in citations],
                "used_chunks": len(chunks),
                "chat_id": chat_id,
                "messages": [m.model_dump() for m in messages],
            })
    except WebSocketDisconnect:
        logger.info("WebSocket disconnected for chat %s", chat_id)
    except Exception as exc:  # noqa: BLE001
        logger.error("WebSocket handler exception for chat %s: %s", chat_id, exc, exc_info=True)


@router.delete("/{chat_id}")
def delete_chat(chat_id: str) -> Dict[str, str]:
    return container.chats.delete_chat(chat_id)


@router.patch("/{chat_id}/status", response_model=ChatSummary)
def update_chat_status(chat_id: str, payload: ChatStatusUpdateRequest) -> ChatSummary:
    return container.chats.update_status(chat_id, payload.status)


@router.patch("/{chat_id}/settings", response_model=ChatSummary)
def update_chat_settings(chat_id: str, payload: ChatSettingsUpdateRequest) -> ChatSummary:
    return container.chats.update_settings(chat_id, payload)
