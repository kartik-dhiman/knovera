# API Reference

All REST endpoints are mounted under `/api` (except `/health`) and return JSON. Validation errors return `422 Unprocessable Entity` (FastAPI/Pydantic) or `400 Bad Request` (`BadRequestError`). Missing resources return `404 Not Found` (`NotFoundError`).

## Endpoint Summary

| Domain | Endpoints |
|---|---|
| **Ingest &amp; Docs** | `POST /api/ingest`, `GET /api/documents`, `DELETE /api/documents/{doc_id}` |
| **Knowledge Bases** | `GET /api/knowledge-bases`, `POST /api/knowledge-bases`, `GET /api/knowledge-bases/{kb_id}`, `PATCH /api/knowledge-bases/{kb_id}`, `POST /api/knowledge-bases/{kb_id}/documents`, `DELETE /api/knowledge-bases/{kb_id}` |
| **Chats &amp; Query** | `GET /api/chats`, `POST /api/chats`, `GET /api/chats/{chat_id}`, `POST /api/chats/{chat_id}/ask`, `WS /api/chats/ws/{chat_id}`, `PATCH /api/chats/{chat_id}/settings`, `PATCH /api/chats/{chat_id}/status`, `DELETE /api/chats/{chat_id}`, `POST /api/query` |
| **Settings &amp; Admin** | `GET /api/settings`, `PATCH /api/settings`, `GET /api/settings/models`, `POST /api/settings/models/pull`, `GET /api/settings/embeddings`, `POST /api/settings/embeddings/pull`, `GET /api/settings/db-inspect`, `POST /api/settings/clear-db` |
| **Health** | `GET /health` |

## Quick `curl` Examples

```bash
# 1. Health check
curl -s http://127.0.0.1:8000/health

# 2. Upload one or more PDFs
curl -s -X POST http://127.0.0.1:8000/api/ingest \
  -F "files=@/path/to/document.pdf"

# 3. Create a Knowledge Base
curl -s -X POST http://127.0.0.1:8000/api/knowledge-bases \
  -H "Content-Type: application/json" \
  -d '{"name": "Engineering Docs", "document_ids": ["<doc_uuid>"]}'

# 4. Run a stateless RAG query
curl -s -X POST http://127.0.0.1:8000/api/query \
  -H "Content-Type: application/json" \
  -d '{"question": "Summarize the key points", "citation_mode": true, "top_k": 5}'

# 5. Update runtime settings
curl -s -X PATCH http://127.0.0.1:8000/api/settings \
  -H "Content-Type: application/json" \
  -d '{"ollama_model": "qwen3.5:9b", "chunk_size": 900, "chunk_overlap": 150}'
```

---

## Health

### `GET /health`
Returns service liveness status.

**Response (`200 OK`):**
```json
{ "status": "ok" }
```

---

## Ingestion & Documents

### `POST /api/ingest`
Upload one or more PDF files (`multipart/form-data`, repeatable `files` field). All filenames are validated upfront; if any file is not a `.pdf`, the entire batch is rejected atomically before writing to disk. Files are streamed in 1 MB chunks up to `MAX_UPLOAD_MB` (default `50 MB`).

**Response (`200 OK`):**
```json
{
  "items": [
    {
      "document_id": "uuid",
      "name": "book.pdf",
      "status": "queued"
    }
  ]
}
```
**Errors:** `400` if no files provided, any file is non-PDF, or a file exceeds `MAX_UPLOAD_MB`.

### `GET /api/documents`
List all documents and their ingestion status (`queued`, `processing`, `ready`, `failed`).

**Response (`200 OK`):**
```json
{
  "items": [
    {
      "id": "uuid",
      "name": "book.pdf",
      "path": "./data/uploads/uuid_book.pdf",
      "status": "ready",
      "created_at": "2026-12-12T10:00:00+00:00",
      "updated_at": "2026-12-12T10:00:04+00:00",
      "chunk_count": 42,
      "error": null
    }
  ]
}
```

### `DELETE /api/documents/{doc_id}`
Deletes ChromaDB vectors, SQLite record, and uploaded PDF file.

**Response (`200 OK`):** `{ "deleted": "uuid" }`  
**Errors:** `404` if document not found.

---

## Knowledge Bases

### `GET /api/knowledge-bases`
List all knowledge bases with document lists and model provenance.

**Response (`200 OK`):**
```json
[
  {
    "id": "uuid",
    "name": "Engineering Docs",
    "document_ids": ["uuid1", "uuid2"],
    "document_names": ["book.pdf", "notes.pdf"],
    "document_count": 2,
    "embedding_model": "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
    "llm_model": "qwen3.5:9b"
  }
]
```

### `POST /api/knowledge-bases`
Create a new knowledge base (records the currently active `embedding_model` and `llm_model`).

**Request:**
```json
{
  "name": "Engineering Docs",
  "document_ids": ["uuid1", "uuid2"]
}
```

### `GET /api/knowledge-bases/{kb_id}`
Get details for a specific knowledge base (`404` if missing).

### `PATCH /api/knowledge-bases/{kb_id}`
Update knowledge base name and/or atomically sync `document_ids` (adds new bindings and removes deselected ones).

**Request:**
```json
{
  "name": "Updated Name",
  "document_ids": ["uuid1"]
}
```

### `POST /api/knowledge-bases/{kb_id}/documents`
Append document IDs to an existing knowledge base.

