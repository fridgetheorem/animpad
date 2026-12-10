// Minimal markdown support for box text. Not a full parser: handles the
// common inline/block cases useful in diagram notes. One source of truth is
// the markdown string in shape.text; we render it to canvas and (for editing)
// to/from contentEditable HTML.

// --- Inline parsing: returns array of { text, bold, italic, code } runs. ---
function parseInline(line) {
  const runs = [];
  let i = 0;
  const n = line.length;
  let buf = '';
  let bold = false, italic = false;
  const flush = () => { if (buf) { runs.push({ text: buf, bold, italic, code: false }); buf = ''; } };
  while (i < n) {
    const two = line.slice(i, i + 2);
    if (two === '**' || two === '__') { flush(); bold = !bold; i += 2; continue; }
    const ch = line[i];
    if (ch === '*' || ch === '_') { flush(); italic = !italic; i += 1; continue; }
    if (ch === '`') {
      const end = line.indexOf('`', i + 1);
      if (end !== -1) { flush(); runs.push({ text: line.slice(i + 1, end), bold, italic, code: true }); i = end + 1; continue; }
    }
    buf += ch; i += 1;
  }
  flush();
  return runs.length ? runs : [{ text: '', bold: false, italic: false, code: false }];
}

// --- Block parsing: returns array of logical lines with style metadata. ---
// { kind: 'h1'|'h2'|'h3'|'p'|'li', runs: [...] }
export function parseMarkdown(src) {
  const out = [];
  for (const raw of String(src).split('\n')) {
    let line = raw;
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) { out.push({ kind: 'h' + h[1].length, runs: parseInline(h[2]) }); continue; }
    const li = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (li) { out.push({ kind: 'li', runs: parseInline(li[1]) }); continue; }
    out.push({ kind: 'p', runs: parseInline(line) });
  }
  return out;
}

// Font size multiplier per block kind (relative to base 14px).
export function blockScale(kind) {
  return kind === 'h1' ? 1.6 : kind === 'h2' ? 1.35 : kind === 'h3' ? 1.15 : 1;
}

// --- markdown <-> HTML for the contentEditable editor (WYSIWYG) ---
function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inlineToHtml(line) {
  return parseInline(line).map((r) => {
    let t = esc(r.text);
    if (r.code) return '<code>' + t + '</code>';
    if (r.bold) t = '<b>' + t + '</b>';
    if (r.italic) t = '<i>' + t + '</i>';
    return t;
  }).join('');
}

export function markdownToHtml(src) {
  const blocks = String(src).split('\n').map((line) => {
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) return `<div data-h="${h[1].length}">${inlineToHtml(h[2]) || '<br>'}</div>`;
    const li = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (li) return `<div data-li="1">\u2022 ${inlineToHtml(li[1]) || '<br>'}</div>`;
    return `<div>${inlineToHtml(line) || '<br>'}</div>`;
  });
  return blocks.join('');
}

// Convert edited contentEditable HTML back to markdown source.
export function htmlToMarkdown(root) {
  const lines = [];
  // Each top-level child div is a line; fall back to text nodes.
  const kids = root.childNodes.length ? root.childNodes : [root];
  for (const node of kids) {
    if (node.nodeType === Node.TEXT_NODE) { lines.push(nodeMd(node)); continue; }
    const el = node;
    let prefix = '';
    if (el.dataset && el.dataset.h) prefix = '#'.repeat(+el.dataset.h) + ' ';
    else if (el.dataset && el.dataset.li) prefix = '- ';
    let body = '';
    for (const c of el.childNodes) body += nodeMd(c);
    body = body.replace(/^\u2022\s*/, ''); // strip rendered bullet
    lines.push(prefix + body);
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function nodeMd(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (node.nodeName === 'BR') return '';
  const inner = Array.from(node.childNodes).map(nodeMd).join('');
  switch (node.nodeName) {
    case 'B': case 'STRONG': return '**' + inner + '**';
    case 'I': case 'EM': return '*' + inner + '*';
    case 'CODE': return '`' + inner + '`';
    default: return inner;
  }
}
