from __future__ import annotations

import json
import logging
from typing import Any, Dict, List, Optional, Union

import requests

from app.core.config import settings

logger = logging.getLogger(__name__)


class LLMClient:
    def __init__(self) -> None:
        self.base_url = settings.ollama_base_url.rstrip("/")
        self.model = settings.ollama_model
        self.session = requests.Session()

    def _build_payload(
        self, prompt_or_messages: Union[str, List[Dict[str, str]]], stream: bool, max_tokens: int
    ) -> Dict[str, Any]:
        messages = (
            prompt_or_messages
            if isinstance(prompt_or_messages, list)
            else [{"role": "user", "content": prompt_or_messages}]
        )
        return {
            "model": self.model,
            "messages": messages,
            "stream": stream,
            "think": False,
            "options": {
                "num_predict": max_tokens,
                "temperature": 0.0,
            },
        }

    @staticmethod
    def _truncate_prompt(prompt: str, limit: int = 4000) -> str:
        if len(prompt) <= limit:
            return prompt
        marker = "\n\nQuestion:"
        idx = prompt.find(marker)
        if idx != -1 and len(prompt) - idx < limit:
            head_budget = limit - (len(prompt) - idx)
            return prompt[:head_budget] + prompt[idx:]
        return prompt[:limit]

    @staticmethod
    def _prompt_len(prompt_or_messages: Union[str, List[Dict[str, str]]]) -> int:
        if isinstance(prompt_or_messages, str):
            return len(prompt_or_messages)
        return sum(len(m.get("content", "")) for m in prompt_or_messages)

    @staticmethod
    def _truncate_payload(
        prompt_or_messages: Union[str, List[Dict[str, str]]], limit: int = 4000
    ) -> Union[str, List[Dict[str, str]]]:
        if isinstance(prompt_or_messages, str):
            return LLMClient._truncate_prompt(prompt_or_messages, limit=limit)
        truncated: List[Dict[str, str]] = []
        for msg in prompt_or_messages:
            if msg.get("role") == "user" and len(msg.get("content", "")) > limit:
                truncated.append({"role": "user", "content": msg["content"][:limit]})
            else:
                truncated.append(msg)
        return truncated

    @staticmethod
    def _should_retry(exc: Exception, prompt_or_messages: Union[str, List[Dict[str, str]]], _retry: bool) -> bool:
        if _retry or LLMClient._prompt_len(prompt_or_messages) <= 4000:
            return False
        if isinstance(exc, requests.HTTPError):
            status = exc.response.status_code if exc.response is not None else None
            return status == 500
        return True

    def generate(
        self, prompt: Union[str, List[Dict[str, str]]], _retry: bool = False, max_tokens: int = 512
    ) -> str:
        """Generate text from the LLM, retrying once with a shortened prompt on failure."""
        payload = self._build_payload(prompt, stream=False, max_tokens=max_tokens)

        try:
            resp = self.session.post(f"{self.base_url}/api/chat", json=payload, timeout=120)
            resp.raise_for_status()
            data = resp.json()
            return data.get("message", {}).get("content", "").strip()
        except Exception as exc:  # noqa: BLE001
            plen = self._prompt_len(prompt)
            logger.warning(
                "LLM call failed (url=%s payload_len=%d): %s / %s",
                self.base_url,
                plen,
                type(exc).__name__,
                exc,
            )
            if self._should_retry(exc, prompt, _retry):
                short = self._truncate_payload(prompt)
                logger.warning("Retrying LLM call with shortened prompt (original %d chars)", plen)
                return self.generate(short, _retry=True, max_tokens=max_tokens)
            return ""

    def generate_stream(
        self, prompt: Union[str, List[Dict[str, str]]], _retry: bool = False, max_tokens: int = 512
    ):
        """Stream tokens from the LLM as they arrive, retrying once with a shortened prompt on failure."""
        payload = self._build_payload(prompt, stream=True, max_tokens=max_tokens)
        plen = self._prompt_len(prompt)

        try:
            logger.info("LLM streaming request payload length %d", plen)
            resp = self.session.post(f"{self.base_url}/api/chat", json=payload, timeout=120, stream=True)
            resp.raise_for_status()

            for line in resp.iter_lines(chunk_size=1):
                if not line:
                    continue
                try:
                    chunk = line.decode() if isinstance(line, bytes) else line
                    data = json.loads(chunk)
                    token = data.get("message", {}).get("content", "")
                    if token:
                        yield token
                except (ValueError, KeyError) as e:
                    logger.debug("Skipping malformed LLM stream line: %s", e)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "LLM streaming failed (url=%s payload_len=%d): %s / %s",
                self.base_url,
                plen,
                type(exc).__name__,
                exc,
            )
            if self._should_retry(exc, prompt, _retry):
                short = self._truncate_payload(prompt)
                logger.warning("Retrying LLM stream with shortened prompt (original %d chars)", plen)
                yield from self.generate_stream(short, _retry=True, max_tokens=max_tokens)


def extractive_fallback(question: str, context: str) -> str:
    if not context.strip():
        return "I do not have enough information in the indexed documents to answer that."

    q_words = {w.lower() for w in question.split() if len(w) > 3}
    best_line = ""
    best_score = -1

    for line in context.splitlines():
        if not line.strip() or line.startswith("[Source:"):
            continue
        score = sum(1 for w in q_words if w in line.lower())
        if score > best_score:
            best_score = score
            best_line = line.strip()

    if best_line:
        return best_line
    return "I found related context, but could not form a reliable answer."
