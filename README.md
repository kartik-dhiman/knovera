<div align="center">

<img src="app/web/static/knovera-icon.svg" alt="Knovera Logo" width="76" height="76" />

<h1>Knovera</h1>

<p><strong>Local-First Multilingual RAG &amp; Document Knowledge Base</strong></p>

<img src="https://capsule-render.vercel.app/api?type=rect&color=0:0f172a,50:6366f1,100:a855f7&height=6&section=header" alt="" width="100%" />

<br />

<p>
  <img src="https://img.shields.io/badge/Python-3.14%2B-0f172a?style=for-the-badge&logo=python&logoColor=3776AB" alt="Python 3.14+" />
  <img src="https://img.shields.io/badge/FastAPI-0.115%2B-0f172a?style=for-the-badge&logo=fastapi&logoColor=009688" alt="FastAPI" />
  <img src="https://img.shields.io/badge/SQLite-Embedded-0f172a?style=for-the-badge&logo=sqlite&logoColor=38BDF8" alt="SQLite" />
  <img src="https://img.shields.io/badge/ChromaDB-Vectors-0f172a?style=for-the-badge&logo=databricks&logoColor=FF6F00" alt="ChromaDB" />
  <img src="https://img.shields.io/badge/Ollama-Local%20LLM-0f172a?style=for-the-badge&logo=ollama&logoColor=F8FAFC" alt="Ollama" />
  <img src="https://img.shields.io/badge/Sentence%20Transformers-Multilingual-0f172a?style=for-the-badge&logo=huggingface&logoColor=FFD21E" alt="HuggingFace Sentence Transformers" />
</p>

<p>
  <a href="#overview">Overview</a> &middot;
  <a href="#architecture">Architecture</a> &middot;
  <a href="#interface">Interface</a> &middot;
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#configuration">Configuration</a> &middot;
  <a href="#api-usage">API</a> &middot;
  <a href="#testing">Testing</a> &middot;
  <a href="#documentation">Docs</a>
</p>

</div>

---

## Overview

**Knovera** turns digital-text PDFs into a local-first, multilingual conversational knowledge base. Document parsing, sentence-aware chunking, vector indexing, grounded LLM generation, WebSocket token streaming, and source citation persistence all run on your own machine using **FastAPI**, **SQLite**, **ChromaDB**, **Sentence-Transformers**, and **Ollama**.

### Core Capabilities

| Area | Implementation |
|---|---|
| **Document Ingestion** | Multi-PDF upload (`50 MB` default limit, 1 MB streaming writes), atomic batch validation, background indexing via `pymupdf` |
| **Multilingual Pipeline** | `NFKC` Unicode normalization, precompiled sentence splitter across 24+ scripts, L2-normalized embeddings |
| **Grounded Generation** | `temperature: 0.0`, domain-agnostic negative-grounding rules, `sanitize_llm_answer()`, automatic `extractive_fallback()` |
| **Deterministic Citations** | Real retrieved chunk excerpts (`doc_name`, `page`, `excerpt`) attached by the backend and persisted in SQLite `citations_json` |
| **Real-Time Streaming** | Unbuffered (`chunk_size=1`) Ollama streaming over WebSocket with 60fps `requestAnimationFrame` Markdown rendering |
| **Runtime Management** | Full-page Settings workspace for `.env`-persisted config, live `ollama.com/library` & HuggingFace model managers, and paginated DB inspection |

<details>
<summary><strong>Supported Scripts &amp; Languages (24+ Scripts)</strong></summary>

<br />

Knovera automatically detects non-Latin scripts in both context and questions via `detect_scripts()` and adds targeted preservation instructions to the prompt:

| Script Family | Languages / Scripts |
|---|---|
| **Indic** | Hindi, Marathi, Sanskrit, Nepali (Devanagari), Bengali, Punjabi (Gurmukhi), Gujarati, Tamil, Telugu, Kannada, Malayalam, Odia, Sinhala |
| **East Asian** | Chinese (Simplified &amp; Traditional), Korean (Hangul), Japanese (Hiragana, Katakana) |
| **Middle Eastern** | Arabic, Urdu, Persian |
| **Southeast Asian** | Thai, Lao, Khmer (Cambodian), Myanmar (Burmese) |
| **Other** | Russian, Ukrainian, Bulgarian (Cyrillic), Georgian, Armenian, Amharic / Tigrinya (Ethiopic), Tibetan |

