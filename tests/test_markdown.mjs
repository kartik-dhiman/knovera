import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCitationDetailsHtml,
  formatMessageContent,
  formatStreamingContent,
  renderAssistantMessageHtml,
} from '../app/web/static/js/markdown.js';

test('escapes HTML and prevents XSS', () => {
  const html = formatMessageContent('<script>alert("xss")</script>');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('protects inline code and fenced code blocks from bold/italic mangling', () => {
  const input = 'Use `a * b * c` here.\n\n```python\nx = a * b\n```\n';
  const html = formatMessageContent(input);
  assert.ok(html.includes('<code>a * b * c</code>'));
  assert.ok(!html.includes('<em>'));
  assert.ok(html.includes('<pre class="msg-code-block" data-lang="python"><code>x = a * b</code></pre>'));
});

test('closes unclosed code fence and strips partial KB tag during streaming', () => {
  const html = formatStreamingContent('```js\nconst x = 1;\n[[KB_EX');
  assert.ok(html.includes('<pre class="msg-code-block" data-lang="js"><code>const x = 1;</code></pre>'));
  assert.ok(!html.includes('KB_EX'));
});

test('renders lists cleanly without wrapping paragraphs inside ul/ol', () => {
  const input = 'Intro line\n- Item one\n- Item two\n1. First\n2. Second';
  const html = formatMessageContent(input);
  assert.ok(html.includes('<p>Intro line</p>'));
  assert.ok(html.includes('<ul class="msg-list"><li>Item one</li><li>Item two</li></ul>'));
  assert.ok(html.includes('<ol class="msg-list"><li>First</li><li>Second</li></ol>'));
  assert.ok(!html.includes('<ul class="msg-list"><p>'));
});

test('strips leaked KB_EXACT tags and prompt echo placeholders', () => {
  const input = '[KB_EXACT]\n[Copy the exact sentence(s) from the Context that support your answer]\nBuilt RAG pipelines.';
  const html = formatMessageContent(input);
  assert.ok(!html.includes('KB_EXACT'));
  assert.ok(!html.includes('Copy the exact'));
  assert.ok(html.includes('Built RAG pipelines.'));
});

test('renderAssistantMessageHtml attaches citations except on not-found answers', () => {
  const citations = [
    { doc_name: 'resume.pdf', page: 1, excerpt: 'Built Python and AWS pipelines.' },
  ];
  const okHtml = renderAssistantMessageHtml('He built **Python** pipelines.', citations);
  assert.ok(okHtml.includes('<details class="kb-exact">'));
  assert.ok(okHtml.includes('resume.pdf'));

  const notFoundHtml = renderAssistantMessageHtml(
    'I could not find an answer in the provided documents.',
    citations,
  );
  assert.ok(!notFoundHtml.includes('<details class="kb-exact">'));
  assert.equal(buildCitationDetailsHtml([]), '');
});
