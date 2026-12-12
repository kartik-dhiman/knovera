from __future__ import annotations

from fastapi import APIRouter, Query
from fastapi.responses import StreamingResponse

from app.core.container import container
from app.schemas.settings import (
    ClearDatabaseResponse,
    DatabaseInspectResponse,
    EmbeddingPullRequest,
    EmbeddingsCatalogResponse,
    GeneralSettingsResponse,
    GeneralSettingsUpdateRequest,
    ModelPullRequest,
    ModelsCatalogResponse,
)

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("", response_model=GeneralSettingsResponse)
def get_general_settings() -> GeneralSettingsResponse:
    return container.settings.get_settings()


@router.patch("", response_model=GeneralSettingsResponse)
def update_general_settings(payload: GeneralSettingsUpdateRequest) -> GeneralSettingsResponse:
    return container.settings.update_settings(payload)


@router.get("/db-inspect", response_model=DatabaseInspectResponse)
def inspect_database(
    tab: str = Query("documents"),
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
) -> DatabaseInspectResponse:
    return container.settings.inspect_database(tab=tab, limit=limit, offset=offset)


@router.post("/clear-db", response_model=ClearDatabaseResponse)
def clear_database() -> ClearDatabaseResponse:
    return container.settings.clear_database()


@router.get("/models", response_model=ModelsCatalogResponse)
def get_models_catalog() -> ModelsCatalogResponse:
    return container.settings.get_models_catalog()


@router.post("/models/pull")
def pull_model(payload: ModelPullRequest) -> StreamingResponse:
    return StreamingResponse(
        container.settings.pull_model_stream(payload.model),
        media_type="application/x-ndjson",
    )


@router.get("/embeddings", response_model=EmbeddingsCatalogResponse)
def get_embeddings_catalog() -> EmbeddingsCatalogResponse:
    return container.settings.get_embeddings_catalog()


@router.post("/embeddings/pull")
def pull_embedding_model(payload: EmbeddingPullRequest) -> dict:
    return container.settings.pull_embedding_model(payload.model)
