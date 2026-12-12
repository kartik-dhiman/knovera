export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function waveLoaderHtml(label = '') {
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

export function buildCitationDetailsHtml(citations) {
  if (!Array.isArray(citations) || !citations.length) return '';
  const top = citations.slice(0, 3).filter((c) => c && c.excerpt);
  if (!top.length) return '';
  const bodyHtml = top
    .map(
      (c) => `
      <div class="kb-source-tag">[Source: ${escapeHtml(c.doc_name)} | page ${escapeHtml(String(c.page))}]</div>
      <div class="kb-exact-line">"${escapeHtml(c.excerpt)}"</div>`,
    )
    .join('');
  return `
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
}

function formatInlineMarkdown(escapedText, inlineCodes) {
  let out = escapedText
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(
      /(^|\n)(\[(?:Source|source|स्रोत):[^\]\n]+\])/g,
      '$1<span class="msg-source">$2</span>',
    );
  for (let i = 0; i < inlineCodes.length; i += 1) {
    out = out.replace(`__INLINECODE_${i}__`, inlineCodes[i]);
  }
  return out;
}

export function formatStreamingContent(raw) {
  let preview = String(raw ?? '').replace(/\[{1,2}\/?KB(?:_[A-Z]*)?$/i, '');

  const fenceCount = (preview.match(/```/g) || []).length;
  if (fenceCount % 2 === 1) {
    preview += preview.endsWith('\n') ? '```' : '\n```';
  }

  const openMatches = [...preview.matchAll(/\[{1,2}KB_(?:EXACT|EXCEPT|EXCERPT)\]{1,2}/gi)];
  const closeMatches = [...preview.matchAll(/\[{1,2}\/KB_(?:EXACT|EXCEPT|EXCERPT)\]{1,2}/gi)];
  const lastOpen = openMatches.length ? openMatches[openMatches.length - 1].index : -1;
  const lastClose = closeMatches.length ? closeMatches[closeMatches.length - 1].index : -1;
  if (lastOpen > lastClose) {
    preview += '\n[[/KB_EXACT]]';
  }
  return formatMessageContent(preview);
}

