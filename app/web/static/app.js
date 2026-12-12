let currentChatId = null;
let currentView = 'chats';
let kbCache = [];

/* websocket used for socket-based chat queries */
let chatWs = null;
let chatWsReady = false;

function openChatSocket(chatId) {
  if (chatWs) {
    chatWs.close();
    chatWs = null;
    chatWsReady = false;
  }
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  chatWs = new WebSocket(`${scheme}://${location.host}/api/chats/ws/${chatId}`);

  chatWs.addEventListener('open', () => {
    console.log('WebSocket opened for chat', chatId);
    chatWsReady = true;
  });

  chatWs.addEventListener('message', (ev) => {
    let data;
    try {
      data = JSON.parse(ev.data);
    } catch {
      return;
    }
    handleWsMessage(data);
  });

  chatWs.addEventListener('close', () => {
    console.log('WebSocket closed');
    chatWs = null;
    chatWsReady = false;
  });

  chatWs.addEventListener('error', (ev) => {
    console.error('WebSocket error', ev);
  });
}

let isAwaitingResponse = false;
let streamTargetText = '';
let streamDisplayedLen = 0;
let streamRafId = 0;
let streamPendingComplete = null;

function formatStreamingContent(raw) {
  let preview = raw.replace(/\[\[\/?KB(?:_[A-Z]*)?$/i, '');
  const openMatches = [...preview.matchAll(/\[\[KB_(?:EXACT|EXCEPT|EXCERPT)\]\]/gi)];
  const closeMatches = [...preview.matchAll(/\[\[\/KB_(?:EXACT|EXCEPT|EXCERPT)\]\]/gi)];
  const lastOpen = openMatches.length ? openMatches[openMatches.length - 1].index : -1;
  const lastClose = closeMatches.length ? closeMatches[closeMatches.length - 1].index : -1;
  if (lastOpen > lastClose) {
    preview += '\n[[/KB_EXACT]]';
  }
  return formatMessageContent(preview);
}

function resetStreamState() {
  if (streamRafId) {
    cancelAnimationFrame(streamRafId);
    streamRafId = 0;
  }
  streamTargetText = '';
  streamDisplayedLen = 0;
  streamPendingComplete = null;
}

function finalizeStream(data) {
  const box = document.getElementById('chatMessages');
  const streamContent = box && box.querySelector('.msg-content[data-is-streaming="true"]');
  if (streamContent) {
    streamContent.innerHTML = formatMessageContent(streamTargetText || (data && data.answer) || '');
    streamContent.removeAttribute('data-is-streaming');
    const row = document.getElementById('streamingRow');
    if (row) row.removeAttribute('id');
  }

  const typingRow = document.getElementById('typingRow');
  if (typingRow) typingRow.remove();

  resetStreamState();
  if (data && data.citations) renderCitations(data.citations);
  isAwaitingResponse = false;
  syncSendButtons();
  if (data && data.chat_id) refreshChats();
}

function scheduleStreamTick() {
  if (streamRafId) return;
  streamRafId = requestAnimationFrame(() => {
    streamRafId = 0;
    const box = document.getElementById('chatMessages');
    const activeStream = box && box.querySelector('.msg-content[data-is-streaming="true"]');
    if (!activeStream) {
      resetStreamState();
      return;
    }

    const remaining = streamTargetText.length - streamDisplayedLen;
    if (remaining > 0) {
      const step = streamPendingComplete
        ? Math.max(3, Math.ceil(remaining / 4))
        : Math.max(1, Math.ceil(remaining / 8));
      streamDisplayedLen = Math.min(streamTargetText.length, streamDisplayedLen + step);

      const slice = streamTargetText.slice(0, streamDisplayedLen);
      activeStream.innerHTML = `${formatStreamingContent(slice)}<span class="stream-cursor" aria-hidden="true"></span>`;
      box.scrollTop = box.scrollHeight;
    }

    if (streamDisplayedLen < streamTargetText.length) {
      scheduleStreamTick();
    } else if (streamPendingComplete) {
      finalizeStream(streamPendingComplete);
    }
  });
}

function handleWsMessage(data) {
  if (data.error) {
    const typingRow = document.getElementById('typingRow');
    if (typingRow) typingRow.remove();
    resetStreamState();
    isAwaitingResponse = false;
    syncSendButtons();
    alert(data.error);
    return;
  }

  // ── "info" status messages (retrieving / generating) ──────────────────────
  if (data.type === "info") {
    const typingRow = document.getElementById('typingRow');
    if (typingRow) {
      const dots = typingRow.querySelector('.typing-dots');
      if (dots) dots.title = data.message || '';
    }
    return;
  }

  // ── Streaming token ────────────────────────────────────────────────────────
  if (data.type === "token") {
    const box = document.getElementById('chatMessages');
    if (!box) return;

    let streamContent = box.querySelector('.msg-content[data-is-streaming="true"]');

    if (!streamContent) {
      const typingRow = document.getElementById('typingRow');
      if (typingRow) typingRow.remove();

      resetStreamState();

      const msgRow = document.createElement('div');
      msgRow.className = 'message-row assistant';
      msgRow.id = 'streamingRow';
      msgRow.innerHTML = `
        <div class="message assistant">
          <div class="msg-role">${escapeHtml(currentAssistantName)}</div>
          <div class="msg-content" data-is-streaming="true"></div>
        </div>`;
      box.appendChild(msgRow);
      streamContent = msgRow.querySelector('.msg-content[data-is-streaming="true"]');
    }

    streamTargetText += data.content;
    scheduleStreamTick();
    return;
  }

  // ── Complete ───────────────────────────────────────────────────────────────
  if (data.type === "complete") {
    if (streamDisplayedLen < streamTargetText.length) {
      streamPendingComplete = data;
      scheduleStreamTick();
    } else {
      finalizeStream(data);
    }
    return;
  }

  // ── Legacy fallback (non-streaming HTTP response) ─────────────────────────
  const typingRow = document.getElementById('typingRow');
  if (typingRow) typingRow.remove();
  isAwaitingResponse = false;
  syncSendButtons();
  if (data.messages) renderChatWithTyping(data.messages);
  if (data.citations) renderCitations(data.citations);
  if (data.chat_id) refreshChats();
}

let currentUserName = 'User';
let currentAssistantName = 'Assistant';
let showInactiveChats = false;
let kbEditorMode = 'create';
let editingKbId = null;
let settingsChatId = null;
let currentCitationMode = true;
let currentTopK = 3;

function syncChatHeaderActions() {
  const hasChat = Boolean(currentChatId);
  const ids = ['openChatSettingsBtn', 'openAdditionalInfoBtn', 'reloadChatBtn'];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.classList.toggle('d-none', !hasChat);
  }
}

function syncChatWorkspace() {
  const hasChat = Boolean(currentChatId);
  const empty = document.getElementById('chatEmptyState');
  const convo = document.getElementById('chatConversation');
  const stage = document.getElementById('chatStage');
  if (empty) empty.classList.toggle('d-none', hasChat);
  if (convo) convo.classList.toggle('d-none', !hasChat);
  if (stage) stage.classList.toggle('is-empty', !hasChat);
  syncSendButtons();
}

function syncSendButtons() {
  const quickInput = document.getElementById('quickQuestionInput');
  const quickSendBtn = document.getElementById('quickSendBtn');
  if (quickInput && quickSendBtn) {
    quickSendBtn.disabled = !quickInput.value.trim();
  }

  const chatInput = document.getElementById('question');
  const askBtn = document.getElementById('askBtn');
  if (chatInput && askBtn) {
    askBtn.disabled = isAwaitingResponse || !chatInput.value.trim();
  }
}

function clearActiveChat() {
  currentChatId = null;
  isAwaitingResponse = false;
  resetStreamState();
  document.getElementById('activeChatTitle').textContent = '';
  document.getElementById('chatMessages').innerHTML = '';
  syncChatHeaderActions();
  syncChatWorkspace();
}

function syncQuickKbHint() {
  const select = document.getElementById('quickKbSelect');
  const wrap = document.getElementById('quickKbWrap');
  if (!select || !wrap) return;
  wrap.classList.toggle('has-value', Boolean(select.value));
}

function openCenteredNewChatInput() {
  clearActiveChat();
  closeChatSettingsModal();
  closeAdditionalInfoModal();
  setView('chats');
  const input = document.getElementById('quickQuestionInput');
  if (input) {
    input.value = '';
    input.focus();
  }
  const questionInput = document.getElementById('question');
  if (questionInput) questionInput.value = '';
  syncSendButtons();
}

function setModalOpen(modalId, isOpen) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.toggle('d-none', !isOpen);
  modal.style.display = isOpen ? 'flex' : 'none';
  modal.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
}

