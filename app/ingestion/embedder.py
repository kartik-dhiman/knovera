from __future__ import annotations

import threading
from typing import List

from sentence_transformers import SentenceTransformer

from app.core.config import settings
from app.core.utils import normalize_text


class Embedder:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.model_name = settings.embedding_model
        self.model = self._load_model(self.model_name)

    @staticmethod
    def _load_model(model_name: str) -> SentenceTransformer:
        try:
            return SentenceTransformer(model_name, local_files_only=True)
        except Exception:  # noqa: BLE001
            return SentenceTransformer(model_name)

    def set_model(self, model_name: str) -> None:
        with self._lock:
            if model_name == self.model_name:
                return
            self.model = self._load_model(model_name)
            self.model_name = model_name

    def embed_texts(self, texts: List[str]) -> List[List[float]]:
        if not texts:
            return []
        norm = [normalize_text(t) for t in texts]
        with self._lock:
            vectors = self.model.encode(norm, normalize_embeddings=True, show_progress_bar=False)
        return vectors.tolist()

    def embed_query(self, text: str) -> List[float]:
        norm = normalize_text(text)
        with self._lock:
            vector = self.model.encode([norm], normalize_embeddings=True, show_progress_bar=False)
        return vector[0].tolist()
