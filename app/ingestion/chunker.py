from __future__ import annotations

import re
from dataclasses import dataclass
from typing import List

from app.core.utils import normalize_text


@dataclass
class Chunk:
    chunk_id: str
    doc_id: str
    doc_name: str
    page_number: int
    chunk_index: int
    text: str


_SENTENCE_SPLIT_RE = re.compile(
    r'(?<=[.!?'
    r'।'           # Devanagari purna viram (also used by Bengali, Gujarati, etc.)
    r'۔'           # Arabic / Urdu full stop
    r'。'           # CJK ideographic full stop
    r'！'           # CJK fullwidth exclamation
    r'？'           # CJK fullwidth question mark
    r'។'           # Khmer khan
    r'။'           # Myanmar full stop
    r'།'           # Tibetan shad
    r'։'           # Armenian full stop
    r'።'           # Ethiopic full stop
    r'])\s+'
    r'|(?<=॥)\s+'  # Devanagari double danda (2-char lookbehind)
    r'|(?<=༎)\s+'  # Tibetan nyis shad
    r'|(?<=՞)\s+'  # Armenian question mark
    r'|(?<=፧)\s+'  # Ethiopic question mark
)


def chunk_text(text: str, chunk_size: int, chunk_overlap: int) -> List[str]:
    """Split text intelligently, preserving sentence boundaries across languages."""
    text = normalize_text(text)

    if chunk_size <= 0:
        return [text]
    if not text:
        return []

    sentences = [s.strip() for s in _SENTENCE_SPLIT_RE.split(text) if s.strip()]

    if not sentences:
        return [text] if text.strip() else []

    chunks: List[str] = []
    current_chunk = ""

    for i, sentence in enumerate(sentences):
        length_to_add = len(sentence) + (1 if current_chunk else 0)

        if len(current_chunk) + length_to_add <= chunk_size:
            current_chunk = f"{current_chunk} {sentence}" if current_chunk else sentence
            continue

        if current_chunk.strip():
            chunks.append(current_chunk.strip())

        if len(sentence) >= chunk_size:
            chunks.append(sentence)
            current_chunk = ""
            continue

        overlap_text = ""
        overlap_len = 0
        for j in range(i - 1, -1, -1):
            prev_sentence = sentences[j]
            prev_len = len(prev_sentence) + 1
            if overlap_len + prev_len <= chunk_overlap:
                overlap_text = f"{prev_sentence} {overlap_text}" if overlap_text else prev_sentence
                overlap_len += prev_len
            else:
                break

        current_chunk = f"{overlap_text} {sentence}" if overlap_text else sentence

    if current_chunk.strip():
        chunks.append(current_chunk.strip())

    return chunks