function setChatSettingsModalOpen(isOpen) {
  setModalOpen('chatSettingsModal', isOpen);
}

function setAdditionalInfoModalOpen(isOpen) {
  const panel = document.getElementById('additionalInfoModal');
  if (!panel) return;
  panel.classList.toggle('d-none', !isOpen);
  panel.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
}

function setGeneralSettingsModalOpen(isOpen) {
  setModalOpen('generalSettingsModal', isOpen);
}

function toggleSourcesPanel() {
  const panel = document.getElementById('additionalInfoModal');
  if (!panel) return;
  setAdditionalInfoModalOpen(panel.classList.contains('d-none'));
}

function normalizeTopK(value, fallback = 3) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(20, Math.floor(parsed)));
}

function setView(view) {
  currentView = view;
  document.getElementById('chatsView').classList.toggle('d-none', view !== 'chats');
  document.getElementById('kbView').classList.toggle('d-none', view !== 'kb');
  document.getElementById('settingsView').classList.toggle('d-none', view !== 'settings');
  document.getElementById('leftChatsPanel').classList.toggle('d-none', view === 'kb');
  document.getElementById('leftKbPanel').classList.toggle('d-none', view !== 'kb');
  const chatsBtn = document.getElementById('menuChatsBtn');
  const kbBtn = document.getElementById('menuKbBtn');
  chatsBtn.classList.toggle('is-active', view === 'chats');
  chatsBtn.setAttribute('aria-selected', view === 'chats' ? 'true' : 'false');
  kbBtn.classList.toggle('is-active', view === 'kb');
  kbBtn.setAttribute('aria-selected', view === 'kb' ? 'true' : 'false');
}

