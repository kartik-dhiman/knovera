# Knovera

Turn any PDF into a local-first conversational knowledge base — with full multilingual support, real-time streaming, verbatim source citations, and live model management.

## High-Level Architecture

![Knovera — High-Level Architecture](docs/architecture-diagram.jpg)

For the full component breakdown, ingestion/retrieval pipeline logic, storage schema, and end-to-end streaming sequence diagram, see **[Detailed Architecture & Working](docs/ARCHITECTURE.md)**.

**Other Docs:** [Architecture](docs/ARCHITECTURE.md) · [RAG & Ingestion Pipeline](docs/RAG_PIPELINE.md) · [Frontend SPA](docs/FRONTEND.md) · [API Reference](docs/API.md) · [Runbook](docs/RUNBOOK.md) · [Tests](tests/README.md)

## UI & Screenshots

### 1. Home Screen
Empty-state landing view with a quick-ask composer, Knowledge Base selector, and collapsible left sidebar listing active/inactive chats, Knowledge Bases, and the bottom **Settings** entry point.

![Home Screen](docs/screenshots/home-screen.png)

### 2. Chat Box
Real-time WebSocket streaming workspace with 60fps Markdown rendering (code blocks, lists, quotes, inline formatting), expandable **Source excerpt from document** cards persisted across reloads, per-chat settings (`top_k`, citation toggle, user/assistant names), and an auto-resizing composer.

![Chat Box](docs/screenshots/chat-box.png)

### 3. Sources Side Pane
Toggleable right-hand drawer showing the retrieved document chunks, document names, page numbers, and relevance scores for the latest response.

![Sources Side Pane](docs/screenshots/sources-side-pane.png)

### 4. General Settings
Runtime configuration panel for `Ollama Base URL`, `Default Top K`, `Max Context Chars`, `Chunk Size`, and `Chunk Overlap` (validated with `chunk_overlap < chunk_size` and persisted to `.env`), plus live database summary badges and **Clear DB**.

![General Settings](docs/screenshots/general-settings.png)

### 5. Models Page
Dual-pane LLM manager showing locally installed Ollama models (with `size_gb`, `parameter_size`, `quantization`, and `family` metadata) alongside a live searchable catalog from `ollama.com/library` with one-click streaming downloads.

![Models Page](docs/screenshots/models-page.png)

### 6. Embeddings
Embedding model manager displaying locally cached HuggingFace models, live `sentence-transformers` models from HuggingFace Hub with download triggers, and a warning when switching embedding models for existing Knowledge Bases.

![Embeddings](docs/screenshots/embeddings.png)

### 7. Database
Server-side paginated inspector (`Documents`, `Knowledge Bases`, `Chats`, and `Chunks` across SQLite and ChromaDB) with record counts and full database reset.

![Database](docs/screenshots/database.png)

## Features

- **Upload one or many PDFs** — digital-text or mixed-language documents (streamed uploads up to 50 MB)
- **Multilingual RAG pipeline** — supports 24+ scripts and languages out of the box with `NFKC` normalization and language-aware sentence splitting
- **Vector & metadata storage** — ChromaDB for L2-normalized cosine similarity search + SQLite for documents, Knowledge Bases, and chat history
- **Real-time streaming answers** via WebSocket with 60fps Markdown rendering (code blocks, lists, quotes, inline formatting)
- **Deterministic source citations** — real retrieved chunk excerpts (`doc_name`, `page`, `excerpt`) attached automatically and persisted across chat reloads
- **Strict negative-grounding** — `temperature: 0.0` + domain-agnostic grounding rules prevent inventing facts or conflating similar terms
- **Knowledge Bases with model provenance** — bind chats to curated document sets and track which LLM and embedding model built each KB
- **Full-page General Settings** — edit runtime settings (`.env`-persisted), browse/pull live Ollama LLMs and HuggingFace `sentence-transformers` embeddings, and inspect or clear SQLite/ChromaDB via a paginated DB inspector

## Supported Languages

Knovera automatically detects and preserves text in any of these scripts:

