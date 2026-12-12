from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, Field


class DatabaseStats(BaseModel):
    sqlite_path: str
    chroma_dir: str
    upload_dir: str
    documents: int
    knowledge_bases: int
    chats: int
    vector_chunks: int


class GeneralSettingsResponse(BaseModel):
    ollama_model: str
    ollama_base_url: str
    available_models: List[str]
    retrieval_top_k: int
    max_context_chars: int
    chunk_size: int
    chunk_overlap: int
    embedding_model: str
    database: DatabaseStats


class GeneralSettingsUpdateRequest(BaseModel):
    ollama_model: Optional[str] = Field(default=None, min_length=1)
    ollama_base_url: Optional[str] = Field(default=None, min_length=1)
    embedding_model: Optional[str] = Field(default=None, min_length=1)
    retrieval_top_k: Optional[int] = Field(default=None, ge=1, le=20)
    max_context_chars: Optional[int] = Field(default=None, ge=500, le=50000)
    chunk_size: Optional[int] = Field(default=None, ge=200, le=20000)
    chunk_overlap: Optional[int] = Field(default=None, ge=0, le=5000)


class ClearDatabaseResponse(BaseModel):
    cleared: bool
    database: DatabaseStats


class DatabaseInspectResponse(BaseModel):
    database: DatabaseStats
    tab: str
    total: int
    limit: int
    offset: int
    items: List[dict]


class ModelPullRequest(BaseModel):
    model: str = Field(min_length=1)


class LocalModelInfo(BaseModel):
    name: str
    digest: str = ""
    size_gb: str
    parameter_size: str
    quantization: str
    family: str = ""
    format: str = ""
    modified_at: str = ""


class AvailableModelInfo(BaseModel):
    name: str
    parameters: str
    size_gb: str
    description: str
    installed: bool


class ModelsCatalogResponse(BaseModel):
    active_model: str
    local_models: List[LocalModelInfo]
    available_models: List[AvailableModelInfo]


class LocalEmbeddingInfo(BaseModel):
    name: str
    size_on_disk: str


class AvailableEmbeddingInfo(BaseModel):
    name: str
    downloads: int
    likes: int
    tags: List[str]
    installed: bool


class EmbeddingsCatalogResponse(BaseModel):
    active_model: str
    local_models: List[LocalEmbeddingInfo]
    available_models: List[AvailableEmbeddingInfo]


class EmbeddingPullRequest(BaseModel):
    model: str = Field(min_length=1)