function selectedDocumentIds() {
  return Array.from(document.querySelectorAll('input[name="docSelect"]:checked')).map((el) => el.value);
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatMessageContent(raw) {
  if (!raw) return '<p></p>';

  // ── 1. Extract KB_EXACT blocks before any escaping ──────────────────────
  const exactBlocks = [];
  let text = raw.replace(/\[\[KB_(?:EXACT|EXCEPT|EXCERPT)\]\]([\s\S]*?)\[\[\/KB_(?:EXACT|EXCEPT|EXCERPT)\]\]/gi, (_, block) => {
    const lines = String(block || '')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);

    if (!lines.length) return '';

    // Group lines as source-header vs excerpt
    const bodyHtml = lines.map(line => {
      if (/^\[(?:Source|source|स्रोत):/i.test(line)) {
        return `<div class="kb-source-tag">${escapeHtml(line)}</div>`;
      }
      return `<div class="kb-exact-line">"${escapeHtml(line)}"</div>`;
    }).join('');

    const html = `
      <details class="kb-exact">
        <summary>
          <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <path d="M14 2v6h6M16 13H8M16 17H8" stroke-linecap="round" />
          </svg>
          <span>Source excerpt from document</span>
        </summary>
        <div class="kb-exact-body">${bodyHtml}</div>
      </details>`;
    const token = `__KBEXACT${exactBlocks.length}__`;
    exactBlocks.push({ token, html });
    return `\n\n${token}\n\n`;
  });

  // Strip any orphaned / unmatched [[KB_EXACT]] or [[/KB_EXACT]] tags
  // (small models sometimes emit a closing tag without the opening, or vice versa)
  text = text
    .replace(/\[\[KB_(?:EXACT|EXCEPT|EXCERPT)\]\]/gi, '')
    .replace(/\[\[\/KB_(?:EXACT|EXCEPT|EXCERPT)\]\]/gi, '');

  // ── 2. Escape HTML in non-block text ────────────────────────────────────
  // Split on the tokens so we don't escape them
  const parts = text.split(/(__KBEXACT\d+__)/);
  const processedParts = parts.map(part => {
    if (/^__KBEXACT\d+__$/.test(part)) return part; // leave token untouched
    return escapeHtml(part);
  });
  text = processedParts.join('');

  // ── 3. Inline markdown ───────────────────────────────────────────────────
  text = text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

  // ── 4. Source tag lines  e.g. [Source: doc | page 2] ────────────────────
  text = text.replace(
    /(^|\n)(\[(?:Source|source|स्रोत):[^\]\n]+\])/g,
    '$1<span class="msg-source">$2</span>'
  );

  // ── 5. Convert to structured HTML blocks ────────────────────────────────
  const blocks = text.split(/\n{2,}/);
  const htmlBlocks = blocks.map(block => {
    const trimmed = block.trim();
    if (!trimmed) return '';

    // KB_EXACT placeholder — returned as-is to be replaced later
    if (/^__KBEXACT\d+__$/.test(trimmed)) return trimmed;

    // Numbered list  (lines starting with "1. " "2. " etc)
    const numberedLines = trimmed.split('\n').filter(l => /^\d+\.\s/.test(l.trim()));
    if (numberedLines.length >= 2 || (numberedLines.length === 1 && trimmed.split('\n').length === 1)) {
      const items = trimmed.split('\n')
        .filter(l => /^\d+\.\s/.test(l.trim()))
        .map(l => `<li>${l.replace(/^\d+\.\s+/, '')}</li>`)
        .join('');
      if (items) return `<ol class="msg-list">${items}</ol>`;
    }

    // Bullet list  (lines starting with "- " or "• " or "* ")
    const bulletLines = trimmed.split('\n').filter(l => /^[-•*]\s/.test(l.trim()));
    if (bulletLines.length >= 1 && bulletLines.length === trimmed.split('\n').filter(l => l.trim()).length) {
      const items = trimmed.split('\n')
        .filter(l => l.trim())
        .map(l => `<li>${l.replace(/^[-•*]\s+/, '')}</li>`)
        .join('');
      return `<ul class="msg-list">${items}</ul>`;
    }

    // Mixed block with some bullet lines
    const lines = trimmed.split('\n');
    const hasBullets = lines.some(l => /^[-•*]\s/.test(l.trim()) || /^\d+\.\s/.test(l.trim()));
    if (hasBullets) {
      const listItems = lines
        .filter(l => l.trim())
        .map(l => {
          if (/^[-•*]\s/.test(l.trim())) return `<li>${l.replace(/^[-•*]\s+/, '')}</li>`;
          if (/^\d+\.\s/.test(l.trim())) return `<li>${l.replace(/^\d+\.\s+/, '')}</li>`;
          return `<p>${l}</p>`;
        })
        .join('');
      return `<ul class="msg-list">${listItems}</ul>`;
    }

    // Headings (e.g. # / ## / ###)
    if (/^#{1,3}\s+/.test(trimmed) && !trimmed.includes('\n')) {
      const level = trimmed.match(/^(#{1,3})/)[1].length + 2;
      return `<h${level} class="msg-heading">${trimmed.replace(/^#{1,3}\s+/, '')}</h${level}>`;
    }

    // Plain paragraph — join internal newlines as <br>
    return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
  });

  let html = htmlBlocks.join('');

  // ── 6. Reinject KB_EXACT blocks ─────────────────────────────────────────
  for (const block of exactBlocks) {
    html = html
      .replace(`<p>${block.token}</p>`, block.html)
      .replace(`<ol class="msg-list"><li>${block.token}</li></ol>`, block.html)
      .replace(block.token, block.html);
  }

  return html || '<p></p>';
}


function makeMessageNode(msg) {
  const row = document.createElement('div');
  row.className = `message-row ${msg.role}`;
  const roleLabel = msg.role === 'user' ? currentUserName : currentAssistantName;
  const bubble = document.createElement('div');
  bubble.className = `message ${msg.role}`;
  bubble.innerHTML = `
    <div class="msg-role">${escapeHtml(roleLabel)}</div>
    <div class="msg-content">${formatMessageContent(msg.content || '')}</div>
  `;
  row.appendChild(bubble);
  return row;
}

function renderMessages(messages) {
  const box = document.getElementById('chatMessages');
  box.innerHTML = '';

  if (!messages || !messages.length) {
    return;
  }

  for (const msg of messages) {
    box.appendChild(makeMessageNode(msg));
  }
  box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
  requestAnimationFrame(() => {
    box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
  });
}

function waveLoaderHtml(label = '') {
  const loader = `
    <span class="orbit-loader" aria-hidden="true">
      <img src="/static/knovera-icon.svg" alt="" class="orbit-logo" />
      <span class="orbit-ring">
        <span></span><span></span><span></span><span></span><span></span><span></span>
      </span>
    </span>`;
  if (!label) return loader;
  return `<div class="loader-block" role="status">${loader}<span>${escapeHtml(label)}</span></div>`;
}

function addTypingPlaceholder() {
  const box = document.getElementById('chatMessages');
  const row = document.createElement('div');
  row.className = 'message-row assistant';
  row.id = 'typingRow';
  row.innerHTML = `
    <div class="message assistant">
      <div class="msg-role">${escapeHtml(currentAssistantName)}</div>
      <div class="msg-content">${waveLoaderHtml()}</div>
    </div>
  `;
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function typeAssistantText(text) {
  const row = document.getElementById('typingRow');
  if (!row) return;

  const content = row.querySelector('.msg-content');
  const role = row.querySelector('.msg-role');
  role.textContent = currentAssistantName;

  let current = '';
  for (let i = 0; i < (text || '').length; i += 1) {
    current += text[i];
    content.innerHTML = formatMessageContent(current);
    document.getElementById('chatMessages').scrollTop = document.getElementById('chatMessages').scrollHeight;
    const ch = text[i];
    if (ch === '.' || ch === '!' || ch === '?') {
      await sleep(90);
    } else if (ch === ',' || ch === ';' || ch === ':') {
      await sleep(45);
    } else {
      await sleep(14);
    }
  }
}

async function renderChatWithTyping(messages) {
  const box = document.getElementById('chatMessages');
  box.innerHTML = '';
  if (!messages || !messages.length) {
    renderMessages(messages);
    return;
  }

  const lastAssistantIndex = [...messages].map((m) => m.role).lastIndexOf('assistant');
  messages.forEach((msg, idx) => {
    if (idx !== lastAssistantIndex) {
      box.appendChild(makeMessageNode(msg));
    }
  });

  const lastMsg = messages[lastAssistantIndex];
  if (!lastMsg) {
    box.scrollTop = box.scrollHeight;
    return;
  }

  addTypingPlaceholder();
  await sleep(360);
  await typeAssistantText(lastMsg.content || '');
  box.scrollTop = box.scrollHeight;
}

function renderCitations(citations) {
  const ul = document.getElementById('citations');
  ul.innerHTML = '';
  if (!citations || !citations.length) {
    ul.innerHTML = '<li class="text-muted">No citations for last response.</li>';
    return;
  }
  for (const c of citations || []) {
    const li = document.createElement('li');
    li.textContent = `${c.doc_name} p.${c.page} (score=${c.score})`;
    ul.appendChild(li);
  }
}

async function refreshDocs(preselectedIds = null) {
  const wrap = document.getElementById('docsChecklist');
  const selectedNow = preselectedIds ? new Set(preselectedIds) : new Set(selectedDocumentIds());
  if (wrap) wrap.innerHTML = waveLoaderHtml('Loading documents...');
  const res = await fetch('/api/documents');
  const data = await res.json();
  wrap.innerHTML = '';

  for (const doc of data.items || []) {
    const disabled = doc.status !== 'ready' ? 'disabled' : '';
    const checked = selectedNow.has(doc.id) ? 'checked' : '';
    const row = document.createElement('label');
    row.className = 'doc-row d-flex justify-content-between align-items-center gap-2';

    let deleteBtn = '';
    if (doc.status === 'ready') {
      deleteBtn = `<button type="button" class="btn btn-sm btn-outline-danger delete-doc-btn" data-doc-id="${escapeHtml(String(doc.id))}" title="Delete document">×</button>`;
    }

    row.innerHTML = `
      <span class="small text-truncate">
        <input class="form-check-input me-2" type="checkbox" name="docSelect" value="${escapeHtml(String(doc.id))}" ${disabled} ${checked} />
        ${escapeHtml(doc.name || '')}
      </span>
      <div class="d-flex align-items-center gap-2">
        <span class="badge ${doc.status === 'ready' ? 'text-bg-success' : 'text-bg-secondary'}">${escapeHtml(doc.status || '')}</span>
        ${deleteBtn}
      </div>
    `;
    wrap.appendChild(row);
  }

  // Attach delete handlers
  for (const btn of wrap.querySelectorAll('.delete-doc-btn')) {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();

      const docId = btn.dataset.docId;
      const docName = btn.parentElement.parentElement.querySelector('.text-truncate').textContent.trim();

      if (!confirm(`Delete "${docName}"? This cannot be undone.`)) {
        return;
      }

      const deleteRes = await fetch(`/api/documents/${docId}`, {
        method: 'DELETE',
      });

      if (!deleteRes.ok) {
        alert('Failed to delete document.');
        return;
      }

      await refreshDocs();
    });
  }
}

function renderKbSelect() {
  const quickSelect = document.getElementById('quickKbSelect');
  if (!quickSelect) return;
  const quickCurrent = quickSelect.value;
  quickSelect.innerHTML = '<option value="">Choose Document</option>';
  for (const kb of kbCache) {
    const opt = document.createElement('option');
    opt.value = kb.id;
    opt.textContent = kb.name;
    quickSelect.appendChild(opt);
  }
  const addKbOpt = document.createElement('option');
  addKbOpt.value = '__add_kb__';
  addKbOpt.textContent = 'Add Knowledge Base';
  quickSelect.appendChild(addKbOpt);
  quickSelect.value = (quickCurrent && quickCurrent !== '__add_kb__') ? quickCurrent : '';
  syncQuickKbHint();
}

async function setKbEditorMode(mode, kb = null) {
  kbEditorMode = mode;
  const panel = document.getElementById('kbEditorPanel');
  const chip = document.getElementById('kbModeChip');
  if (mode === 'create') {
    editingKbId = null;
    panel.dataset.mode = 'create';
    chip.textContent = 'Create mode';
    chip.classList.remove('text-bg-secondary');
    chip.classList.add('text-bg-primary');
    document.getElementById('kbEditorModeLabel').textContent = 'Create Knowledge Base';
    document.getElementById('saveKbBtn').textContent = 'Create KB';
    document.getElementById('kbName').value = '';
    await refreshDocs([]);
    return;
  }

  if (!kb) return;
  editingKbId = kb.id;
  panel.dataset.mode = 'edit';
  chip.textContent = 'Edit mode';
  chip.classList.remove('text-bg-primary');
  chip.classList.add('text-bg-secondary');
  document.getElementById('kbEditorModeLabel').textContent = 'Edit Knowledge Base';
  document.getElementById('saveKbBtn').textContent = 'Save Changes';
  document.getElementById('kbName').value = kb.name;
  await refreshDocs(kb.document_ids || []);
}

async function refreshKnowledgeBases() {
  const list = document.getElementById('kbList');
  if (list && !kbCache.length) list.innerHTML = waveLoaderHtml('Loading...');
  const res = await fetch('/api/knowledge-bases');
  kbCache = await res.json();

  renderKbSelect();

  list.innerHTML = '';

  if (!kbCache.length) {
    list.innerHTML = '<p class="text-muted small">No knowledge bases yet.</p>';
    await setKbEditorMode('create');
    return;
  }

  for (const kb of kbCache) {
    const div = document.createElement('div');
    div.className = `kb-card ${editingKbId === kb.id ? 'active' : ''}`;
    div.dataset.kbId = kb.id;
    const safeKbId = escapeHtml(String(kb.id));
    const safeDocs = (kb.document_names || []).map((name) => escapeHtml(name)).join(', ') || 'No docs';
    const embedShort = (kb.embedding_model || '').split('/').pop();
    const modelParts = [
      kb.llm_model ? `LLM: ${kb.llm_model}` : '',
      embedShort ? `Embed: ${embedShort}` : '',
    ].filter(Boolean).map((m) => escapeHtml(m));
    const modelLine = modelParts.length ? `<div class="db-inspector-meta mt-1">${modelParts.join(' · ')}</div>` : '';
    div.innerHTML = `
      <div class="d-flex justify-content-between align-items-start gap-2">
        <div>
          <div class="fw-semibold">${escapeHtml(kb.name || '')}</div>
          <div class="small text-muted">${safeDocs}</div>
          ${modelLine}
        </div>
        <span class="badge text-bg-primary">${escapeHtml(String(kb.document_count ?? 0))}</span>
      </div>
      <div class="d-flex gap-2 mt-2">
        <button class="btn btn-sm btn-outline-primary" data-action="use" data-kb-id="${safeKbId}">Use in Chat</button>
        <button class="btn btn-sm btn-outline-danger" data-action="delete" data-kb-id="${safeKbId}">Delete</button>
      </div>
    `;
    list.appendChild(div);
  }

  for (const card of list.querySelectorAll('.kb-card')) {
    card.addEventListener('click', async () => {
      const kbId = card.dataset.kbId;
      if (!kbId) return;
      const kb = kbCache.find((x) => x.id === kbId);
      if (!kb) return;
      await setKbEditorMode('edit', kb);
      await refreshKnowledgeBases();
    });
  }

  for (const btn of list.querySelectorAll('button[data-action="use"]')) {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const quickSelect = document.getElementById('quickKbSelect');
      if (quickSelect) {
        quickSelect.value = btn.dataset.kbId || '';
        syncQuickKbHint();
      }
      setView('chats');
    });
  }

  for (const btn of list.querySelectorAll('button[data-action="delete"]')) {
    btn.addEventListener('click', async (event) => {
      event.stopPropagation();
      const kbId = btn.dataset.kbId;
      if (!kbId) return;

      const kb = kbCache.find((x) => x.id === kbId);
      const kbName = kb ? kb.name : 'Unknown KB';

      if (!confirm(`Are you sure you want to delete "${kbName}"? This cannot be undone.`)) {
        return;
      }

      const res = await fetch(`/api/knowledge-bases/${kbId}`, {
        method: 'DELETE',
      });

      if (!res.ok) {
        alert('Failed to delete knowledge base.');
        return;
      }

      // Reset editor if deleting the currently edited KB
      if (editingKbId === kbId) {
        editingKbId = null;
        await setKbEditorMode('create');
      }

      await refreshKnowledgeBases();
    });
  }
}

