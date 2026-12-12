from __future__ import annotations

from pathlib import Path

from app.core.config import settings
from app.core.exceptions import BadRequestError
from app.db.sqlite import SQLiteStore
from app.db.vector_store import VectorStore
from app.schemas.settings import ClearDatabaseResponse, DatabaseInspectResponse, DatabaseStats


class DatabaseAdminService:
    """Provides database statistics, paginated inspection, and full reset."""

    def __init__(self, sqlite_store: SQLiteStore, vector_store: VectorStore) -> None:
        self.sqlite = sqlite_store
        self.vector = vector_store

    def get_database_stats(self) -> DatabaseStats:
        counts = self.sqlite.get_stats()
        return DatabaseStats(
            sqlite_path=settings.sqlite_path,
            chroma_dir=settings.chroma_dir,
            upload_dir=settings.upload_dir,
            documents=counts["documents"],
            knowledge_bases=counts["knowledge_bases"],
            chats=counts["chats"],
            vector_chunks=self.vector.count(),
        )

    def inspect_database(
        self, tab: str = "documents", limit: int = 50, offset: int = 0
    ) -> DatabaseInspectResponse:
        stats = self.get_database_stats()
        if tab == "documents":
            items = [
                {
                    "id": d["id"],
                    "name": d["name"],
                    "status": d["status"],
                    "chunk_count": d.get("chunk_count", 0),
                }
                for d in self.sqlite.list_documents(limit=limit, offset=offset)
            ]
            total = stats.documents
        elif tab == "knowledge_bases":
            items = [
                {
                    "id": kb["id"],
                    "name": kb["name"],
                    "embedding_model": kb.get("embedding_model", ""),
                    "llm_model": kb.get("llm_model", ""),
                    "document_count": kb["document_count"],
                    "document_names": kb["document_names"],
                }
                for kb in self.sqlite.list_knowledge_bases(limit=limit, offset=offset)
            ]
            total = stats.knowledge_bases
        elif tab == "chats":
            items = [
                {
                    "id": c["id"],
                    "title": c["title"],
                    "status": c["status"],
                    "knowledge_base_name": c.get("knowledge_base_name"),
                }
                for c in self.sqlite.list_chats(include_inactive=True, limit=limit, offset=offset)
            ]
            total = stats.chats
        elif tab == "chunks":
            items = self.vector.list_chunks(limit=limit, offset=offset)
            total = stats.vector_chunks
        else:
            raise BadRequestError("Invalid database tab")

        return DatabaseInspectResponse(
            database=stats,
            tab=tab,
            total=total,
            limit=limit,
            offset=offset,
            items=items,
        )

    def clear_database(self) -> ClearDatabaseResponse:
        self.vector.clear()
        self.sqlite.clear_all()

        upload_dir = Path(settings.upload_dir)
        if upload_dir.exists():
            for item in upload_dir.iterdir():
                if item.is_file():
                    item.unlink()

        return ClearDatabaseResponse(cleared=True, database=self.get_database_stats())