| Family | Scripts |
|---|---|
| **Indic** | Hindi, Marathi, Sanskrit, Nepali (Devanagari), Bengali, Punjabi (Gurmukhi), Gujarati, Tamil, Telugu, Kannada, Malayalam, Odia, Sinhala |
| **East Asian** | Chinese (Simplified & Traditional), Korean (Hangul), Japanese (Hiragana, Katakana) |
| **Middle Eastern** | Arabic, Urdu, Persian |
| **Southeast Asian** | Thai, Lao, Khmer (Cambodian), Myanmar (Burmese) |
| **Other** | Russian, Ukrainian, Bulgarian (Cyrillic), Georgian, Armenian, Amharic/Tigrinya (Ethiopic), Tibetan |

## Quick Start

### One Command
```bash
cd knovera
bash ./bootstrap_knovera.sh
```

Optional (also bootstrap Ollama + pull model):
```bash
cd knovera
BOOTSTRAP_OLLAMA=1 bash ./bootstrap_knovera.sh
```

### Manual Steps (Python 3.14)
1. Create environment and install dependencies:
```bash
cd knovera
python3.14 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

2. Run Ollama and pull the default model:
```bash
ollama serve
ollama pull qwen3.5:9b
```

3. Start the app:
```bash
uvicorn app.main:app --reload
```

4. Open the UI at `http://127.0.0.1:8000`.

## Configuration

Set environment variables in `.env` (or edit them at runtime from **General Settings** in the UI):

```env
APP_NAME="Knovera"
DATA_DIR=./data
UPLOAD_DIR=./data/uploads
CHROMA_DIR=./data/chroma
SQLITE_PATH=./data/app.db

EMBEDDING_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2
CHUNK_SIZE=900
CHUNK_OVERLAP=150

OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=qwen3.5:9b
RETRIEVAL_TOP_K=3
MAX_CONTEXT_CHARS=3500
```

> **Note on models:**
> - `paraphrase-multilingual-MiniLM-L12-v2` supports 50+ languages. You can browse and download other `sentence-transformers` models directly from **Settings → Embedding Models**.
> - Changing the embedding model requires re-ingesting documents for new embeddings to match.

## API Overview

- **Ingest & Documents:** `POST /api/ingest`, `GET /api/documents`, `DELETE /api/documents/{doc_id}`
- **Knowledge Bases:** `GET/POST /api/knowledge-bases`, `GET/PATCH/DELETE /api/knowledge-bases/{kb_id}`, `POST /api/knowledge-bases/{kb_id}/documents`
- **Chats & Query:** `GET/POST /api/chats`, `GET/DELETE /api/chats/{chat_id}`, `POST /api/chats/{chat_id}/ask`, `WS /api/chats/ws/{chat_id}`, `PATCH /api/chats/{chat_id}/settings`, `PATCH /api/chats/{chat_id}/status`, `POST /api/query`
- **Settings & Admin:** `GET/PATCH /api/settings`, `GET /api/settings/models`, `POST /api/settings/models/pull`, `GET /api/settings/embeddings`, `POST /api/settings/embeddings/pull`, `GET /api/settings/db-inspect`, `POST /api/settings/clear-db`
- **Health:** `GET /health`

See [docs/API.md](docs/API.md) for request/response schemas and WebSocket event payloads.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — High-Level Design, storage schema, and end-to-end sequence diagram
- [docs/RAG_PIPELINE.md](docs/RAG_PIPELINE.md) — PDF ingestion, multilingual chunking, dynamic retrieval, negative-grounding, and sanitization
- [docs/FRONTEND.md](docs/FRONTEND.md) — Browser SPA, 60fps streaming, line-by-line Markdown parser, and WebSocket recovery
- [docs/API.md](docs/API.md) — Full REST & WebSocket API reference with schemas and validation rules
- [docs/RUNBOOK.md](docs/RUNBOOK.md) — Setup, verification, troubleshooting, and data reset guide
- [tests/README.md](tests/README.md) — Test suite overview and instructions

## Running Tests

```bash
# Python unit & FastAPI integration tests
.venv/bin/python3.14 -m unittest discover -s tests -v

# Frontend Markdown & citation rendering contract tests
node --test tests/test_markdown.mjs
```

## License

Open source. See repository for details.