function highlightActiveChat() {
  for (const el of document.querySelectorAll('.chat-item')) {
    el.classList.toggle('active', el.dataset.chatId === currentChatId);
  }
}

async function refreshChats() {
  const res = await fetch(`/api/chats?include_inactive=${showInactiveChats ? 'true' : 'false'}`);
  const chats = await res.json();
  const list = document.getElementById('chatList');
  list.innerHTML = '';

  if (currentChatId && !chats.some((c) => c.id === currentChatId)) {
    clearActiveChat();
  }

  if (!chats.length) {
    list.innerHTML = '<li class="list-group-item text-muted small">No chats yet.</li>';
    return;
  }

  for (const chat of chats) {
    const li = document.createElement('li');
    li.className = `list-group-item chat-item ${chat.status === 'inactive' ? 'inactive' : ''}`;
    li.dataset.chatId = chat.id;
    const titleInitial = escapeHtml(((chat.title || 'C').trim()[0] || 'C').toUpperCase());
    li.innerHTML = `
      <div class="d-flex justify-content-between align-items-start gap-2 chat-item-wrap">
        <div class="chat-item-avatar" aria-hidden="true">${titleInitial}</div>
        <div class="flex-grow-1 chat-item-main">
          <div class="fw-semibold text-truncate">${escapeHtml(chat.title || '')}</div>
        </div>
      </div>
    `;
    li.addEventListener('click', () => loadChat(chat.id));
    list.appendChild(li);
  }

  highlightActiveChat();
}

async function loadChat(chatId) {
  const res = await fetch(`/api/chats/${chatId}`);
  if (!res.ok) return;

  const chat = await res.json();
  currentChatId = chat.id;
  // open (or reconnect) websocket for this chat
  openChatSocket(chat.id);

  currentUserName = chat.user_name || 'User';
  currentAssistantName = chat.assistant_name || 'Assistant';
  currentCitationMode = Boolean(chat.citation_mode);
  currentTopK = normalizeTopK(chat.top_k, 3);
  const sourceLabel = chat.knowledge_base_name
    ? `KB: ${chat.knowledge_base_name}`
    : (chat.document_names.join(', ') || 'All indexed docs');
  document.getElementById('activeChatTitle').textContent = `${chat.title} (${sourceLabel})`;
  highlightActiveChat();
  syncChatHeaderActions();
  syncChatWorkspace();
  renderMessages(chat.messages || []);
  syncSendButtons();
}

async function openChatSettingsModal(chatId) {
  const targetChatId = chatId || currentChatId;
  if (!targetChatId) {
    alert('Select a chat first.');
    return;
  }
  const res = await fetch(`/api/chats/${targetChatId}`);
  if (!res.ok) {
    alert('Unable to load chat settings.');
    return;
  }
  const chat = await res.json();
  settingsChatId = targetChatId;
  document.getElementById('chatSettingsTitle').value = chat.title || '';
  document.getElementById('chatSettingsUserName').value = chat.user_name || 'User';
  document.getElementById('chatSettingsAssistantName').value = chat.assistant_name || 'Assistant';
  document.getElementById('chatSettingsCitationMode').checked = Boolean(chat.citation_mode);
  document.getElementById('chatSettingsTopK').value = normalizeTopK(chat.top_k, 5);
  document.getElementById('chatSettingsStatus').value = chat.status || 'active';
  setChatSettingsModalOpen(true);
}

function closeChatSettingsModal() {
  settingsChatId = null;
  setChatSettingsModalOpen(false);
}

function closeAdditionalInfoModal() {
  setAdditionalInfoModalOpen(false);
}

let dbInspectCache = null;
let activeDbInspectorTab = 'documents';
let dbInspectorOffset = 0;
const DB_INSPECT_LIMIT = 50;

function renderGeneralSettingsDb(db) {
  const pathsEl = document.getElementById('genSettingsDbPaths');
  const statsEl = document.getElementById('genSettingsDbStats');
  if (pathsEl) {
    pathsEl.textContent = `${db.sqlite_path} · ${db.chroma_dir}`;
  }
  if (statsEl) {
    const tabs = [
      { key: 'documents', label: `${db.documents} Docs` },
      { key: 'knowledge_bases', label: `${db.knowledge_bases} KBs` },
      { key: 'chats', label: `${db.chats} Chats` },
      { key: 'chunks', label: `${db.vector_chunks} Chunks` },
    ];
    statsEl.innerHTML = tabs
      .map(
        (t) =>
          `<button type="button" class="db-stat-pill ${activeDbInspectorTab === t.key ? 'is-active' : ''}" data-db-tab="${t.key}">${escapeHtml(t.label)}</button>`,
      )
      .join('');
    for (const btn of statsEl.querySelectorAll('.db-stat-pill')) {
      btn.addEventListener('click', async () => {
        activeDbInspectorTab = btn.dataset.dbTab || 'documents';
        dbInspectorOffset = 0;
        await refreshDbInspector();
      });
    }
  }
}

