// Converts doc Markdown to the editor's HTML and back. Docs are stored as Markdown so the
// vault stays plain text; the editor shows them formatted (headings, bold, lists, links).
//
// Safety: markdownToHtml escapes all text and only emits the tags below, with link and image
// addresses limited to safe schemes, so its output can go into the editor as innerHTML.
// Pasted HTML is converted to Markdown and back through the same path, which drops anything else.
//
// Supported: # headings, paragraphs (line breaks kept), **bold**, *italic*, ~~strike~~,
// <u>underline</u>, `code`, ``` code blocks, - / 1. / - [ ] lists (nested), > quotes, ---,
// [links](https://…), ![images](…), [[wikilinks|alias]], footnotes ([^1] in the text and
// "[^1]: note" on a line of its own). Tables and other blocks the editor cannot show are kept
// verbatim as "raw" blocks so saving never loses them.

import { APP_NAME_RE } from './spelling';

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescHtml = (s: string) => s.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

/** Whether reading the marks in this text would hold up the page. For each mark, the rest of its line may be
 *  searched, so a long line of only "[[[[" takes minutes. Such text is shown as it is. */
export function tooTangled(text: string): boolean {
  let work = 0;
  for (const line of text.split('\n')) {
    if (line.length > 500) work += (line.match(/[[*_~|`<]/g)?.length || 0) * line.length;
  }
  return work > 200_000_000;
}

export function safeHref(url: string): string | null {
  const u = url.trim();
  if (/^(https?:|mailto:)/i.test(u) || u.startsWith('/api/attachments/') || u.startsWith('#')) return u;
  return null;
}

function safeImageSrc(url: string): string | null {
  const u = url.trim();
  if (/^https?:/i.test(u) || u.startsWith('/api/attachments/') || /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(u)) return u;
  return null;
}

// ---------------------------------------------------------------- footnotes

/** Footnote texts (Markdown) by their label: { "1": "See *page 4*." } for [^1]. */
export type DocNotes = ReadonlyMap<string, string>;

const NOTE_DEF_RE = /^\[\^([^\]\s]+)\]:[ \t]*(.*)$/;
const NOTE_REF_RE = /\[\^([^\]\s]+)\]/g;
// A link or image address. It can have (parentheses) in it, as many Wikipedia addresses do.
const LINK_RE = /\[([^\]]+)\]\(((?:\([^()\s]*\)|[^)\s])+)(?:\s+"[^"]*")?\)/g;
const IMAGE_RE = /!\[([^\]]*)\]\(((?:\([^()\s]*\)|[^)\s])+)(?:\s+"[^"]*")?\)/g;
// The caret needs a place to stand after a footnote mark that ends its line.
const AFTER_MARK = '\ufeff'; // No line break here, so punctuation stays with the mark

/** Takes the footnote texts out of a doc. A text that nothing in the doc points to stays where it is. */
export function splitFootnotes(md: string): { body: string; notes: Map<string, string> } {
  const lines = (md || '').replace(/\r\n?/g, '\n').split('\n');
  const notes = new Map<string, string>();
  if (tooTangled(md || '') || !lines.some((l) => NOTE_DEF_RE.test(l))) return { body: md || '', notes };
  const found: { label: string; text: string; from: number; to: number }[] = [];
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const mark = FENCE_RE.exec(lines[i]);
    if (fence) { if (lines[i].trim().startsWith(fence)) fence = ''; continue; }
    if (mark) { fence = mark[1]; continue; }
    const def = NOTE_DEF_RE.exec(lines[i]);
    if (!def) continue;
    const text = [def[2]];
    let end = i + 1;
    // The note goes on until a blank line, and after one on lines that are set in.
    while (end < lines.length) {
      if (!lines[end].trim()) {
        let next = end;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next >= lines.length || !/^( {4}|\t)/.test(lines[next])) break;
        while (end < next) { text.push(''); end++; }
      } else if (NOTE_DEF_RE.test(lines[end]) || (!/^( {4}|\t)/.test(lines[end]) && startsBlock(lines[end]))) break;
      text.push(lines[end++].trim());
    }
    found.push({ label: def[1], text: text.join('\n').trim(), from: i, to: end });
    i = end - 1;
  }
  const inNote = new Set<number>();
  for (const f of found) for (let i = f.from; i < f.to; i++) inNote.add(i);
  const used = new Set(Array.from(lines.filter((_l, i) => !inNote.has(i)).join('\n').matchAll(NOTE_REF_RE), (m) => m[1]));
  const drop = new Set<number>();
  for (const f of found) {
    if (!used.has(f.label) || notes.has(f.label)) continue;
    notes.set(f.label, f.text);
    for (let i = f.from; i < f.to; i++) drop.add(i);
  }
  return { body: lines.filter((_l, i) => !drop.has(i)).join('\n').replace(/\n+$/, '\n'), notes };
}

/** Puts the texts of the footnotes that the body uses at its end, in the order they appear. */
export function joinFootnotes(body: string, notes: DocNotes): string {
  const labels = Array.from(new Set(Array.from(body.matchAll(NOTE_REF_RE), (m) => m[1]))).filter((l) => notes.has(l));
  if (!labels.length) return body;
  const defs = labels.map((l) => `[^${l}]: ${notes.get(l)!.trim().replace(/\n/g, '\n    ').replace(/\n +(?=\n)/g, '\n')}`.trimEnd());
  return `${body.trimEnd()}\n\n${defs.join('\n')}\n`;
}

/** Numbers the footnote marks in the order they appear and returns their labels in that order. */
export function numberFootnotes(root: ParentNode): string[] {
  const order: string[] = [];
  root.querySelectorAll<HTMLElement>('sup.doc-fnref').forEach((mark) => {
    const label = mark.dataset.fn || '';
    if (!order.includes(label)) order.push(label);
    const n = String(order.indexOf(label) + 1);
    if (mark.textContent !== n) mark.textContent = n;
    // Set here and not in the inserted HTML: Chrome loses text when it inserts a mark that has it.
    if (mark.contentEditable !== 'false') mark.contentEditable = 'false';
    // In a heading, Chrome gives the character after the mark the small size of the mark.
    if (mark.nextSibling instanceof HTMLSpanElement) mark.nextSibling.removeAttribute('style');
  });
  return order;
}

export const footnoteMark = (label: string) => `<sup class="doc-fnref" data-fn="${escHtml(label)}">${escHtml(label)}</sup>${AFTER_MARK}`;

/** The hidden character that follows a footnote mark, so the caret can stand there. */
export function afterFootnoteMark(mark: Element): Text | null {
  let next = mark.nextSibling;
  if (next instanceof HTMLSpanElement) next = next.firstChild;
  return next instanceof Text && next.data.startsWith(AFTER_MARK) ? next : null;
}

/** The footnote mark whose hidden character this text starts with. */
export function footnoteMarkBefore(text: Node | null | undefined): HTMLElement | null {
  if (!(text instanceof Text)) return null;
  const before = text.previousSibling || (text.parentNode instanceof HTMLSpanElement ? text.parentNode.previousSibling : null);
  return before instanceof HTMLElement && before.classList.contains('doc-fnref') && afterFootnoteMark(before) === text ? before : null;
}

export const footnoteToHtml = (text: string) => tooTangled(text) ? escHtml(text).replace(/\n/g, '<br>') : text.split('\n').map((l) => inlineToHtml(l)).join('<br>');

export const footnoteToMarkdown = (el: Node) => inlineMd(el).split('\n').map((l) => l.trimEnd()).join('\n').trim();

// ---------------------------------------------------------------- Markdown → HTML

// The footnotes of the doc being turned into HTML: only marks that have a text become footnotes.
let knownNotes: DocNotes | undefined;

function inlineToHtml(src: string): string {
  const tokens: { html: string; text: string }[] = [];
  const hold = (html: string, text: string) => `\u0000${tokens.push({ html, text }) - 1}\u0000`;
  // The plain text of a piece that can hold tokens. An attribute takes only this: the HTML of a token
  // inside it (a picture written in a link's address, say) would end the attribute and add others.
  const plain = (part: string) => part.replace(/\u0000(\d+)\u0000/g, (_m, i) => tokens[Number(i)].text);

  // A number at the start of a line was once kept from becoming a list with "\1." instead of "1\.".
  let s = src.replace(/\u0000/g, '').replace(/^(\s*)\\(?=\d{1,9}[.)]\s)/gm, '$1');
  // Code spans keep their content literally. A row of ` counts only as a whole: trying its parts too takes minutes.
  s = s.replace(/(?<!(?<!\\)`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (m, _t, code) => hold(`<code>${escHtml(code.replace(/^ (.*) $/s, '$1'))}</code>`, m));
  // Backslash escapes.
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!~<>|])/g, (_m, ch) => hold(escHtml(ch), ch));
  // Images, links and wikilinks become single tokens; their text is formatted on its own.
  s = s.replace(IMAGE_RE, (m, alt, url) => {
    const ok = safeImageSrc(plain(url));
    return hold(ok ? `<img src="${escHtml(ok)}" alt="${escHtml(plain(alt))}">` : escHtml(m), plain(m));
  });
  s = s.replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (m, target, alias) =>
    hold(`<span class="doc-wikilink" contenteditable="false" data-target="${escHtml(plain(target).trim())}">${escHtml((alias || target).trim())}</span>`, plain(m)));
  if (knownNotes?.size) s = s.replace(NOTE_REF_RE, (m, label) => (knownNotes!.has(label) ? hold(footnoteMark(label), m) : m));
  s = s.replace(LINK_RE, (m, text, url) => {
    const ok = safeHref(plain(url));
    return hold(ok ? `<a href="${escHtml(ok)}">${formatEmphasis(escHtml(text))}</a>` : escHtml(m), plain(m));
  });
  s = formatEmphasis(escHtml(s).replace(APP_NAME_RE, '<span spellcheck="false">$&</span>'));
  // Restore tokens (they can nest, so repeat until none are left).
  for (let guard = 0; guard < 5 && s.includes('\u0000'); guard++) {
    s = s.replace(/\u0000(\d+)\u0000/g, (_m, i) => tokens[Number(i)].html);
  }
  return s;
}

function formatEmphasis(s: string): string {
  return s
    .replace(/&lt;u&gt;([\s\S]+?)&lt;\/u&gt;/g, '<u>$1</u>')
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<s>$1</s>')
    .replace(/\*(?=[^\s*])([\s\S]*?[^\s*])\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>');
}

const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE_RE = /^\s{0,3}(```+|~~~+)\s*([\w+-]*)\s*$/;
const HEADING_RE = /^\s{0,3}(#{1,6})(\s.*)$/;
const HR_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const indentOf = (s: string) => s.replace(/\t/g, '    ').length;

/** Heading text without the # marks that may close it. By hand: a pattern for it takes minutes on a row of spaces. */
function headingText(rest: string): string {
  const text = rest.trimEnd();
  let end = text.length;
  while (end && text[end - 1] === '#') end--;
  return text.slice(0, end).trim();
}

function startsBlock(line: string): boolean {
  return FENCE_RE.test(line) || HEADING_RE.test(line) || HR_RE.test(line) || /^\s{0,3}>/.test(line) || LIST_RE.test(line) || /^\s*\|/.test(line);
}

function parseBlocks(lines: string[], quote = 0): string {
  // Quotes in quotes, `quote` levels deep. After 20, all further marks count as one.
  const mark = quote < 20 ? /^\s{0,3}>\s?/ : /^(\s{0,3}>)+\s?/;
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const close = fence[1];
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(close)) body.push(lines[i++]);
      i++;
      out.push(`<pre${fence[2] ? ` data-lang="${escHtml(fence[2])}"` : ''}><code>${escHtml(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inlineToHtml(headingText(heading[2]))}</h${level}>`);
      i++;
      continue;
    }
    if (HR_RE.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^\s*\|/.test(line)) {
      const raw: string[] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) raw.push(lines[i++]);
      out.push(tableToHtml(raw));
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) inner.push(lines[i++].replace(mark, ''));
      out.push(`<blockquote>${parseBlocks(inner, quote + 1)}</blockquote>`);
      continue;
    }
    if (LIST_RE.test(line)) {
      const res = parseList(lines, i, indentOf(LIST_RE.exec(line)![1]));
      out.push(res.html);
      i = res.next;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !startsBlock(lines[i]))) para.push(lines[i++]);
    out.push(`<p>${para.map((l) => inlineToHtml(l.replace(/\s+$/, ''))).join('<br>')}</p>`);
  }
  return out.join('');
}

const TABLE_SEP_RE = /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-*:?\s*$/;

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
}

/** A Markdown table shown as a real table. It is not edited cell by cell: the Markdown is kept
 *  in data-raw and saved exactly, and the whole table can be selected and deleted. */
function tableToHtml(raw: string[]): string {
  if (raw.length < 2 || !TABLE_SEP_RE.test(raw[1])) {
    return `<pre class="doc-raw" contenteditable="false">${escHtml(raw.join('\n'))}</pre>`;
  }
  const head = splitRow(raw[0]);
  const rows = raw.slice(2).filter((l) => !TABLE_SEP_RE.test(l)).map(splitRow);
  const cells = (row: string[], tag: string) => row.map((c) => `<${tag}>${inlineToHtml(c)}</${tag}>`).join('');
  return `<table class="doc-table" contenteditable="false" data-raw="${escHtml(raw.join('\n'))}">`
    + `<thead><tr>${cells(head, 'th')}</tr></thead><tbody>${rows.map((r) => `<tr>${cells(r, 'td')}</tr>`).join('')}</tbody></table>`;
}

function parseList(lines: string[], start: number, base: number): { html: string; next: number } {
  const first = LIST_RE.exec(lines[start])!;
  const ordered = /\d/.test(first[2]);
  const startNum = ordered ? parseInt(first[2], 10) : 1;
  const items: { text: string[]; task: null | boolean; children: string[] }[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      const m = j < lines.length ? LIST_RE.exec(lines[j]) : null;
      if (m && indentOf(m[1]) >= base) { i = j; continue; }
      break;
    }
    const m = LIST_RE.exec(line);
    if (!m) {
      if (indentOf(line.match(/^\s*/)![0]) > base && items.length) { items[items.length - 1].text.push(line.trim()); i++; continue; }
      break;
    }
    const indent = indentOf(m[1]);
    if (indent < base) break;
    if (indent > base && items.length) {
      const nested = parseList(lines, i, indent);
      items[items.length - 1].children.push(nested.html);
      i = nested.next;
      continue;
    }
    if (/\d/.test(m[2]) !== ordered) break;
    const task = /^\[([ xX])\]\s+/.exec(m[3]);
    items.push({ text: [task ? m[3].slice(task[0].length) : m[3]], task: task ? task[1] !== ' ' : null, children: [] });
    i++;
  }
  const tag = ordered ? 'ol' : 'ul';
  const lis = items.map((it) => {
    const attrs = it.task === null ? '' : ` data-task="true" data-checked="${it.task}"`;
    return `<li${attrs}>${it.text.map(inlineToHtml).join('<br>') || '<br>'}${it.children.join('')}</li>`;
  }).join('');
  return { html: `<${tag}${ordered && startNum !== 1 ? ` start="${startNum}"` : ''}>${lis}</${tag}>`, next: i };
}

