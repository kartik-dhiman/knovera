import { escapeHtml, waveLoaderHtml } from './markdown.js?v=28';

function formatApiError(err, fallback) {
  if (!err || !err.detail) return fallback;
  if (Array.isArray(err.detail)) {
    return err.detail
      .map((e) => `${(e.loc || []).slice(-1)[0] || 'field'}: ${e.msg || 'Invalid value'}`)
      .join('\n');
  }
  return String(err.detail);
}

let dbInspectCache = null;
let activeDbInspectorTab = 'documents';
let dbInspectorOffset = 0;
const DB_INSPECT_LIMIT = 50;

let modelsCatalogCache = null;
let embeddingsCatalogCache = null;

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

export async function refreshModelsCatalog() {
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

export async function refreshEmbeddingsCatalog() {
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
        detail = formatApiError(await res.json(), detail);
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

export async function setGeneralSettingsTab(tab) {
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
  if (isModels) await refreshModelsCatalog();
  if (isEmbeddings) await refreshEmbeddingsCatalog();
  if (isDb) {
    dbInspectorOffset = 0;
    await refreshDbInspector();
  }
}

export async function refreshDbInspector() {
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

export async function openGeneralSettings({ setView }) {
  setView('settings');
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
  dbInspectorOffset = 0;
  dbInspectCache = null;
  renderGeneralSettingsDb(data.database);
  await setGeneralSettingsTab('general');
}

async function applyEmbeddingModel({ getKbCache }) {
  const select = document.getElementById('genSettingsEmbeddingModel');
  const btn = document.getElementById('applyEmbeddingModelBtn');
  const model = (select.value || '').trim();
  if (!model) {
    alert('Select an embedding model.');
    return;
  }
  const currentActive = embeddingsCatalogCache ? embeddingsCatalogCache.active_model : '';
  const kbs = getKbCache();
  if (currentActive && model !== currentActive && kbs.length > 0) {
    const affected = kbs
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
        detail = formatApiError(await res.json(), detail);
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
      detail = formatApiError(await res.json(), detail);
    } catch (_) { }
    alert(detail);
    return;
  }

  alert('Settings saved.');
}

async function clearAllDatabase({ onCleared }) {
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
  await onCleared();
}

export function initSettingsHandlers({ setView, getKbCache, onCleared }) {
  document.getElementById('openGeneralSettingsBtn').addEventListener('click', () => openGeneralSettings({ setView }));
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
  document.getElementById('applyEmbeddingModelBtn').addEventListener('click', () => applyEmbeddingModel({ getKbCache }));
  document.getElementById('clearDbBtn').addEventListener('click', () => clearAllDatabase({ onCleared }));
}