function renderDbInspectorItems() {
  const wrap = document.getElementById('dbInspectorList');
  if (!wrap) return;
  if (!dbInspectCache) {
    wrap.innerHTML = '<div class="db-inspector-meta">Loading...</div>';
    return;
  }

  const items = dbInspectCache.items || [];
  const total = dbInspectCache.total ?? items.length;
  const offset = dbInspectCache.offset ?? 0;
  const limit = dbInspectCache.limit ?? DB_INSPECT_LIMIT;

  if (!items.length) {
    wrap.innerHTML = '<div class="db-inspector-item"><div class="db-inspector-meta">No entries found.</div></div>';
    return;
  }

  let rowsHtml = '';
  if (activeDbInspectorTab === 'documents') {
    rowsHtml = items
      .map(
        (d) => `
        <div class="db-inspector-item">
          <div class="db-inspector-title">${escapeHtml(d.name || '')}</div>
          <div class="db-inspector-meta">status=${escapeHtml(d.status || '')} · chunks=${escapeHtml(String(d.chunk_count ?? 0))}</div>
        </div>`,
      )
      .join('');
  } else if (activeDbInspectorTab === 'knowledge_bases') {
    rowsHtml = items
      .map((kb) => {
        const embedShort = (kb.embedding_model || '').split('/').pop();
        const models = [kb.llm_model, embedShort].filter(Boolean).join(' · ');
        return `
        <div class="db-inspector-item">
          <div class="db-inspector-title">${escapeHtml(kb.name || '')}</div>
          <div class="db-inspector-meta">${escapeHtml(String(kb.document_count ?? 0))} docs: ${escapeHtml((kb.document_names || []).join(', ') || 'none')}${models ? ` · ${escapeHtml(models)}` : ''}</div>
        </div>`;
      })
      .join('');
  } else if (activeDbInspectorTab === 'chats') {
    rowsHtml = items
      .map(
        (c) => `
        <div class="db-inspector-item">
          <div class="db-inspector-title">${escapeHtml(c.title || '')}</div>
          <div class="db-inspector-meta">status=${escapeHtml(c.status || '')}${c.knowledge_base_name ? ` · KB: ${escapeHtml(c.knowledge_base_name)}` : ''}</div>
        </div>`,
      )
      .join('');
  } else {
    rowsHtml = items
      .map(
        (ch) => `
        <div class="db-inspector-item">
          <div class="db-inspector-title">${escapeHtml(ch.doc_name || '')} (p.${escapeHtml(String(ch.page ?? 0))}, #${escapeHtml(String(ch.chunk_index ?? 0))})</div>
          <div class="db-inspector-preview">${escapeHtml(ch.preview || '')}</div>
        </div>`,
      )
      .join('');
  }

  const start = offset + 1;
  const end = offset + items.length;
  const pagerHtml =
    total > limit
      ? `<div class="d-flex align-items-center justify-content-between mt-1">
          <span class="db-inspector-meta">Showing ${start}–${end} of ${total}</span>
          <div class="d-flex gap-1">
            <button id="dbPrevBtn" type="button" class="ghost-btn ghost-btn-sm" ${offset <= 0 ? 'disabled' : ''}>Prev</button>
            <button id="dbNextBtn" type="button" class="ghost-btn ghost-btn-sm" ${end >= total ? 'disabled' : ''}>Next</button>
          </div>
        </div>`
      : '';

  wrap.innerHTML = rowsHtml + pagerHtml;
  const prevBtn = document.getElementById('dbPrevBtn');
  const nextBtn = document.getElementById('dbNextBtn');
  if (prevBtn) {
    prevBtn.addEventListener('click', async () => {
      dbInspectorOffset = Math.max(0, dbInspectorOffset - DB_INSPECT_LIMIT);
      await refreshDbInspector();
    });
  }
  if (nextBtn) {
    nextBtn.addEventListener('click', async () => {
      dbInspectorOffset += DB_INSPECT_LIMIT;
      await refreshDbInspector();
    });
  }
}

let modelsCatalogCache = null;

async function refreshModelsCatalog() {
  const localList = document.getElementById('localModelsList');
  const dlList = document.getElementById('downloadModelsList');
  if (localList) localList.innerHTML = waveLoaderHtml('Loading local models...');
  if (dlList) dlList.innerHTML = waveLoaderHtml('Fetching Ollama library...');

  const res = await fetch('/api/settings/models');
  if (!res.ok) return;
  modelsCatalogCache = await res.json();

  const activeSelect = document.getElementById('genSettingsModel');
  activeSelect.innerHTML = '';
  for (const m of modelsCatalogCache.local_models || []) {
    const opt = document.createElement('option');
    opt.value = m.name;
    opt.textContent = `${m.name} (${m.size_gb})`;
    activeSelect.appendChild(opt);
  }
  if (modelsCatalogCache.active_model) {
    activeSelect.value = modelsCatalogCache.active_model;
  }

  if (localList) {
    if (!(modelsCatalogCache.local_models || []).length) {
      localList.innerHTML = '<div class="db-inspector-item"><div class="db-inspector-meta">No local Ollama models found.</div></div>';
    } else {
      localList.innerHTML = modelsCatalogCache.local_models
        .map((m) => {
          const metaParts = [
            `size=${m.size_gb}`,
            `params=${m.parameter_size}`,
            `quant=${m.quantization}`,
            m.family ? `family=${m.family}` : '',
            m.format ? `format=${m.format}` : '',
            m.digest ? `id=${m.digest}` : '',
            m.modified_at ? `modified=${m.modified_at}` : '',
          ].filter(Boolean);
          return `
            <div class="db-inspector-item">
              <div class="db-inspector-title">${escapeHtml(m.name)}${m.name === modelsCatalogCache.active_model ? ' (Active)' : ''}</div>
              <div class="db-inspector-meta">${escapeHtml(metaParts.join(' · '))}</div>
            </div>`;
        })
        .join('');
    }
  }

  if (dlList) {
    const entries = modelsCatalogCache.available_models || [];
    if (!entries.length) {
      dlList.innerHTML = '<div class="db-inspector-item"><div class="db-inspector-meta">No models in catalog.</div></div>';
    } else {
      dlList.innerHTML = entries
        .map(
          (entry) => `
          <div class="db-inspector-item model-row">
            <div class="model-row-info">
              <div class="db-inspector-title">${escapeHtml(entry.name)} · ${escapeHtml(entry.parameters)} · ${escapeHtml(entry.size_gb)}</div>
              <div class="db-inspector-preview">${escapeHtml(entry.description)}</div>
            </div>
            ${
              entry.installed
                ? '<span class="meta-chip">Installed</span>'
                : `<button type="button" class="tonal-btn tonal-btn-sm pull-item-btn" data-pull-model="${escapeHtml(entry.name)}">Download</button>`
            }
          </div>`,
        )
        .join('');
      for (const btn of dlList.querySelectorAll('.pull-item-btn')) {
        btn.addEventListener('click', () => pullOllamaModel(btn.dataset.pullModel || '', btn));
      }
    }
  }
}

let embeddingsCatalogCache = null;