/** For a doc with footnotes, pass the parts from splitFootnotes. */
export function markdownToHtml(md: string, notes?: DocNotes): string {
  if (tooTangled(md || '')) return plainTextToHtml(md);
  knownNotes = notes;
  try {
    return parseBlocks((md || '').replace(/\r\n?/g, '\n').split('\n')) || '<p><br></p>';
  } finally {
    knownNotes = undefined;
  }
}

// ---------------------------------------------------------------- HTML → Markdown

const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'HR', 'TABLE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER']);
const BLOCKS = Array.from(BLOCK_TAGS).join(',').toLowerCase();
const isBold = (weight: string) => weight === 'bold' || Number(weight) >= 600;

function escapeText(s: string): string {
  return s
    .replace(/\u00a0/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/([*`_])/g, '\\$1')
    .replace(/~~/g, '\\~\\~')
    .replace(/<(\/?u>)/gi, '\\<$1');
}

/** Stops a line of plain text from being read back as a heading, list, quote or rule. */
function protectLineStart(line: string): string {
  if (/^\s*\d{1,9}[.)]\s/.test(line)) return line.replace(/[.)]/, '\\$&');
  return /^(\s*)(#{1,6}\s|>|[-+]\s|```|~~~|\|)/.test(line) || HR_RE.test(line)
    ? line.replace(/^(\s*)/, '$1\\')
    : line;
}

function wrap(inner: string, mark: string, close = mark): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
  return m[2] ? `${m[1]}${mark}${m[2]}${close}${m[3]}` : inner;
}

function inlineMd(node: Node): string {
  let out = '';
  node.childNodes.forEach((child) => { out += inlineNode(child); });
  return out;
}

const linkAddress = (url: string) => url.replace(/\s/g, encodeURIComponent).replace(/\(/g, '%28').replace(/\)/g, '%29');

function inlineNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent || '';
    return escapeText(footnoteMarkBefore(node) ? text.slice(1) : text);
  }
  if (!(node instanceof HTMLElement)) return '';
  const tag = node.tagName;
  if (node.classList.contains('doc-wikilink')) {
    const target = node.dataset.target || node.textContent || '';
    const label = (node.textContent || '').trim();
    return label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`;
  }
  if (node.classList.contains('doc-fnref')) return node.dataset.fn ? `[^${node.dataset.fn}]` : '';
  switch (tag) {
    case 'BR': return '\n';
    // Google Docs puts <b style="font-weight:normal"> around everything it copies.
    case 'STRONG': case 'B': return node.style.fontWeight && !isBold(node.style.fontWeight) ? inlineMd(node) : wrap(inlineMd(node), '**');
    case 'EM': case 'I': return wrap(inlineMd(node), '*');
    case 'S': case 'STRIKE': case 'DEL': return wrap(inlineMd(node), '~~');
    case 'U': case 'INS': return wrap(inlineMd(node), '<u>', '</u>');
    case 'CODE': {
      const code = (node.textContent || '').replace(/\u00a0/g, ' ');
      if (!code) return '';
      const fence = code.includes('`') ? '``' : '`';
      return `${fence}${code.startsWith('`') ? ' ' : ''}${code}${code.endsWith('`') ? ' ' : ''}${fence}`;
    }
    case 'A': {
      const href = safeHref(node.getAttribute('href') || '');
      const text = inlineMd(node);
      return href && text.trim() ? `[${text}](${linkAddress(href)})` : text;
    }
    case 'IMG': {
      const src = safeImageSrc(node.getAttribute('src') || '');
      return src ? `![${(node.getAttribute('alt') || '').replace(/[\[\]]/g, '')}](${linkAddress(src)})` : '';
    }
    case 'SCRIPT': case 'STYLE': case 'TEMPLATE': return '';
    default: {
      // Pasted or browser-made spans may carry formatting as inline styles.
      let inner = inlineMd(node);
      const st = node.style;
      if (st) {
        if (st.textDecorationLine?.includes('line-through') || st.textDecoration?.includes('line-through')) inner = wrap(inner, '~~');
        if (st.fontStyle === 'italic') inner = wrap(inner, '*');
        if (isBold(st.fontWeight)) inner = wrap(inner, '**');
        if (st.textDecorationLine?.includes('underline') || st.textDecoration?.includes('underline')) inner = wrap(inner, '<u>', '</u>');
      }
      return inner;
    }
  }
}

function paragraphMd(text: string): string {
  return text
    .split('\n')
    .map((l) => protectLineStart(l.replace(/\s+$/, '')))
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

function listMd(list: HTMLElement, indent: string): string {
  const ordered = list.tagName === 'OL';
  let n = ordered ? parseInt(list.getAttribute('start') || '1', 10) || 1 : 1;
  const lines: string[] = [];
  list.childNodes.forEach((child) => {
    if (!(child instanceof HTMLElement)) return;
    if (child.tagName === 'UL' || child.tagName === 'OL') {
      lines.push(listMd(child, indent + '  '));
      return;
    }
    if (child.tagName !== 'LI') return;
    let marker = ordered ? `${n++}.` : '-';
    if (child.dataset.task === 'true') marker += child.dataset.checked === 'true' ? ' [x]' : ' [ ]';
    const nestedIndent = indent + ' '.repeat((ordered ? marker.split(' ')[0].length : 1) + 1);
    let text = '';
    const nested: string[] = [];
    child.childNodes.forEach((part) => {
      if (part instanceof HTMLElement && (part.tagName === 'UL' || part.tagName === 'OL')) nested.push(listMd(part, nestedIndent));
      else if (part instanceof HTMLElement && BLOCK_TAGS.has(part.tagName)) text += (text ? '\n' : '') + inlineMd(part);
      else text += inlineNode(part);
    });
    const body = text.replace(/^\n+|\n+$/g, '').split('\n').map((l) => l.replace(/\s+$/, ''));
    lines.push(`${indent}${marker} ${body[0] || ''}`.replace(/\s+$/, ''));
    // A blank line would end the list here, and a line that starts with "- " would begin another one.
    body.slice(1).filter((l) => l.trim()).forEach((l) => lines.push(`${nestedIndent}${protectLineStart(l)}`));
    nested.forEach((block) => lines.push(block));
  });
  return lines.join('\n');
}

function blocksMd(container: Node): string[] {
  const blocks: string[] = [];
  let inline = '';
  const flush = () => {
    const p = paragraphMd(inline);
    if (p.trim()) blocks.push(p);
    inline = '';
  };
  container.childNodes.forEach((node) => {
    if (!(node instanceof HTMLElement) || !BLOCK_TAGS.has(node.tagName)) {
      if (node instanceof HTMLElement && node.tagName === 'BR' && !inline) return;
      // An element of another kind around whole paragraphs, such as <main>.
      if (node instanceof HTMLElement && node.tagName !== 'A' && node.querySelector(BLOCKS)) {
        flush();
        blocks.push(...blocksMd(node));
        return;
      }
      inline += inlineNode(node);
      return;
    }
    flush();
    const tag = node.tagName;
    if (/^(H[1-6]|PRE)$/.test(tag) && node.querySelector('ul, ol')) {
      // The browser puts a list made from a heading or code inside it. Markdown has no such thing: keep the list.
      blocks.push(...blocksMd(node));
    } else if (/^H[1-6]$/.test(tag)) {
      const text = inlineMd(node).replace(/\n+/g, ' ').trim();
      if (text) blocks.push(`${'#'.repeat(Number(tag[1]))} ${text}`);
    } else if (tag === 'UL' || tag === 'OL') {
      const md = listMd(node, '');
      if (md.trim()) blocks.push(md);
    } else if (tag === 'BLOCKQUOTE') {
      const inner = blocksMd(node).join('\n\n');
      if (inner.trim()) blocks.push(inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n'));
    } else if (tag === 'PRE') {
      const text = (node.textContent || '').replace(/\u00a0/g, ' ').replace(/\n$/, '');
      // Code that has a ``` line in it needs a longer mark around it.
      const inside = Math.max(0, ...(text.match(/^\s*`{3,}/gm) || []).map((m) => m.trim().length));
      const fence = '`'.repeat(Math.max(3, inside + 1));
      if (node.classList.contains('doc-raw')) blocks.push(text);
      else blocks.push(`${fence}${node.dataset.lang || ''}\n${text}\n${fence}`);
    } else if (tag === 'HR') {
      blocks.push('---');
    } else if (tag === 'TABLE' && node.dataset.raw) {
      blocks.push(node.dataset.raw);
    } else if (tag === 'TABLE') {
      const rows = Array.from(node.querySelectorAll('tr')).map((tr) =>
        '| ' + Array.from(tr.children).map((c) => inlineMd(c).replace(/\n/g, ' ').replace(/\|/g, '\\|').trim()).join(' | ') + ' |');
      if (rows.length) {
        const cols = (rows[0].match(/ \| /g) || []).length + 1;
        rows.splice(1, 0, '|' + ' --- |'.repeat(cols));
        blocks.push(rows.join('\n'));
      }
    } else {
      if (node.querySelector(BLOCKS)) blocks.push(...blocksMd(node));
      else {
        const p = paragraphMd(inlineMd(node));
        if (p.trim()) blocks.push(p);
      }
    }
  });
  flush();
  return blocks;
}