</details>

---

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Interface](#interface)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [API Usage](#api-usage)
- [Project Structure](#project-structure)
- [Testing](#testing)
- [Documentation](#documentation)

---

## Architecture

![Knovera High-Level Architecture](docs/architecture-diagram.jpg)

Knovera separates HTTP/WebSocket transport (`app/api/`), domain services (`app/services/`), processing pipelines (`app/ingestion/`, `app/retrieval/`, `app/generation/`), and storage adapters (`app/db/`), wired together through a central `ServiceContainer` (`app/core/container.py`).

### System Architecture (Mermaid)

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

### Query & Streaming Data Flow

```mermaid
sequenceDiagram
    actor User
    participant UI as Browser (app.js + markdown.js)
    participant WS as WS /api/chats/ws/{chat_id}
    participant Chat as ChatService
    participant RAG as rag_pipeline + Retriever
    participant LLM as prompt_builder + LLMClient
    participant DB as SQLite & ChromaDB

    User->>UI: Ask question
    UI->>WS: JSON {question, citation_mode, top_k}
    WS-->>UI: {"type": "info", "message": "retrieving context"}
    WS->>Chat: prepare_turn(chat_id, question, top_k, citation_mode)
    Chat->>DB: Persist user message & resolve KB/doc scope
    Chat->>RAG: is_broad_question() -> retrieve top-k chunks
    RAG->>DB: Embed query -> ChromaDB cosine search
    RAG->>LLM: build_messages() with strict grounding rules
    WS-->>UI: {"type": "info", "message": "generating answer"}

    WS->>Chat: stream_tokens(prompt, max_tokens)
    Chat->>LLM: Ollama /api/chat (stream=true, temperature=0.0)
    loop Token stream (chunk_size=1)
        LLM-->>WS: {"type": "token", "content": "..."}
        WS-->>UI: 60fps rAF Markdown preview
    end

    WS->>Chat: finalize_turn() -> sanitize_llm_answer() + build_citations()
    Chat->>DB: Save message & citations_json
    WS-->>UI: {"type": "complete", "answer", "citations", "messages"}
    UI->>UI: renderAssistantMessageHtml(answer, citations)
```

### Retrieval & Query Modes

| Mode / Endpoint | Streaming | History & Citations Persisted | Retrieval Floor (`top_k`) | Context Budget |
|---|---|---|---|---|
| `WS /api/chats/ws/{chat_id}` | Yes (token-by-token) | Yes (`chat_messages.citations_json`) | `max(top_k, 5)` / `max(top_k * 2, 8)` broad | `4000` / `6000` chars |
| `POST /api/chats/{chat_id}/ask` | No (single JSON response) | Yes (`chat_messages.citations_json`) | `max(top_k, 5)` / `max(top_k * 2, 8)` broad | `4000` / `6000` chars |
| `POST /api/query` | No (stateless) | No | `max(top_k, 5)` / `max(top_k * 2, 8)` broad | `4000` / `6000` chars |

> For internal implementation details, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/RAG_PIPELINE.md](docs/RAG_PIPELINE.md), and [docs/FRONTEND.md](docs/FRONTEND.md).

---

## Interface

### 1. Home Screen
Empty-state workspace with a quick-ask composer, Knowledge Base selector, and collapsible sidebar for chats, Knowledge Bases, and Settings.

![Home Screen](docs/screenshots/home-screen.png)

### 2. Chat Box
Real-time WebSocket streaming view with line-by-line Markdown rendering (fenced code blocks, inline code, lists, quotes), persisted source excerpt cards, and per-chat retrieval controls.

![Chat Box](docs/screenshots/chat-box.png)

### 3. Sources Side Pane
Toggleable right-hand drawer displaying retrieved document names, page numbers, and chunk relevance scores for the active response.

![Sources Side Pane](docs/screenshots/sources-side-pane.png)

### 4. General Settings
Runtime configuration for `Ollama Base URL`, `Default Top K`, `Max Context Chars`, `Chunk Size`, and `Chunk Overlap` (persisted to `.env` with overlap validation), plus live DB summary badges and **Clear DB**.

![General Settings](docs/screenshots/general-settings.png)

### 5. Models Page
Dual-pane Ollama manager showing installed local models (`size_gb`, `parameter_size`, `quantization`, `family`) alongside a live catalog from `ollama.com/library` with streaming download progress.

![Models Page](docs/screenshots/models-page.png)

### 6. Embeddings
Embedding manager listing locally cached HuggingFace models, live `sentence-transformers` models from HuggingFace Hub, and KB compatibility warnings when switching embedding models.

![Embeddings](docs/screenshots/embeddings.png)

### 7. Database
Server-side paginated inspector (`Documents`, `Knowledge Bases`, `Chats`, and `Chunks` across SQLite and ChromaDB) with full database reset.

![Database](docs/screenshots/database.png)

---

## Quick Start

### Prerequisites
- **Python 3.14+**
- **Ollama** (optional for extractive fallback, required for LLM generation)
- **Node.js** (optional, for running frontend contract tests)

### One-Command Bootstrap

```bash
git clone https://github.com/kartik-dhiman/knovera.git
cd knovera
bash ./bootstrap_knovera.sh
```

To also install/start Ollama and pull the default model (`qwen3.5:9b`):

```bash
BOOTSTRAP_OLLAMA=1 bash ./bootstrap_knovera.sh
```

### Manual Setup

```bash
# 1. Create virtual environment and install dependencies
python3.14 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# 2. Start Ollama and pull the default model
ollama serve
ollama pull qwen3.5:9b

# 3. Start the FastAPI server
uvicorn app.main:app --reload
```

Open **`http://127.0.0.1:8000`** in your browser.

---

## Configuration

Copy `.env.example` to `.env` or configure settings at runtime via **Settings** in the UI (changes are validated and written back to `.env`).

<details>
<summary><strong>Environment Variables Reference (<code>app/core/config.py</code>)</strong></summary>

<br />

| Variable | Default | Description |
|---|---|---|
| `APP_NAME` | `"Knovera"` | Application display title |
| `APP_ENV` | `"dev"` | Runtime environment identifier |
| `DATA_DIR` | `"./data"` | Base data directory |
| `UPLOAD_DIR` | `"./data/uploads"` | Uploaded PDF storage directory |
| `CHROMA_DIR` | `"./data/chroma"` | ChromaDB persistence directory |
| `SQLITE_PATH` | `"./data/app.db"` | SQLite database file path |
| `COLLECTION_NAME` | `"pdf_chunks"` | ChromaDB collection name |
| `EMBEDDING_MODEL` | `"sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"` | Active HuggingFace embedding model |
| `CHUNK_SIZE` | `900` | Maximum characters per chunk (`100..20000`) |
| `CHUNK_OVERLAP` | `150` | Overlap characters between chunks (`0 <= overlap < chunk_size`) |
| `OLLAMA_BASE_URL` | `"http://localhost:11434"` | Ollama server base URL (`http`/`https`) |
| `OLLAMA_MODEL` | `"qwen3.5:9b"` | Active Ollama model name |
| `RETRIEVAL_TOP_K` | `3` | Base `top_k` setting (`1..20`) |
| `MAX_CONTEXT_CHARS` | `3500` | Maximum context character setting (`500..32000`) |
| `MAX_UPLOAD_MB` | `50` | Per-file PDF upload limit in MB |

</details>

> **Note:** Changing `EMBEDDING_MODEL` only applies to newly ingested documents. Existing Knowledge Bases record the embedding and LLM models they were created with; use **Clear DB** in Settings before re-ingesting if you switch embedding models.

---

## API Usage

### Endpoint Summary

| Domain | Endpoints |
|---|---|
| **Ingest &amp; Docs** | `POST /api/ingest`, `GET /api/documents`, `DELETE /api/documents/{doc_id}` |
| **Knowledge Bases** | `GET /api/knowledge-bases`, `POST /api/knowledge-bases`, `GET /api/knowledge-bases/{kb_id}`, `PATCH /api/knowledge-bases/{kb_id}`, `POST /api/knowledge-bases/{kb_id}/documents`, `DELETE /api/knowledge-bases/{kb_id}` |
| **Chats &amp; Query** | `GET /api/chats`, `POST /api/chats`, `GET /api/chats/{chat_id}`, `POST /api/chats/{chat_id}/ask`, `WS /api/chats/ws/{chat_id}`, `PATCH /api/chats/{chat_id}/settings`, `PATCH /api/chats/{chat_id}/status`, `DELETE /api/chats/{chat_id}`, `POST /api/query` |
| **Settings &amp; Admin** | `GET /api/settings`, `PATCH /api/settings`, `GET /api/settings/models`, `POST /api/settings/models/pull`, `GET /api/settings/embeddings`, `POST /api/settings/embeddings/pull`, `GET /api/settings/db-inspect`, `POST /api/settings/clear-db` |
| **Health** | `GET /health` |

<details>
<summary><strong>Practical API Examples (<code>curl</code>)</strong></summary>

<br />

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

</details>

See [docs/API.md](docs/API.md) for full request/response schemas, validation rules, and WebSocket event formats.

---

## Project Structure

<details>
<summary><strong>Repository Directory Tree</strong></summary>

<br />

```text
knovera/
├── app/
│   ├── api/                        # Thin FastAPI REST & WebSocket routers
│   │   ├── chats.py
│   │   ├── documents.py
│   │   ├── ingest.py
│   │   ├── knowledge_bases.py
│   │   ├── query.py
│   │   └── settings.py
│   ├── core/                       # Settings, DI container, exceptions, logging, Unicode utils
│   ├── db/                         # SQLiteStore & Chroma VectorStore
│   ├── generation/                 # Ollama LLMClient, prompt_builder, sanitize_llm_answer
│   ├── ingestion/                  # PyMuPDF parser, multilingual chunker, embedder, indexer
│   ├── retrieval/                  # Context builder, rag_pipeline, Retriever
│   ├── schemas/                    # Pydantic request/response models
│   ├── services/                   # Document, KB, Chat, Settings, ModelCatalog, DatabaseAdmin services
│   ├── web/
│   │   ├── routes.py
│   │   ├── static/
│   │   │   ├── app.js
│   │   │   ├── styles.css
│   │   │   ├── knovera-icon.svg
│   │   │   └── js/
│   │   │       ├── markdown.js
│   │   │       └── settings.js
│   │   └── templates/
│   │       └── index.html
│   └── main.py
├── docs/
│   ├── API.md
│   ├── ARCHITECTURE.md
│   ├── FRONTEND.md
│   ├── RAG_PIPELINE.md
│   ├── RUNBOOK.md
│   ├── architecture-diagram.jpg
│   └── screenshots/
├── tests/
│   ├── README.md
│   ├── test_api.py                 # FastAPI & WebSocket integration tests
│   ├── test_core.py                # Chunker, SQLite, Settings & sanitization unit tests
│   └── test_markdown.mjs           # Frontend Markdown, streaming & citation contract tests
├── .env.example
├── bootstrap_knovera.sh
├── README.md
└── requirements.txt
```

</details>

---

## Testing

```bash
# Python unit & FastAPI integration tests
.venv/bin/python3.14 -m unittest discover -s tests -v

# Frontend syntax checks
node --check app/web/static/js/markdown.js
node --check app/web/static/js/settings.js
node --check app/web/static/app.js

# Frontend Markdown & citation rendering contract tests
node --test tests/test_markdown.mjs
```

---

## Documentation

| Document | Description |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | High-Level Design, DI container, storage schema, and sequence flow |
| [docs/RAG_PIPELINE.md](docs/RAG_PIPELINE.md) | Ingestion, multilingual chunking, dynamic retrieval, grounding, and sanitization |
| [docs/FRONTEND.md](docs/FRONTEND.md) | Browser SPA, 60fps streaming, line-by-line Markdown parser, and WebSocket recovery |
| [docs/API.md](docs/API.md) | Full REST &amp; WebSocket API reference with schemas and validation bounds |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Local setup, troubleshooting, model switching, and database reset |
| [tests/README.md](tests/README.md) | Test suite overview and execution guide |

---

## License

Open source. See repository for details.
