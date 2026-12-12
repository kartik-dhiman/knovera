from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

# Hard-disable Chroma telemetry before client initialization.
os.environ.setdefault("ANONYMIZED_TELEMETRY", "FALSE")

import chromadb
from chromadb.api.models.Collection import Collection
from chromadb.config import Settings

from app.core.config import settings


class VectorStore:
    def __init__(self) -> None:
        self.client = chromadb.PersistentClient(
            path=settings.chroma_dir,
            settings=Settings(anonymized_telemetry=False),
        )
        self.collection: Collection = self.client.get_or_create_collection(
            name=settings.collection_name,
            metadata={"hnsw:space": "cosine"},
        )

    def upsert_chunks(
        self,
        ids: List[str],
        embeddings: List[List[float]],
        documents: List[str],
        metadatas: List[Dict[str, Any]],
    ) -> None:
        self.collection.upsert(ids=ids, embeddings=embeddings, documents=documents, metadatas=metadatas)

    def query(self, embedding: List[float], top_k: int, where: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        total = self.count()
        if total == 0:
            return {"documents": [[]], "metadatas": [[]], "distances": [[]]}
        n_results = max(1, min(top_k, total))
        return self.collection.query(query_embeddings=[embedding], n_results=n_results, where=where)

    def delete_document_chunks(self, doc_id: str) -> None:
        self.collection.delete(where={"doc_id": doc_id})

    def count(self) -> int:
        return int(self.collection.count())

    def list_chunks(self, limit: int = 50, offset: int = 0) -> List[Dict[str, Any]]:
        data = self.collection.get(limit=limit, offset=offset, include=["documents", "metadatas"])
        ids = data.get("ids") or []
        docs = data.get("documents") or []
        metas = data.get("metadatas") or []
        items: List[Dict[str, Any]] = []
        for chunk_id, text, meta in zip(ids, docs, metas):
            meta = meta or {}
            items.append({
                "id": chunk_id,
                "doc_name": meta.get("doc_name", "unknown"),
                "page": int(meta.get("page", 0)),
                "chunk_index": int(meta.get("chunk_index", 0)),
                "preview": (text or "")[:180],
            })
        return items

    def clear(self) -> None:
        self.client.delete_collection(name=settings.collection_name)
        self.collection = self.client.get_or_create_collection(
            name=settings.collection_name,
            metadata={"hnsw:space": "cosine"},
        )