export function htmlToMarkdown(root: Node): string {
  const md = blocksMd(root).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  return md ? md + '\n' : '';
}

/** Web pages and Word wrap their HTML over many lines. A browser shows such a line end as one space, but
 *  the editor shows it as a new line, so make them spaces, except where the page keeps them. */
export function collapseSpaces(root: HTMLElement): void {
  const keeps = (el: Element | null): boolean => {
    for (let at = el; at; at = at.parentElement) {
      if (/^(PRE|TEXTAREA)$/.test(at.tagName)) return true;
      const rule = /white-space(?:-collapse)?\s*:\s*([\w-]+)/i.exec(at.getAttribute('style') || '');
      if (rule) return /^(pre|break-spaces)/i.test(rule[1]);
    }
    return false;
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let block: Element | null = null;
  let start = true; // nothing but spaces so far on this line
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!(node instanceof Text)) {
      if ((node as Element).tagName === 'BR') start = true;
      else if ((node as Element).tagName === 'IMG') start = false;
      continue;
    }
    const inside: Element | null = node.parentElement?.closest(BLOCKS) || null;
    if (inside !== block) start = true;
    block = inside;
    if (keeps(node.parentElement)) { start = false; continue; }
    const text = node.data.replace(/[ \t\r\n]+/g, ' ');
    node.data = start ? text.replace(/^ /, '') : text;
    if (node.data) start = node.data.endsWith(' ');
  }
}

/** Turns pasted HTML into editor-safe HTML (formatting kept, everything else dropped).
 *  `adopt` gives the label for each footnote mark in it. */
export function sanitizePastedHtml(html: string, notes?: DocNotes, adopt?: (mark: HTMLElement) => string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll<HTMLElement>('sup.doc-fnref').forEach((mark) => {
    const label = adopt?.(mark);
    if (label) mark.dataset.fn = label;
    else mark.remove();
  });
  collapseSpaces(parsed.body);
  return markdownToHtml(htmlToMarkdown(parsed.body), notes);
}

/** Plain text pasted into the editor: each line kept, blank lines start new paragraphs. */
export function plainTextToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((para) => `<p>${para.split('\n').map(escHtml).join('<br>') || '<br>'}</p>`)
    .join('');
}

export { escHtml, unescHtml };