async function refreshEmbeddingsCatalog() {
  const localList = document.getElementById('localEmbeddingsList');
  const dlList = document.getElementById('downloadEmbeddingsList');
  if (localList) localList.innerHTML = waveLoaderHtml('Scanning local HuggingFace cache...');
  if (dlList) dlList.innerHTML = waveLoaderHtml('Fetching HuggingFace models...');

  const res = await fetch('/api/settings/embeddings');
  if (!res.ok) return;
  embeddingsCatalogCache = await res.json();

  const select = document.getElementById('genSettingsEmbeddingModel');
  select.innerHTML = '';
  for (const m of embeddingsCatalogCache.local_models || []) {
    const opt = document.createElement('option');
    opt.value = m.name;
    opt.textContent = `${m.name} (${m.size_on_disk})`;
    select.appendChild(opt);
  }
  if (embeddingsCatalogCache.active_model) {
    select.value = embeddingsCatalogCache.active_model;
  }

  if (localList) {
    const locals = embeddingsCatalogCache.local_models || [];
    localList.innerHTML = locals.length
      ? locals
          .map(
            (m) => `
            <div class="db-inspector-item">
              <div class="db-inspector-title">${escapeHtml(m.name)}${m.name === embeddingsCatalogCache.active_model ? ' (Active)' : ''}</div>
              <div class="db-inspector-meta">size=${escapeHtml(m.size_on_disk)}</div>
            </div>`,
          )
          .join('')
      : '<div class="db-inspector-item"><div class="db-inspector-meta">No cached embedding models found.</div></div>';
  }

  if (dlList) {
    const entries = embeddingsCatalogCache.available_models || [];
    dlList.innerHTML = entries.length
      ? entries
          .map((entry) => {
            const tagsText = (entry.tags || []).join(', ');
            return `
            <div class="db-inspector-item model-row">
              <div class="model-row-info">
                <div class="db-inspector-title">${escapeHtml(entry.name)}</div>
                <div class="db-inspector-meta">downloads=${escapeHtml(entry.downloads.toLocaleString())} · likes=${escapeHtml(String(entry.likes))}${tagsText ? ` · ${escapeHtml(tagsText)}` : ''}</div>
              </div>
              ${
                entry.installed
                  ? '<span class="meta-chip">Installed</span>'
                  : `<button type="button" class="tonal-btn tonal-btn-sm pull-emb-btn" data-pull-emb="${escapeHtml(entry.name)}">Download</button>`
              }
            </div>`;
          })
          .join('')
      : '<div class="db-inspector-item"><div class="db-inspector-meta">Could not load HuggingFace models.</div></div>';

    for (const btn of dlList.querySelectorAll('.pull-emb-btn')) {
      btn.addEventListener('click', () => pullEmbeddingModel(btn.dataset.pullEmb || '', btn));
    }
  }
}

async function pullEmbeddingModel(modelName, triggerBtn = null) {
  const statusWrap = document.getElementById('embeddingDownloadStatus');
  if (triggerBtn) triggerBtn.disabled = true;
  if (statusWrap) {
    statusWrap.classList.remove('d-none');
    statusWrap.innerHTML = waveLoaderHtml(`Downloading ${modelName}...`);
  }
  try {
    const res = await fetch('/api/settings/embeddings/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelName }),
    });
    if (!res.ok) {
      let detail = 'Failed to download embedding model.';
      try {
        const err = await res.json();
        if (err.detail) detail = err.detail;
      } catch (_) { }
      if (statusWrap) statusWrap.innerHTML = `<div class="db-inspector-meta status-line error">${escapeHtml(detail)}</div>`;
      return;
    }
    if (statusWrap) statusWrap.innerHTML = `<div class="db-inspector-meta status-line success">Downloaded ${escapeHtml(modelName)}.</div>`;
    await refreshEmbeddingsCatalog();
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function setGeneralSettingsTab(tab) {
  const isGeneral = tab === 'general';
  const isModels = tab === 'models';
  const isEmbeddings = tab === 'embeddings';
  const isDb = tab === 'db';
  document.getElementById('genGeneralSection').classList.toggle('d-none', !isGeneral);
  document.getElementById('genModelsSection').classList.toggle('d-none', !isModels);
  document.getElementById('genEmbeddingsSection').classList.toggle('d-none', !isEmbeddings);
  document.getElementById('genDbSection').classList.toggle('d-none', !isDb);
  document.getElementById('genTabGeneralBtn').classList.toggle('is-active', isGeneral);
  document.getElementById('genTabModelsBtn').classList.toggle('is-active', isModels);
  document.getElementById('genTabEmbeddingsBtn').classList.toggle('is-active', isEmbeddings);
  document.getElementById('genTabDbBtn').classList.toggle('is-active', isDb);
  if (isModels) {
    await refreshModelsCatalog();
  }
  if (isEmbeddings) {
    await refreshEmbeddingsCatalog();
  }
  if (isDb) {
    dbInspectorOffset = 0;
    await refreshDbInspector();
  }
}

async function refreshDbInspector() {
  const wrap = document.getElementById('dbInspectorList');
  if (wrap) wrap.innerHTML = waveLoaderHtml('Loading database...');
  const params = new URLSearchParams({
    tab: activeDbInspectorTab,
    limit: String(DB_INSPECT_LIMIT),
    offset: String(dbInspectorOffset),
  });
  const res = await fetch(`/api/settings/db-inspect?${params.toString()}`);
  if (!res.ok) return;
  dbInspectCache = await res.json();
  renderGeneralSettingsDb(dbInspectCache.database);
  renderDbInspectorItems();
}

async function openGeneralSettingsModal() {
  const res = await fetch('/api/settings');
  if (!res.ok) {
    alert('Unable to load general settings.');
    return;
  }
  const data = await res.json();

  document.getElementById('genSettingsOllamaUrl').value = data.ollama_base_url || '';
  document.getElementById('genSettingsTopK').value = data.retrieval_top_k ?? 3;
  document.getElementById('genSettingsMaxContext').value = data.max_context_chars ?? 3500;
  document.getElementById('genSettingsChunkSize').value = data.chunk_size ?? 900;
  document.getElementById('genSettingsChunkOverlap').value = data.chunk_overlap ?? 150;
  document.getElementById('genSettingsEmbeddingNote').textContent = `Embedder: ${data.embedding_model || ''}`;
  const embInput = document.getElementById('genSettingsEmbeddingModel');
  if (embInput) embInput.value = data.embedding_model || '';
  dbInspectorOffset = 0;
  dbInspectCache = null;
  renderGeneralSettingsDb(data.database);
  setView('settings');
  await setGeneralSettingsTab('general');
}

async function applyEmbeddingModel() {
  const select = document.getElementById('genSettingsEmbeddingModel');
  const btn = document.getElementById('applyEmbeddingModelBtn');
  const model = (select.value || '').trim();
  if (!model) {
    alert('Select an embedding model.');
    return;
  }
  const currentActive = embeddingsCatalogCache ? embeddingsCatalogCache.active_model : '';
  if (currentActive && model !== currentActive && kbCache.length > 0) {
    const affected = kbCache
      .filter((kb) => kb.embedding_model && kb.embedding_model !== model)
      .map((kb) => `"${kb.name}" (${kb.embedding_model.split('/').pop()})`);
    const detail = affected.length
      ? `\n\nExisting KBs built with another embedding model:\n- ${affected.slice(0, 5).join('\n- ')}`
      : '';
    if (
      !window.confirm(
        `Changing the embedding model from "${currentActive}" to "${model}" will make vector search incompatible with previously indexed documents until you re-ingest them.${detail}\n\nProceed?`,
      )
    ) {
      select.value = currentActive;
      return;
    }
  }
  btn.disabled = true;
  try {
    const res = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embedding_model: model }),
    });
    if (!res.ok) {
      let detail = 'Failed to update embedding model.';
      try {
        const err = await res.json();
        if (err.detail) detail = err.detail;
      } catch (_) { }
      alert(detail);
      return;
    }
    const updated = await res.json();
    document.getElementById('genSettingsEmbeddingNote').textContent = `Embedder: ${updated.embedding_model || ''}`;
    await refreshEmbeddingsCatalog();
  } finally {
    btn.disabled = false;
  }
}

async function applyActiveModel() {
  const model = document.getElementById('genSettingsModel').value;
  if (!model) return;
  const res = await fetch('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ollama_model: model }),
  });
  if (!res.ok) {
    alert('Failed to switch active model.');
    return;
  }
  await refreshModelsCatalog();
}