export function formatMessageContent(raw) {
  if (!raw) return '<p></p>';

  const normalized = String(raw).replace(/\r\n?/g, '\n');

  // 1. Extract legacy [[KB_EXACT]]...[[/KB_EXACT]] blocks
  const exactBlocks = [];
  let text = normalized.replace(
    /\[{1,2}KB_(?:EXACT|EXCEPT|EXCERPT)\]{1,2}([\s\S]*?)\[{1,2}\/KB_(?:EXACT|EXCEPT|EXCERPT)\]{1,2}/gi,
    (_, block) => {
      const lines = String(block || '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !/^\[Copy the exact sentence/i.test(l));

      if (!lines.length) return '';

      const bodyHtml = lines
        .map((line) => {
          if (/^\[?(?:Source|source|स्रोत):/i.test(line)) {
            return `<div class="kb-source-tag">${escapeHtml(line)}</div>`;
          }
          return `<div class="kb-exact-line">"${escapeHtml(line)}"</div>`;
        })
        .join('');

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
      const token = `__KBEXACT_${exactBlocks.length}__`;
      exactBlocks.push(html);
      return `\n\n${token}\n\n`;
    },
  );

  // Strip stray unclosed tags or prompt-echo artifacts
  text = text
    .replace(/\[{1,2}\/?KB_(?:EXACT|EXCEPT|EXCERPT)\]{1,2}/gi, '')
    .replace(/\[Copy the exact sentence\(s\)[^\]]*\]/gi, '');

  // 2. Extract fenced code blocks before escaping/inline formatting
  const codeBlocks = [];
  text = text.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const cleanLang = escapeHtml((lang || '').trim());
    const langAttr = cleanLang ? ` data-lang="${cleanLang}"` : '';
    const html = `<pre class="msg-code-block"${langAttr}><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`;
    const token = `__CODEBLOCK_${codeBlocks.length}__`;
    codeBlocks.push(html);
    return `\n\n${token}\n\n`;
  });

  // 3. Extract inline code before bold/italic formatting
  const inlineCodes = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const token = `__INLINECODE_${inlineCodes.length}__`;
    inlineCodes.push(`<code>${escapeHtml(code)}</code>`);
    return token;
  });

  // 4. Parse line-by-line into clean HTML blocks (never nesting <p> inside <ul>/<ol>)
  const lines = text.split('\n');
  const htmlParts = [];
  let paraLines = [];
  let listType = null; // 'ul' | 'ol' | null
  let listItems = [];
  let quoteLines = [];

  const flushParagraph = () => {
    if (!paraLines.length) return;
    const joined = paraLines.map((l) => formatInlineMarkdown(escapeHtml(l), inlineCodes)).join('<br>');
    htmlParts.push(`<p>${joined}</p>`);
    paraLines = [];
  };

  const flushList = () => {
    if (!listType || !listItems.length) return;
    const tag = listType;
    const itemsHtml = listItems
      .map((item) => `<li>${formatInlineMarkdown(escapeHtml(item), inlineCodes)}</li>`)
      .join('');
    htmlParts.push(`<${tag} class="msg-list">${itemsHtml}</${tag}>`);
    listType = null;
    listItems = [];
  };

  const flushQuote = () => {
    if (!quoteLines.length) return;
    const joined = quoteLines.map((l) => formatInlineMarkdown(escapeHtml(l), inlineCodes)).join('<br>');
    htmlParts.push(`<blockquote class="msg-quote">${joined}</blockquote>`);
    quoteLines = [];
  };

  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      flushAll();
      continue;
    }

    const exactMatch = trimmed.match(/^__KBEXACT_(\d+)__$/);
    if (exactMatch) {
      flushAll();
      htmlParts.push(exactBlocks[Number(exactMatch[1])] || '');
      continue;
    }

    const codeMatch = trimmed.match(/^__CODEBLOCK_(\d+)__$/);
    if (codeMatch) {
      flushAll();
      htmlParts.push(codeBlocks[Number(codeMatch[1])] || '');
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushAll();
      const level = headingMatch[1].length + 2;
      htmlParts.push(
        `<h${level} class="msg-heading">${formatInlineMarkdown(escapeHtml(headingMatch[2]), inlineCodes)}</h${level}>`,
      );
      continue;
    }

    if (/^(?:-{3,}|\*{3,})$/.test(trimmed)) {
      flushAll();
      htmlParts.push('<hr class="msg-hr" />');
      continue;
    }

    const quoteMatch = trimmed.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      flushParagraph();
      flushList();
      quoteLines.push(quoteMatch[1]);
      continue;
    }
    flushQuote();

    const ulMatch = trimmed.match(/^[-•*]\s+(.+)$/);
    if (ulMatch) {
      flushParagraph();
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(ulMatch[1]);
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      flushParagraph();
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(olMatch[1]);
      continue;
    }

    flushList();
    paraLines.push(trimmed);
  }

  flushAll();

  let html = htmlParts.join('');
  for (let i = 0; i < exactBlocks.length; i += 1) {
    html = html.replace(`__KBEXACT_${i}__`, exactBlocks[i]);
  }
  for (let i = 0; i < codeBlocks.length; i += 1) {
    html = html.replace(`__CODEBLOCK_${i}__`, codeBlocks[i]);
  }
  return html || '<p></p>';
}

export function renderAssistantMessageHtml(raw, citations = []) {
  let html;
  try {
    html = formatMessageContent(raw || '');
  } catch {
    html = `<p>${escapeHtml(raw || '')}</p>`;
  }
  const hasCitationBox = html.includes('class="kb-exact"');
  const isNotFound = /could not find an answer/i.test(String(raw || ''));
  if (!hasCitationBox && !isNotFound && Array.isArray(citations) && citations.length) {
    html += buildCitationDetailsHtml(citations);
  }
  return html;
}
