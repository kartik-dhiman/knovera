from __future__ import annotations

from typing import List

from fastapi import APIRouter, BackgroundTasks, File, UploadFile

from app.core.container import container
from app.schemas.ingest import IngestResponse

router = APIRouter(prefix="/ingest", tags=["ingest"])


@router.post("", response_model=IngestResponse)
async def ingest_pdfs(background_tasks: BackgroundTasks, files: List[UploadFile] = File(...)) -> IngestResponse:
    items, queued_jobs = await container.documents.stage_uploads(files)
    for doc_id, file_path, file_name in queued_jobs:
        background_tasks.add_task(container.documents.run_ingest, doc_id, file_path, file_name)
    return IngestResponse(items=items)
