from pathlib import Path
import unicodedata
from typing import Set

from app.core.config import settings


def ensure_data_dirs() -> None:
    Path(settings.data_dir).mkdir(parents=True, exist_ok=True)
    Path(settings.upload_dir).mkdir(parents=True, exist_ok=True)
    Path(settings.chroma_dir).mkdir(parents=True, exist_ok=True)


def normalize_text(text: str) -> str:
    """Return a normalized Unicode string (NFKC) suitable for indexing/querying."""
    if not text:
        return text
    return unicodedata.normalize('NFKC', text)


# ── Multilingual script detection ───────────────────────────────────────────
# Unicode block ranges and human-readable labels for commonly used scripts.
# Reference: https://www.unicode.org/charts/
_SCRIPTS = {
    "devanagari": ('\u0900', '\u097F', "Devanagari (Hindi/Marathi/Sanskrit/Nepali)"),
    "arabic":     ('\u0600', '\u06FF', "Arabic / Urdu / Persian"),
    "bengali":    ('\u0980', '\u09FF', "Bengali"),
    "gurmukhi":   ('\u0A00', '\u0A7F', "Gurmukhi (Punjabi)"),
    "gujarati":   ('\u0A80', '\u0AFF', "Gujarati"),
    "tamil":      ('\u0B80', '\u0BFF', "Tamil"),
    "telugu":     ('\u0C00', '\u0C7F', "Telugu"),
    "kannada":    ('\u0C80', '\u0CFF', "Kannada"),
    "malayalam":  ('\u0D00', '\u0D7F', "Malayalam"),
    "thai":       ('\u0E00', '\u0E7F', "Thai"),
    "cjk":        ('\u4E00', '\u9FFF', "Chinese (CJK)"),
    "hangul":     ('\uAC00', '\uD7AF', "Korean (Hangul)"),
    "hiragana":   ('\u3040', '\u309F', "Japanese (Hiragana)"),
    "katakana":   ('\u30A0', '\u30FF', "Japanese (Katakana)"),
    "cyrillic":   ('\u0400', '\u04FF', "Cyrillic (Russian/Ukrainian/Bulgarian)"),
    "georgian":   ('\u10A0', '\u10FF', "Georgian"),
    "armenian":   ('\u0530', '\u058F', "Armenian"),
    "ethiopic":   ('\u1200', '\u137F', "Ethiopic (Amharic/Tigrinya)"),
    "khmer":      ('\u1780', '\u17FF', "Khmer"),
    "myanmar":    ('\u1000', '\u109F', "Myanmar (Burmese)"),
    "sinhala":    ('\u0D80', '\u0DFF', "Sinhala"),
    "lao":        ('\u0E80', '\u0EFF', "Lao"),
    "tibetan":    ('\u0F00', '\u0FFF', "Tibetan"),
    "odia":       ('\u0B00', '\u0B7F', "Odia"),
}


def detect_scripts(text: str) -> Set[str]:
    """Return the set of non-Latin script names found in *text*."""
    found: Set[str] = set()
    if not text:
        return found

    for ch in text:
        for name, (lo, hi, _) in _SCRIPTS.items():
            if name not in found and lo <= ch <= hi:
                found.add(name)
        if len(found) == len(_SCRIPTS):
            break
    return found


def script_preservation_note(text: str) -> str:
    """Build a prompt-ready note listing which scripts must be preserved verbatim."""
    scripts = detect_scripts(text)
    if not scripts:
        return ""

    labels = sorted(_SCRIPTS[s][2] for s in scripts)
    listing = ", ".join(labels)
    return (
        f"\nSCRIPT NOTE: The Context contains text in: {listing}. "
        "When copying text into the evidence block, reproduce it in its original "
        "script exactly — never romanise, transliterate, or translate the cited text."
    )
