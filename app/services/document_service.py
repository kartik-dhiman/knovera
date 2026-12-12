from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict, List, Tuple
from uuid import uuid4

from fastapi import UploadFile

from app.core.config import settings
from app.core.exceptions import AppError, BadRequestError, NotFoundError
from app.db.sqlite import SQLiteStore
from app.db.vector_store import VectorStore
from app.ingestion.indexer import IngestionService
from app.schemas.ingest import IngestResponseItem

logger = logging.getLogger(__name__)

_UPLOAD_CHUNK_BYTES = 1024 * 1024


class DocumentService:
    """Orchestrates PDF upload streaming, background ingestion, listing, and deletion."""

    def __init__(
        self,
        sqlite_store: SQLiteStore,
        vector_store: VectorStore,
        ingestion_service: IngestionService,
    ) -> None:
        self.sqlite = sqlite_store
        self.vector = vector_store
        self.ingestion = ingestion_service

    @staticmethod
    async def _save_upload_stream(uploaded: UploadFile, out_path: Path, max_bytes: int) -> None:
        total_bytes = 0
        try:
            with out_path.open("wb") as handle:
                while True:
                    chunk = await uploaded.read(_UPLOAD_CHUNK_BYTES)
                    if not chunk:
                        break
                    total_bytes += len(chunk)
                    if total_bytes > max_bytes:
                        raise AppError(
                            f"File '{Path(uploaded.filename or '').name}' exceeds {settings.max_upload_mb} MB limit",
                            status_code=413,
                        )
                    handle.write(chunk)
        except Exception:
            if out_path.exists():
                out_path.unlink()
            raise
        finally:
            await uploaded.close()

    async def stage_uploads(
        self, files: List[UploadFile]
    ) -> Tuple[List[IngestResponseItem], List[Tuple[str, str, str]]]:
        """Validate, stream to disk, and register uploaded PDFs as queued."""
        if not files:
            raise BadRequestError("No files were uploaded")

        for uploaded in files:
            if not uploaded.filename or not uploaded.filename.lower().endswith(".pdf"):
                raise BadRequestError("Only PDF files are supported")

        items: List[IngestResponseItem] = []
        queued_jobs: List[Tuple[str, str, str]] = []
        upload_root = Path(settings.upload_dir)
        upload_root.mkdir(parents=True, exist_ok=True)
        max_bytes = settings.max_upload_mb * 1024 * 1024

        for uploaded in files:
            doc_id = str(uuid4())
            safe_name = Path(uploaded.filename or "document.pdf").name
            out_path = upload_root / f"{doc_id}_{safe_name}"

            await self._save_upload_stream(uploaded, out_path, max_bytes)
            self.sqlite.create_document(doc_id=doc_id, name=safe_name, path=str(out_path))

            items.append(IngestResponseItem(document_id=doc_id, name=safe_name, status="queued"))
            queued_jobs.append((doc_id, str(out_path), safe_name))

        return items, queued_jobs

    def run_ingest(self, doc_id: str, file_path: str, file_name: str) -> None:
        """Background ingestion worker with failure status tracking."""
        try:
            self.ingestion.ingest_pdf(doc_id=doc_id, pdf_path=file_path, doc_name=file_name)
        except Exception as exc:  # noqa: BLE001
            error_msg = f"{type(exc).__name__}: {exc}"
            logger.error("Failed to ingest %s (doc_id=%s): %s", file_name, doc_id, error_msg, exc_info=True)
            self.sqlite.update_document_status(doc_id, status="failed", error=error_msg)

    def list_documents(self) -> List[Dict[str, Any]]:
        return self.sqlite.list_documents()

    def delete_document(self, doc_id: str) -> str:
        doc = self.sqlite.get_document(doc_id)
        if not doc:
            raise NotFoundError("Document not found")

        self.vector.delete_document_chunks(doc_id)
        self.sqlite.delete_document(doc_id)

        path = Path(doc["path"])
        if path.exists():
            path.unlink()

        return doc_id
