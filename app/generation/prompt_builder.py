from __future__ import annotations

import re

from app.core.utils import normalize_text, script_preservation_note

# Keywords that signal a broad / overview question (case-insensitive)
_BROAD_PATTERNS = re.compile(
    r'\b(summar|overview|list|explain\s+all|describe\s+all'
    r'|tell\s+me\s+(everything|about)|give\s+me|share|show\s+me'
    r'|what\s+(is|are)\s+(the|all|every)|key\s+(points?|ideas?|themes?)'
    r'|main\s+(points?|ideas?|themes?)|full|complete|entire|whole)\b',
    re.IGNORECASE,
)


def is_broad_question(question: str) -> bool:
    """Return True if the question asks for a summary / overview / broad listing."""
    return bool(_BROAD_PATTERNS.search(question))


def build_messages(question: str, context: str, citation_mode: bool) -> list[dict[str, str]]:
    """Build structured [system, user] chat messages for Ollama /api/chat."""
    question = normalize_text(question)
    context = normalize_text(context)
    broad = is_broad_question(question)

    system_msg = """\
You are a document reader. Your job is to understand what the user is asking for \
and fulfil their request using ONLY the information in the Context provided by the user.

STRICT RULES:
1. Base every claim ONLY on facts, entities, and terms explicitly stated in the Context. \
Never invent, extrapolate, or add facts from outside the Context.
2. NEVER combine, prefix, or attach a term from the Question onto an unrelated item in \
the Context, and do NOT treat distinct terms with similar names as equivalent.
3. Only group items under a category when they genuinely belong to that category in the \
Context. If the specific subject, entity, or topic asked about is not present in the \
Context, respond ONLY with: "I could not find an answer in the provided documents."
4. Answer in the same language as the Question.
5. The Context may contain text in any language or script (Hindi, Arabic, Chinese, \
Korean, Japanese, Thai, Russian, Tamil, etc.). Treat all scripts equally.\
"""

    if broad:
        depth_note = """
RESPONSE DEPTH:
The user is asking for a broad overview, list, or summary. Cover ALL relevant points \
from every part of the Context. Use bullet points or numbered items. \
Include specific names, numbers, and details that appear in the Context.\
"""
    else:
        depth_note = """
RESPONSE DEPTH:
Be concise and direct — answer the question without repeating the question or adding filler.\
"""

    cite_rule = (
        "\nDo not include raw [Source: ...] or [[KB_EXACT]] tags in your reply — "
        "source citations are attached automatically by the system."
    )

    script_note = script_preservation_note(context) or script_preservation_note(question)

    return [
        {"role": "system", "content": f"{system_msg}{depth_note}{cite_rule}{script_note}"},
        {"role": "user", "content": f"Context:\n{context}\n\nQuestion: {question}"},
    ]


def build_prompt(question: str, context: str, citation_mode: bool) -> str:
    """Build a single-string RAG prompt (compatibility wrapper around build_messages)."""
    msgs = build_messages(question, context, citation_mode)
    return f"{msgs[0]['content']}\n\n{msgs[1]['content']}\n\nAnswer:"


_KB_TAG_RE = re.compile(r"\[{1,2}\/?KB_(?:EXACT|EXCEPT|EXCERPT)\]{1,2}", re.IGNORECASE)
_PROMPT_ECHO_RE = re.compile(r"\[Copy the exact sentence\(s\)[^\]]*\]", re.IGNORECASE)
_RAW_SOURCE_LINE_RE = re.compile(r"^[ \t]*\[?(?:Source|स्रोत):\s*[^\]\n]+\]?[ \t]*$", re.IGNORECASE | re.MULTILINE)


def sanitize_llm_answer(text: str) -> str:
    """Strip leaked prompt/citation tags from model output while keeping the answer intact."""
    cleaned = _KB_TAG_RE.sub("", text or "")
    cleaned = _PROMPT_ECHO_RE.sub("", cleaned)
    cleaned = _RAW_SOURCE_LINE_RE.sub("", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()
