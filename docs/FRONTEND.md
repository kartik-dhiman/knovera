# Frontend Architecture (Browser SPA)

Knovera's UI is a zero-build, dark-mode Single-Page Application served from `app/web/templates/index.html` with modular ES modules under `app/web/static/`.

---

## Module Breakdown

| File | Responsibility |
|---|---|
| `app/web/templates/index.html` | App shell: collapsible sidebar, Chat Workspace, Knowledge Base editor, General Settings view, Sources drawer, and modals |
| `app/web/static/app.js` | Chat lifecycle, WebSocket state machine, 60fps streaming loop, KB CRUD, and view switching |
| `app/web/static/js/markdown.js` | Line-by-line Markdown parser, streaming preview helper, XSS escaping, and deterministic citation card renderer |
| `app/web/static/js/settings.js` | General Settings form, live Ollama & HuggingFace model managers, NDJSON pull progress, and paginated DB inspector |
| `app/web/static/styles.css` | Dark theme tokens, layout grid, orbit loader, code block/quote/citation styles |

---

## 1. WebSocket Lifecycle & Error Recovery (`app.js`)

- **Stale-Socket Protection**: `openChatSocket(chatId)` stores `chatWsChatId = chatId` and binds listeners to the specific `ws` instance. Events from closed or superseded sockets (`ws !== chatWs || chatWsChatId !== currentChatId`) are ignored.
- **60fps Streaming (`requestAnimationFrame`)**:
  - Incoming `{"type": "token"}` frames append to `streamTargetText`.
  - `scheduleStreamTick()` advances `streamDisplayedLen` smoothly at display refresh rate and renders via `formatStreamingContent(slice)`.
  - On `{"type": "complete"}`, `finalizeStream(data)` renders the server-sanitized `data.answer` + `data.citations` via `renderAssistantMessageHtml()`.
- **Disconnect & Error Recovery**:
  - `recoverFailedTurn(errorMsg)` handles unexpected `close`, `error`, or `data.error` frames by clearing `typingRow`, resetting `isAwaitingResponse`, re-enabling the send button, and rendering an inline `.msg-inline-error` banner instead of `alert()`.

---

## 2. Line-by-Line Markdown & Citation Renderer (`js/markdown.js`)

To prevent regex mangling and broken DOM during streaming:
1. **Legacy Block Extraction**: Extracts any legacy `[[KB_EXACT]]...[[/KB_EXACT]]` blocks and strips stray tags or prompt-echo placeholders.
2. **Code Protection**: Extracts fenced code blocks (```` ```lang ... ``` ````) and inline code (`` `...` ``) into placeholders **before** bold/italic parsing so `*` inside code is never converted to `<em>`.
3. **Streaming Fence Closure**: `formatStreamingContent()` strips partial trailing `[[KB_...` tokens and temporarily closes unclosed ```` ``` ```` fences so code blocks never jump while streaming.
4. **Block State Machine**: Parses headings (`#`–`###`), horizontal rules (`---`), blockquotes (`>`), `<ul>`, `<ol>`, and `<p>` line-by-line so `<p>` tags are never nested inside lists.
5. **Unified Rendering Entry Point**: `renderAssistantMessageHtml(raw, citations)` wraps `formatMessageContent()` in `try/catch` (falling back to `escapeHtml`) and appends `<details class="kb-exact">` from `citations` unless the answer is a not-found refusal. Both live streams and reloaded chat histories call this exact function.

---

## 3. General Settings, Model Managers & DB Inspector (`js/settings.js`)

- **Runtime Settings**: Loads/saves `ollama_base_url`, `retrieval_top_k`, `max_context_chars`, `chunk_size`, and `chunk_overlap` via `GET/PATCH /api/settings`, formatting FastAPI `422` validation arrays into readable messages.
- **Ollama & Embedding Managers**: Displays locally installed models alongside live remote catalogs (`ollama.com/library` and `huggingface.co/api/models`), with streaming pull progress and KB compatibility warnings when switching embedding models.
- **Paginated DB Inspector**: Queries `GET /api/settings/db-inspect?tab=...&limit=...&offset=...` across `documents`, `knowledge_bases`, `chats`, and `chunks`, with **Clear DB** confirmation.