async function pullOllamaModel(modelName, triggerBtn = null) {
  const wrap = document.getElementById('pullModelProgressWrap');
  const statusEl = document.getElementById('pullModelStatus');
  const barEl = document.getElementById('pullModelBar');

  const trimmed = (modelName || '').trim();
  if (!trimmed) return;

  if (triggerBtn) triggerBtn.disabled = true;
  wrap.classList.remove('d-none');
  statusEl.textContent = `Downloading ${trimmed}...`;
  barEl.style.width = '0%';

  try {
    const res = await fetch('/api/settings/models/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: trimmed }),
    });
    if (!res.ok || !res.body) {
      statusEl.textContent = `Failed to download model (HTTP ${res.status}).`;
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim()) continue;
        let evt;
        try {
          evt = JSON.parse(line);
        } catch {
          continue;
        }
        if (evt.error) {
          statusEl.textContent = `Error: ${evt.error}`;
          return;
        }
        if (evt.total && evt.completed >= 0) {
          const pct = Math.min(100, Math.round((evt.completed / evt.total) * 100));
          barEl.style.width = `${pct}%`;
          statusEl.textContent = `${evt.status || 'downloading'} (${pct}%)`;
        } else if (evt.status) {
          statusEl.textContent = evt.status;
          if (evt.status === 'success') {
            barEl.style.width = '100%';
          }
        }
      }
    }

    await refreshModelsCatalog();
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function saveGeneralSettings() {
  const payload = {
    ollama_base_url: document.getElementById('genSettingsOllamaUrl').value.trim(),
    retrieval_top_k: Number(document.getElementById('genSettingsTopK').value),
    max_context_chars: Number(document.getElementById('genSettingsMaxContext').value),
    chunk_size: Number(document.getElementById('genSettingsChunkSize').value),
    chunk_overlap: Number(document.getElementById('genSettingsChunkOverlap').value),
  };

  const res = await fetch('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    let detail = 'Failed to save general settings.';
    try {
      const err = await res.json();
      if (err.detail) detail = err.detail;
    } catch (_) { }
    alert(detail);
    return;
  }

  alert('Settings saved.');
}

async function clearAllDatabase() {
  if (!window.confirm('Clear all documents, knowledge bases, chats, and vector chunks? This cannot be undone.')) {
    return;
  }
  const res = await fetch('/api/settings/clear-db', { method: 'POST' });
  if (!res.ok) {
    alert('Failed to clear database.');
    return;
  }
  const data = await res.json();
  dbInspectorOffset = 0;
  dbInspectCache = {
    database: data.database,
    tab: activeDbInspectorTab,
    total: 0,
    limit: DB_INSPECT_LIMIT,
    offset: 0,
    items: [],
  };
  renderGeneralSettingsDb(data.database);
  renderDbInspectorItems();
  clearActiveChat();
  editingKbId = null;
  await setKbEditorMode('create');
  await refreshDocs([]);
  await refreshKnowledgeBases();
  await refreshChats();
}

async function saveChatSettings() {
  if (!settingsChatId) return;
  const title = document.getElementById('chatSettingsTitle').value.trim();
  const userName = document.getElementById('chatSettingsUserName').value.trim() || 'User';
  const assistantName = document.getElementById('chatSettingsAssistantName').value.trim() || 'Assistant';
  const citationMode = document.getElementById('chatSettingsCitationMode').checked;
  const topK = normalizeTopK(document.getElementById('chatSettingsTopK').value, 5);
  const status = document.getElementById('chatSettingsStatus').value === 'inactive' ? 'inactive' : 'active';

  let res = await fetch(`/api/chats/${settingsChatId}/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title,
      user_name: userName,
      assistant_name: assistantName,
      citation_mode: citationMode,
      top_k: topK,
    }),
  });

  if (!res.ok) {
    alert('Failed to save chat settings.');
    return;
  }

  const updated = await res.json();
  if (status !== (updated.status || 'active')) {
    res = await fetch(`/api/chats/${settingsChatId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) {
      alert('Failed to update chat status.');
      return;
    }
  }

  if (currentChatId === updated.id) {
    currentUserName = updated.user_name || 'User';
    currentAssistantName = updated.assistant_name || 'Assistant';
    currentCitationMode = Boolean(updated.citation_mode);
    currentTopK = normalizeTopK(updated.top_k, 3);
  }

  closeChatSettingsModal();
  await refreshChats();
  if (currentChatId && (status === 'active' || showInactiveChats)) {
    await loadChat(currentChatId);
  } else if (currentChatId && status === 'inactive' && !showInactiveChats) {
    clearActiveChat();
  }
}

async function deleteChatFromSettingsModal() {
  if (!settingsChatId) return;
  const chatId = settingsChatId;
  closeChatSettingsModal();
  await deleteChat(chatId);
}

async function startQuickChatFromLanding() {
  const input = document.getElementById('quickQuestionInput');
  const question = input.value.trim();
  if (!question) {
    syncSendButtons();
    return;
  }
  const kbSelect = document.getElementById('quickKbSelect');
  const kbId = kbSelect ? (kbSelect.value || null) : null;
  const title = kbId ? 'New KB Chat' : 'New chat';

  const createRes = await fetch('/api/chats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title,
      knowledge_base_id: kbId,
      document_ids: [],
      user_name: currentUserName || 'User',
      assistant_name: currentAssistantName || 'Assistant',
    }),
  });
  if (!createRes.ok) {
    alert('Could not start chat.');
    return;
  }

  const chat = await createRes.json();
  input.value = '';
  syncSendButtons();
  await refreshChats();
  await loadChat(chat.id);
  document.getElementById('question').value = question;
  syncSendButtons();
  await askQuestion();
}

async function askQuestion() {
  if (!currentChatId) {
    alert('Create or select a chat first.');
    return;
  }
  if (isAwaitingResponse) return;

  const targetChatId = currentChatId;
  const questionInput = document.getElementById('question');
  const question = questionInput.value.trim();
  if (!question) return;

  const citation_mode = currentCitationMode;
  const top_k = currentTopK;
  questionInput.value = '';
  questionInput.style.height = 'auto';
  isAwaitingResponse = true;
  syncSendButtons();

  const box = document.getElementById('chatMessages');
  box.insertAdjacentHTML(
    'beforeend',
    `<div class="message-row user"><div class="message user"><div class="msg-role">${escapeHtml(currentUserName)}</div><div class="msg-content">${formatMessageContent(question)}</div></div></div>`,
  );
  addTypingPlaceholder();
  box.scrollTop = box.scrollHeight;

  // Try to use WebSocket for streaming response
  // If socket is ready, send immediately
  if (chatWsReady && chatWs && chatWs.readyState === WebSocket.OPEN) {
    console.log('Sending question over WebSocket');
    chatWs.send(JSON.stringify({ question, citation_mode, top_k }));
    // UI will be updated when message arrives via socket listener
    syncSendButtons();
    return;
  } else {
    console.log('WebSocket not ready, will fallback or wait', { chatWsReady, readyState: chatWs ? chatWs.readyState : null });
  }

  // If socket exists but not ready yet, wait up to 2 seconds for it to open
  if (chatWs && chatWs.readyState === WebSocket.CONNECTING) {
    let retries = 0;
    const waitForSocket = setInterval(() => {
      retries++;
      if (chatWsReady && chatWs.readyState === WebSocket.OPEN) {
        clearInterval(waitForSocket);
        chatWs.send(JSON.stringify({ question, citation_mode, top_k }));
        syncSendButtons();
        return;
      }
      if (retries > 20) {
        clearInterval(waitForSocket);
        // Timeout waiting for socket, fall back to HTTP
        sendViaHttp();
      }
    }, 100);
    return;
  }

  // Fall back to HTTP POST
  async function sendViaHttp() {
    try {
      const res = await fetch(`/api/chats/${targetChatId}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, citation_mode, top_k }),
      });

      if (!res.ok) {
        const typingRow = document.getElementById('typingRow');
        if (typingRow) typingRow.remove();
        let detail = 'Failed to query chat.';
        try {
          const err = await res.json();
          if (err.detail) detail = err.detail;
        } catch (_) { }
        alert(detail);
        return;
      }

      const data = await res.json();
      await renderChatWithTyping(data.messages || []);
      renderCitations(data.citations || []);
      await refreshChats();
    } finally {
      isAwaitingResponse = false;
      syncSendButtons();
    }
  }

  sendViaHttp();
}

async function uploadPdfs() {
  const filesInput = document.getElementById('pdfFiles');
  const out = document.getElementById('uploadOutput');
  if (!filesInput.files.length) {
    out.innerHTML = `<div class="status-line error small">Select at least one PDF before uploading.</div>`;
    return;
  }

  const form = new FormData();
  for (const file of filesInput.files) form.append('files', file);

  out.innerHTML = waveLoaderHtml('Uploading and indexing PDFs...');
  const res = await fetch('/api/ingest', { method: 'POST', body: form });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }

  if (res.ok) {
    const items = (data && data.items) || [];
    const queued = items.length;
    const names = items.map((x) => x.name).filter(Boolean);
    const namesPreview = names.slice(0, 3).join(', ');
    const more = names.length > 3 ? ` +${names.length - 3} more` : '';
    out.innerHTML = `
      <div class="status-line success small">
        ${queued} PDF${queued === 1 ? '' : 's'} queued for indexing.
        ${namesPreview ? `<br/><span class="text-muted">${escapeHtml(namesPreview)}${escapeHtml(more)}</span>` : ''}
      </div>
    `;
  } else {
    const detail = (data && data.detail) ? String(data.detail) : `Upload failed (HTTP ${res.status}).`;
    out.innerHTML = `
      <div class="status-line error small">${escapeHtml(detail)}</div>
      <details>
        <summary>View technical log</summary>
        <pre class="log-block">${escapeHtml(JSON.stringify(data || { status: res.status, statusText: res.statusText }, null, 2))}</pre>
      </details>
    `;
  }

  setTimeout(async () => {
    await refreshDocs();
    await refreshKnowledgeBases();
  }, 1200);
}

async function saveKbEditor() {
  const name = document.getElementById('kbName').value.trim();
  const document_ids = selectedDocumentIds();
  if (!name) {
    alert('Enter knowledge base name.');
    return;
  }

  let res;
  if (kbEditorMode === 'create' || !editingKbId) {
    res = await fetch('/api/knowledge-bases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, document_ids }),
    });
  } else {
    res = await fetch(`/api/knowledge-bases/${editingKbId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, document_ids }),
    });
  }

  if (!res.ok) {
    alert('Failed to save knowledge base.');
    return;
  }

  const kb = await res.json();
  editingKbId = kb.id;
  kbEditorMode = 'edit';
  await refreshKnowledgeBases();
  await setKbEditorMode('edit', kb);
}

