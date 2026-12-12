# RAG & Ingestion Pipeline

This document details every stage of Knovera's document ingestion, multilingual text processing, vector retrieval, grounded generation, and output sanitization pipelines.

---

## 1. Document Ingestion (`app/ingestion/`, `app/services/document_service.py`)

### Upload Validation & Disk Streaming
1. `POST /api/ingest` validates **all** uploaded filenames upfront (`.pdf` only). If any file in a multi-file upload is non-PDF, the entire batch is rejected (`400 Bad Request`) before writing anything to disk.
2. Each valid file is streamed to `data/uploads/` in 1 MB chunks, enforcing `MAX_UPLOAD_MB` (default `50 MB`).
3. A row is inserted into SQLite `documents` with `status = 'queued'`, and a FastAPI `BackgroundTasks` job is scheduled.

### Parsing, Normalization & Multilingual Chunking
1. **PDF Extraction (`pdf_parser.py`)**: Extracts text page-by-page using `pymupdf` (`fitz`). Empty/scanned pages without selectable text are skipped.
2. **Unicode Normalization (`app/core/utils.py`)**: `normalize_text()` applies `NFKC` normalization and normalizes whitespace.
3. **Sentence Splitting (`chunker.py`)**: Uses a precompiled multilingual regex covering terminators across 24+ scripts:
   - Latin: `. ! ?`
   - Devanagari: `।` (purna viram), `॥` (double danda)
   - CJK: `。！？`
   - Arabic / Urdu: `۔`
   - Khmer (`។`), Myanmar (`။`), Tibetan (`། ༎`), Armenian (`։ ՞`), Ethiopic (`። ፧`)
4. **Chunk Packing & Overlap**:
   - Sentences are packed up to `CHUNK_SIZE` (default `900` chars) with `CHUNK_OVERLAP` (default `150` chars) carried from the tail of the previous chunk.
   - **Edge case guard**: Oversized single sentences longer than `CHUNK_SIZE` are split cleanly without prepending overlap from the previous chunk.
5. **Embedding & Vector Upsert (`embedder.py`, `vector_store.py`)**:
   - `Embedder` encodes chunks with the active `SentenceTransformer` model (`paraphrase-multilingual-MiniLM-L12-v2` by default) and L2-normalizes vectors for cosine similarity.
   - `VectorStore.upsert_chunks()` stores vectors + metadata (`doc_id`, `doc_name`, `page`, `chunk_index`) in ChromaDB.
   - SQLite marks the document `ready` with `chunk_count` (or `failed` with `error`).

### Deletion Order
`DELETE /api/documents/{doc_id}` deletes ChromaDB vectors first, then the SQLite row, then the PDF file on disk to avoid dangling vector results.

---

## 2. Retrieval & Dynamic Context Allocation (`app/retrieval/`)

1. **Scope Resolution (`resolve_chat_doc_ids`)**:
   - If the chat has a `knowledge_base_id`, resolves that KB's `document_ids`.
   - Otherwise uses the chat's ad-hoc `document_ids` (or all ready documents if none specified).
2. **Broad vs. Focused Intent (`is_broad_question`)**:
   - Questions matching summary/overview/list patterns trigger **broad mode**.
   - **Effective `top_k`**: `max(top_k * 2, 8)` (broad) vs. `max(top_k, 5)` (focused).
   - **Context character budget**: `6000` chars (broad) vs. `4000` chars (focused).
   - **Generation token budget (`max_tokens`)**: `1024` (broad) vs. `512` (focused).
3. **Citation Construction (`build_citations`)**:
   - Converts each retrieved `RetrievedChunk` into a `Citation(doc_id, doc_name, page, chunk_index, score, excerpt=text.strip()[:320])`.

---

## 3. Grounded Generation & Output Safety (`app/generation/`)

### Prompt Construction (`prompt_builder.py`)
`build_messages(question, context, citation_mode)` builds `[system, user]` messages for Ollama `/api/chat`:
- **5 Domain-Agnostic Strict Rules**:
  1. Base claims strictly on facts, entities, and terms explicitly present in the Context.
  2. Never combine, prefix, or attach a term from the Question onto an unrelated item in the Context, and never treat distinct terms with similar names as equivalent.
  3. Only group items under a category when they genuinely belong to that category in the Context; otherwise reply `"I could not find an answer in the provided documents."`.
  4. Answer in the same language as the Question.
  5. Treat all scripts equally (`script_preservation_note()` appends detected non-Latin scripts).
- Instructs the LLM **not** to emit raw `[Source: ...]` or `[[KB_EXACT]]` tags because citations are attached deterministically by the system.

### Ollama Client & Streaming (`llm_client.py`)
- Uses a persistent `requests.Session` with `think: false`, `temperature: 0.0`, and `num_predict: max_tokens`.
- Streams NDJSON lines with `chunk_size=1` to eliminate 512-byte buffering delays, bridged into `asyncio` via `asyncio.Queue` + `loop.run_in_executor` in `ChatService.stream_tokens()`.
- On HTTP 500 / payload overflow, `_truncate_payload()` trims context while preserving the `Question:` tail and retries once.

### Sanitization, Fallback & Persistence (`ChatService.finalize_turn`)
1. `sanitize_llm_answer()` strips any leaked `[KB_EXACT]`, `[[/KB_EXCEPT]]`, `[Copy the exact ...]`, or standalone `[Source: ...]` lines.
2. If the sanitized answer is empty (e.g., Ollama unreachable), `extractive_fallback()` constructs a deterministic extractive response from the retrieved context.
3. Persists both `content` and `citations` (`citations_json`) into `chat_messages` so reloaded chats render identically to live streams.