**Request:**
```json
{
  "document_ids": ["uuid3"]
}
```

### `DELETE /api/knowledge-bases/{kb_id}`
Delete a knowledge base mapping (documents themselves are preserved).

**Response (`200 OK`):** `{ "deleted": "uuid" }`

---

## Chats & WebSocket Streaming

### `GET /api/chats`
List chats. Query parameter: `include_inactive=true|false` (default `false`).

### `POST /api/chats`
Create a new chat bound either to a `knowledge_base_id` or to ad-hoc `document_ids`.

**Request:**
```json
{
  "title": "New chat",
  "knowledge_base_id": "uuid-or-null",
  "document_ids": [],
  "user_name": "User",
  "assistant_name": "Assistant"
}
```

### `GET /api/chats/{chat_id}`
Return chat metadata, settings, and full `messages` history (each assistant message includes persisted `citations`).

### `POST /api/chats/{chat_id}/ask`
Ask a question via HTTP (non-streaming).

**Request:**
```json
{
  "question": "What technologies are used?",
  "citation_mode": true,
  "top_k": 3
}
```
- Validation: `question` min length `1`; `top_k` integer `1..20`.

**Response (`200 OK`):**
```json
{
  "answer": "Python and PostgreSQL are used.",
  "citations": [
    {
      "doc_id": "uuid",
      "doc_name": "book.pdf",
      "page": 1,
      "chunk_index": 0,
      "score": 0.83,
      "excerpt": "Verbatim excerpt from the retrieved chunk..."
    }
  ],
  "used_chunks": 5,
  "chat_id": "uuid",
  "messages": [
    {
      "role": "user",
      "content": "What technologies are used?",
      "created_at": "2026-12-12T10:01:00+00:00",
      "citations": []
    },
    {
      "role": "assistant",
      "content": "Python and PostgreSQL are used.",
      "created_at": "2026-12-12T10:01:02+00:00",
      "citations": [...]
    }
  ]
}
```

### `WS /api/chats/ws/{chat_id}`
WebSocket endpoint for real-time token streaming.

**Client sends:**
```json
{
  "question": "Summarize the document",
  "citation_mode": true,
  "top_k": 3
}
```

**Server emits (in order):**
1. `{"type": "info", "message": "retrieving context"}`
2. `{"type": "info", "message": "generating answer"}`
3. `{"type": "token", "content": "..."}` (streamed per token)
4. `{"type": "complete", "answer": "...", "citations": [...], "used_chunks": 8, "chat_id": "...", "messages": [...]}`

**Errors:** Validation or domain errors emit `{"error": "message"}` without closing the socket.

### `PATCH /api/chats/{chat_id}/settings`
Update `title`, `user_name`, `assistant_name`, `citation_mode`, or `top_k` (`1..20`).

### `PATCH /api/chats/{chat_id}/status`
Set chat `status` to `"active"` or `"inactive"`.

### `DELETE /api/chats/{chat_id}`
Delete a chat, its document links, and its message history.

---

## Stateless Query

### `POST /api/query`
One-shot RAG query against indexed chunks without creating a chat or saving history.

**Request:**
```json
{
  "question": "What is X?",
  "citation_mode": true,
  "top_k": 3,
  "document_ids": null
}
```

**Response (`200 OK`):**
```json
{
  "answer": "...",
  "citations": [
    {
      "doc_id": "uuid",
      "doc_name": "book.pdf",
      "page": 2,
      "chunk_index": 1,
      "score": 0.79,
      "excerpt": "..."
    }
  ],
  "used_chunks": 5
}
```

---

## Settings, Model Catalogs & Database Admin

### `GET /api/settings`
Returns active runtime settings, live database row/chunk counts, and local Ollama model names.

### `PATCH /api/settings`
Updates runtime settings (`ollama_model`, `ollama_base_url`, `embedding_model`, `retrieval_top_k`, `max_context_chars`, `chunk_size`, `chunk_overlap`), persists changes to `.env`, and reloads `Embedder` if `embedding_model` changed.

**Validation:**
- `ollama_base_url` must be a valid `http://` or `https://` URL (`400`).
- `chunk_overlap` must be strictly less than `chunk_size` (`400`).
- `retrieval_top_k` (`1..20`), `max_context_chars` (`500..32000`), `chunk_size` (`100..20000`), `chunk_overlap` (`>= 0`).

### `GET /api/settings/models`
Lists local Ollama models (with `size_gb`, `parameter_size`, `quantization`, `family`, `format`) and live downloadable models from `https://ollama.com/library`.

### `POST /api/settings/models/pull`
Streams NDJSON download progress from Ollama `/api/pull` for `{"model": "<name>"}`.

### `GET /api/settings/embeddings`
Lists locally cached HuggingFace models (`scan_cache_dir`) and live `sentence-transformers` models from `https://huggingface.co/api/models`.

### `POST /api/settings/embeddings/pull`
Downloads a HuggingFace embedding model into the local cache for `{"model": "<repo_id>"}`.

### `GET /api/settings/db-inspect`
Paginated inspector across SQLite and ChromaDB.

**Query Params:** `tab` (`documents` | `knowledge_bases` | `chats` | `chunks`), `limit` (`1..100`, default `25`), `offset` (`>= 0`, default `0`).

### `POST /api/settings/clear-db`
Clears all ChromaDB vectors, SQLite tables, and uploaded PDFs on disk, returning updated zeroed stats.