async function deleteChat(chatId) {
  const ok = window.confirm('Delete this chat permanently?');
  if (!ok) return;
  const res = await fetch(`/api/chats/${chatId}`, { method: 'DELETE' });
  if (!res.ok) {
    alert('Failed to delete chat.');
    return;
  }
  if (currentChatId === chatId) {
    clearActiveChat();
  }
  await refreshChats();
}

document.getElementById('menuChatsBtn').addEventListener('click', () => setView('chats'));
document.getElementById('menuKbBtn').addEventListener('click', () => setView('kb'));

document.getElementById('newChatBtn').addEventListener('click', openCenteredNewChatInput);
document.getElementById('closeChatSettingsModalBtn').addEventListener('click', closeChatSettingsModal);
document.getElementById('cancelChatSettingsBtn').addEventListener('click', closeChatSettingsModal);
document.getElementById('saveChatSettingsBtn').addEventListener('click', saveChatSettings);
document.getElementById('deleteChatFromSettingsBtn').addEventListener('click', deleteChatFromSettingsModal);
document.getElementById('openChatSettingsBtn').addEventListener('click', () => openChatSettingsModal(currentChatId));
document.getElementById('openAdditionalInfoBtn').addEventListener('click', toggleSourcesPanel);
document.getElementById('toggleSidebarBtn').addEventListener('click', () => {
  const shell = document.getElementById('appShell');
  if (shell) shell.classList.toggle('sidebar-collapsed');
});
const expandSidebarBtn = document.getElementById('expandSidebarBtn');
if (expandSidebarBtn) {
  expandSidebarBtn.addEventListener('click', () => {
    const shell = document.getElementById('appShell');
    if (shell) shell.classList.remove('sidebar-collapsed');
  });
}
document.getElementById('quickSendBtn').addEventListener('click', startQuickChatFromLanding);
document.getElementById('quickKbSelect').addEventListener('change', (event) => {
  if (event.target.value === '__add_kb__') {
    event.target.value = '';
    syncQuickKbHint();
    setView('kb');
    const kbName = document.getElementById('kbName');
    if (kbName) kbName.focus();
    return;
  }
  syncQuickKbHint();
});
document.getElementById('closeAdditionalInfoModalBtn').addEventListener('click', closeAdditionalInfoModal);
document.getElementById('reloadChatBtn').addEventListener('click', () => currentChatId && loadChat(currentChatId));
document.getElementById('askBtn').addEventListener('click', askQuestion);

document.getElementById('uploadBtn').addEventListener('click', uploadPdfs);
document.getElementById('refreshDocsBtn').addEventListener('click', refreshDocs);
document.getElementById('saveKbBtn').addEventListener('click', saveKbEditor);
document.getElementById('kbCreateModeBtn').addEventListener('click', () => setKbEditorMode('create'));
document.getElementById('resetKbEditorBtn').addEventListener('click', () => {
  if (kbEditorMode === 'edit' && editingKbId) {
    const kb = kbCache.find((x) => x.id === editingKbId);
    if (kb) {
      setKbEditorMode('edit', kb);
      return;
    }
  }
  setKbEditorMode('create');
});
document.getElementById('refreshKbBtn').addEventListener('click', refreshKnowledgeBases);
document.getElementById('showInactiveChats').addEventListener('change', (event) => {
  showInactiveChats = Boolean(event.target.checked);
  refreshChats();
});
document.getElementById('question').addEventListener('input', (event) => {
  const el = event.target;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  syncSendButtons();
});
document.getElementById('question').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (!document.getElementById('askBtn').disabled) {
      askQuestion();
    }
  }
});
document.getElementById('quickQuestionInput').addEventListener('input', syncSendButtons);
document.getElementById('quickQuestionInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (!document.getElementById('quickSendBtn').disabled) {
      startQuickChatFromLanding();
    }
  }
});
document.getElementById('chatSettingsModal').addEventListener('click', (event) => {
  if (event.target.id === 'chatSettingsModal') {
    closeChatSettingsModal();
  }
});
document.getElementById('additionalInfoModal').addEventListener('click', (event) => {
  if (event.target.id === 'additionalInfoModal') {
    closeAdditionalInfoModal();
  }
});
document.getElementById('openGeneralSettingsBtn').addEventListener('click', openGeneralSettingsModal);
document.getElementById('closeSettingsViewBtn').addEventListener('click', () => setView('chats'));
document.getElementById('genTabGeneralBtn').addEventListener('click', () => setGeneralSettingsTab('general'));
document.getElementById('genTabModelsBtn').addEventListener('click', () => setGeneralSettingsTab('models'));
document.getElementById('genTabEmbeddingsBtn').addEventListener('click', () => setGeneralSettingsTab('embeddings'));
document.getElementById('genTabDbBtn').addEventListener('click', () => setGeneralSettingsTab('db'));
document.getElementById('saveGeneralSettingsBtn').addEventListener('click', saveGeneralSettings);
document.getElementById('refreshLocalModelsBtn').addEventListener('click', refreshModelsCatalog);
document.getElementById('fetchAvailableModelsBtn').addEventListener('click', refreshModelsCatalog);
document.getElementById('applyActiveModelBtn').addEventListener('click', applyActiveModel);
document.getElementById('refreshLocalEmbeddingsBtn').addEventListener('click', refreshEmbeddingsCatalog);
document.getElementById('fetchAvailableEmbeddingsBtn').addEventListener('click', refreshEmbeddingsCatalog);
document.getElementById('applyEmbeddingModelBtn').addEventListener('click', applyEmbeddingModel);
document.getElementById('clearDbBtn').addEventListener('click', clearAllDatabase);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeChatSettingsModal();
    closeAdditionalInfoModal();
  }
});

(async function init() {
  setChatSettingsModalOpen(false);
  setAdditionalInfoModalOpen(false);
  setView(currentView);
  syncChatHeaderActions();
  syncChatWorkspace();
  syncSendButtons();
  syncQuickKbHint();
  await refreshDocs([]);
  await refreshKnowledgeBases();
  await setKbEditorMode('create');
  await refreshChats();
})();
