# Runbook

## Local Development (Python 3.14)
```bash
cd knovera
python3.14 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

Or use the one-command bootstrap script (pre-warms the embedding model before starting Uvicorn):
```bash
bash ./bootstrap_knovera.sh
```

## Ollama Setup
1. Start Ollama:
```bash
ollama serve
```
2. Pull the default model:
```bash
ollama pull qwen3.5:9b
```
3. You can also switch models, change the Ollama URL, or pull new LLMs and `sentence-transformers` embedding models at runtime from **Settings** in the bottom-left sidebar.

## Verify End-to-End
1. Open `http://127.0.0.1:8000`
2. Upload a digital-text PDF (any language) and wait for status `ready`
3. Ask a question with citations enabled and check the expandable **Source excerpt from document** card and the right-hand **Sources** drawer
4. Reload the page and reopen the chat to confirm messages and citations persist
5. Run the automated test suites:
```bash
.venv/bin/python3.14 -m unittest discover -s tests -v
node --test tests/test_markdown.mjs
```

## CLI Smoke Test
```bash
# Health check
curl -s http://127.0.0.1:8000/health

# One-shot query
curl -s -X POST http://127.0.0.1:8000/api/query \
  -H 'Content-Type: application/json' \
  -d '{"question":"Summarize the key idea","citation_mode":true,"top_k":3}'
```

## Common Issues

### Empty chunks / failed ingestion
- PDF may be scanned image-only (OCR is not supported)
- Check document status and error details via `GET /api/documents` or **Settings → Database**

### Slow first run
- Embedding model (`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`) downloads on first use (`bootstrap_knovera.sh` pre-warms it before starting the server)
- LLM downloads on first `ollama pull`

### Changing the embedding model
- Switching `EMBEDDING_MODEL` in **Settings → Embeddings** (or `.env`) only affects newly ingested documents; existing Knowledge Bases record which embedding model they were built with.
- To re-index cleanly with a new embedding model, click **Clear DB** in **Settings** (or `POST /api/settings/clear-db`) and re-upload your PDFs.

### No streaming / tokens not appearing
- Ensure the WebSocket connection (`/api/chats/ws/{chat_id}`) is open in the browser network tab
- The HTTP endpoint (`POST /api/chats/{chat_id}/ask`) is non-streaming by design

## Data Reset
Use **Clear DB** in **Settings** (`POST /api/settings/clear-db`), or stop the app and remove `./data`:
```bash
rm -rf data
```
