# Architecture & High-Level Design

Knovera is a local-first, multilingual Retrieval-Augmented Generation (RAG) platform built on **FastAPI**, **SQLite**, **ChromaDB**, **Sentence-Transformers**, and **Ollama**.

## High-Level Design (HLD)

![Knovera — High-Level Architecture](architecture-diagram.jpg)

## Documentation Map

| Document | Scope |
|---|---|
| [RAG_PIPELINE.md](RAG_PIPELINE.md) | PDF ingestion, multilingual chunking, dynamic retrieval, negative-grounding prompt rules, Ollama streaming, and `sanitize_llm_answer()` |
| [FRONTEND.md](FRONTEND.md) | Browser SPA (`app.js`, `markdown.js`, `settings.js`), 60fps streaming, line-by-line Markdown parser, and WebSocket recovery |
| [API.md](API.md) | Complete REST & WebSocket API reference with schemas, validation rules, and error responses |
| [RUNBOOK.md](RUNBOOK.md) | Local setup, Ollama configuration, troubleshooting, and database reset |

---

## System Architecture (Mermaid)

```mermaid
flowchart LR
    Client["Browser SPA (app/web)"] -->|"REST + WebSocket"| API["FastAPI Routers (app/api)"]

    subgraph Services["Service Layer (ServiceContainer)"]
        S_DOC["DocumentService + BackgroundTasks"]
        S_KB["KnowledgeBaseService"]
        S_CHAT["ChatService"]
        S_SET["SettingsService / ModelCatalogService / DatabaseAdminService"]
    end

    API --> Services

    S_DOC --> P_ING["Ingestion: PyMuPDF -> Chunker -> Embedder"]
    S_CHAT --> P_RAG["RAG: rag_pipeline -> Retriever -> prompt_builder -> LLMClient"]
    S_KB --> SQLITE[("SQLite (data/app.db)")]

    P_ING --> DISK["Local Disk (data/uploads/)"]
    P_ING --> SQLITE
    P_ING --> CHROMA[("ChromaDB (data/chroma)")]

    P_RAG --> CHROMA
    P_RAG --> SQLITE
    P_RAG --> OLLAMA["Local Ollama (/api/chat)"]

    S_SET --> OLLAMA
    S_SET --> HF["HuggingFace Cache & Hub"]
    S_SET --> SQLITE
    S_SET --> CHROMA
```

## Retrieval & Query Modes

| Mode / Endpoint | Streaming | History & Citations Persisted | Retrieval Floor (`top_k`) | Context Budget |
|---|---|---|---|---|
| `WS /api/chats/ws/{chat_id}` | Yes (token-by-token) | Yes (`chat_messages.citations_json`) | `max(top_k, 5)` / `max(top_k * 2, 8)` broad | `4000` / `6000` chars |
| `POST /api/chats/{chat_id}/ask` | No (single JSON response) | Yes (`chat_messages.citations_json`) | `max(top_k, 5)` / `max(top_k * 2, 8)` broad | `4000` / `6000` chars |
| `POST /api/query` | No (stateless) | No | `max(top_k, 5)` / `max(top_k * 2, 8)` broad | `4000` / `6000` chars |

---

## End-to-End Query & Streaming Flow

```mermaid
sequenceDiagram
    actor User
    participant UI as Browser (app.js + markdown.js)
    participant WS as FastAPI WS (/api/chats/ws/{id})
    participant Chat as ChatService
    participant RAG as rag_pipeline + Retriever
    participant LLM as prompt_builder + LLMClient
    participant DB as SQLite & ChromaDB

    User->>UI: Submit question
    UI->>WS: JSON {question, citation_mode, top_k}
    WS->>WS: Validate ChatAskRequest & non-empty question
    WS-->>UI: {"type": "info", "message": "retrieving context"}

    WS->>Chat: prepare_turn(chat_id, question, top_k, citation_mode)
    Chat->>DB: Verify active chat, auto-derive title if default, save user message
    Chat->>RAG: resolve_chat_doc_ids() -> prepare_rag_prompt()
    RAG->>RAG: is_broad_question() -> effective_top_k & context budget
    RAG->>DB: Embed query -> ChromaDB cosine search (filtered by doc_ids)
    RAG->>LLM: build_messages(question, context, citation_mode)
    WS-->>UI: {"type": "info", "message": "generating answer"}

    WS->>Chat: stream_tokens(prompt, max_tokens)
    Chat->>LLM: Ollama /api/chat (stream=true, think=false, temperature=0.0)
    loop Every token (chunk_size=1)
        LLM-->>Chat: token via asyncio.Queue
        Chat-->>WS: token
        WS-->>UI: {"type": "token", "content": token}
        UI->>UI: 60fps rAF tick -> formatStreamingContent()
    end

    WS->>Chat: finalize_turn(chat_id, question, answer, context, chunks)
    Chat->>LLM: sanitize_llm_answer() (fallback to extractive_fallback if empty)
    Chat->>RAG: build_citations(chunks) with excerpt[:320]
    Chat->>DB: Save assistant message + citations_json
    WS-->>UI: {"type": "complete", "answer", "citations", "messages"}
    UI->>UI: renderAssistantMessageHtml(answer, citations)
```

---

## Core & Storage Overview

### Dependency Injection & Configuration (`app/core/`)
- **`config.py`**: Pydantic `BaseSettings` reading `.env` (`APP_NAME`, `DATA_DIR`, `UPLOAD_DIR`, `CHROMA_DIR`, `SQLITE_PATH`, `EMBEDDING_MODEL`, `CHUNK_SIZE`, `CHUNK_OVERLAP`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `RETRIEVAL_TOP_K`, `MAX_CONTEXT_CHARS`, `MAX_UPLOAD_MB`).
- **`container.py`**: `ServiceContainer` wires singletons (`SQLiteStore`, `VectorStore`, `Embedder`, `Retriever`, `LLMClient`) and domain services (`DocumentService`, `KnowledgeBaseService`, `ChatService`, `SettingsService`, `ModelCatalogService`, `DatabaseAdminService`).
- **`exceptions.py`**: Typed `AppError` hierarchy (`BadRequestError` -> `400`, `NotFoundError` -> `404`, `InternalError` -> `500`) handled centrally in `app/main.py`.

### Storage Schema (`app/db/`)
- **`documents`**: `id`, `name`, `path`, `status` (`queued` | `processing` | `ready` | `failed`), `chunk_count`, `error`, `created_at`, `updated_at`.
- **`knowledge_bases`**: `id`, `name`, `embedding_model`, `llm_model`, `created_at`, `updated_at`.
- **`knowledge_base_documents`**: many-to-many KB-to-document mappings synced atomically on update.
- **`chats`**: `id`, `title`, `knowledge_base_id`, `user_name`, `assistant_name`, `citation_mode`, `top_k`, `status` (`active` | `inactive`), `created_at`, `updated_at`.
- **`chat_documents`**: ad-hoc document bindings when a chat is not bound to a KB.
- **`chat_messages`**: `id`, `chat_id`, `role`, `content`, `created_at`, `citations_json` (auto-migrated via `ALTER TABLE` on startup).
- **ChromaDB (`data/chroma`)**: L2-normalized chunk embeddings with `doc_id`, `doc_name`, `page`, and `chunk_index` metadata.
