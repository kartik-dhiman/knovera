from __future__ import annotations

from typing import List

from sentence_transformers import SentenceTransformer

from app.core.config import settings
from app.core.utils import normalize_text


class Embedder:
    def __init__(self) -> None:
        self.model_name = settings.embedding_model
        self.model = SentenceTransformer(self.model_name)

    def set_model(self, model_name: str) -> None:
        if model_name == self.model_name:
            return
        self.model = SentenceTransformer(model_name)
        self.model_name = model_name

    def embed_texts(self, texts: List[str]) -> List[List[float]]:
        if not texts:
            return []
        norm = [normalize_text(t) for t in texts]
        vectors = self.model.encode(norm, normalize_embeddings=True, show_progress_bar=False)
        return vectors.tolist()

    def embed_query(self, text: str) -> List[float]:
        norm = normalize_text(text)
        vector = self.model.encode([norm], normalize_embeddings=True, show_progress_bar=False)
        return vector[0].tolist()
