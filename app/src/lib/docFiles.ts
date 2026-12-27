// Upload and download for Docs: turns .md, .txt, .html and Word files into docs, and docs into
// Markdown, plain text, a standalone web page or (through the server) a Word file.
import { api } from '../api';
import { collapseSpaces, escHtml, footnoteToHtml, htmlToMarkdown, markdownToHtml, numberFootnotes, plainTextToHtml, splitFootnotes } from './docMarkdown';

export const DOC_UPLOAD_ACCEPT = '.md,.markdown,.txt,.html,.htm,.docx';
export const MAX_DOC_UPLOAD_BYTES = 25_000_000;
const MAX_TEXT_CHARS = 2_000_000;

export interface ImportedDoc {
  title: string;
  body: string;
}

export class UnsupportedFileError extends Error {}
/** `key` is the text to show for it. */
export class DocFileError extends Error {
  constructor(readonly key: 'docTooLong' | 'docTooLarge') { super(key); }
}

const stemOf = (name: string) => name.replace(/\.[^.]+$/, '').trim() || 'Untitled document';
const extOf = (name: string) => (name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();

/** Removes YAML frontmatter, returning its title if it has one. */
function stripFrontmatter(md: string): { title: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(md);
  if (!m) return { title: '', body: md };
  const title = /^title:\s*(.+?)\s*$/m.exec(m[1])?.[1]?.replace(/^(['"])(.*)\1$/, '$2') || '';
  return { title, body: md.slice(m[0].length) };
}

/** Uses a leading "# Heading" as the title (and drops it from the body) when there is no other title. */
function titleFromHeading(md: string): { title: string; body: string } {
  const m = /^\s*#\s+(.+?)\s*#*\s*(\r?\n|$)/.exec(md);
  return m ? { title: m[1].replace(/\\(.)/g, '$1').replace(/[*_~`]/g, '').trim(), body: md.slice(m[0].length) } : { title: '', body: md };
}

function cleanBody(md: string): string {
  const body = md.replace(/\r\n?/g, '\n').replace(/^\n+/, '');
  if (body.length > MAX_TEXT_CHARS) throw new DocFileError('docTooLong');
  return body;
}

export async function readDocFile(file: File): Promise<ImportedDoc> {
  const ext = extOf(file.name);
  if (file.size > MAX_DOC_UPLOAD_BYTES) throw new DocFileError('docTooLarge');
  if (ext === 'docx') {
    const res = await api.convertDocx(file);
    return { title: res.title || stemOf(file.name), body: cleanBody(res.body) };
  }
  if (!['md', 'markdown', 'txt', 'html', 'htm'].includes(ext)) throw new UnsupportedFileError(file.name);
  const text = await file.text();
  if (ext === 'txt') {
    const holder = document.createElement('div');
    holder.innerHTML = plainTextToHtml(text);
    return { title: stemOf(file.name), body: cleanBody(htmlToMarkdown(holder)) };
  }
  if (ext === 'html' || ext === 'htm') {
    const parsed = new DOMParser().parseFromString(text, 'text/html');
    parsed.querySelectorAll('script, style, noscript, template, iframe, object, embed, nav, header > nav').forEach((el) => el.remove());
    let title = parsed.querySelector('title')?.textContent?.trim() || '';
    const firstH1 = parsed.body.querySelector('h1');
    if (firstH1 && (!title || firstH1.textContent?.trim() === title)) {
      title = firstH1.textContent?.trim() || title;
      firstH1.remove();
    }
    title = title.replace(/\s+/g, ' ');
    collapseSpaces(parsed.body);
    return { title: title || stemOf(file.name), body: cleanBody(htmlToMarkdown(parsed.body)) };
  }
  const fm = stripFrontmatter(text);
  if (fm.title) return { title: fm.title, body: cleanBody(fm.body) };
  const head = titleFromHeading(fm.body);
  return head.title ? { title: head.title, body: cleanBody(head.body) } : { title: stemOf(file.name), body: cleanBody(fm.body) };
}

// ---------------------------------------------------------------- downloads

export function fileNameFor(title: string, ext: string): string {
  const stem = title.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  return `${stem || 'document'}.${ext}`;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** `title` is empty for a doc whose page shows only the text. */
export function docToMarkdownFile(title: string, body: string): Blob {
  return new Blob([title ? `# ${title}\n\n${body}` : body], { type: 'text/markdown;charset=utf-8' });
}

/** Readable plain text: bullets, numbers and checkboxes kept, formatting marks dropped. */
export function docToPlainText(title: string, body: string): string {
  const { body: text, notes } = splitFootnotes(body);
  const parse = (html: string) => new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html').body.firstElementChild!;
  const root = parse(markdownToHtml(text, notes));
  const labels = numberFootnotes(root);
  const inline = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent || '').replace(/\u00a0/g, ' ').replace(/[\u200b\ufeff]/g, '');
    if (!(node instanceof Element)) return '';
    if (node.tagName === 'BR') return '\n';
    if (node.classList.contains('doc-fnref')) return `[${node.textContent}]`;
    if (node.tagName === 'IMG') return `[Image${node.getAttribute('alt') ? `: ${node.getAttribute('alt')}` : ''}]`;
    const text = Array.from(node.childNodes).map(inline).join('');
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') || '';
      return href && href !== text && !href.startsWith('/') ? `${text} (${href})` : text;
    }
    return text;
  };
  const blocks = (el: Element, indent = ''): string[] => {
    const out: string[] = [];
    Array.from(el.children).forEach((child) => {
      const tag = child.tagName;
      if (/^H[1-6]$/.test(tag)) out.push(indent + inline(child).trim());
      else if (tag === 'P') out.push(inline(child).split('\n').map((l) => indent + l).join('\n'));
      else if (tag === 'HR') out.push(indent + '────────────');
      else if (tag === 'TABLE') {
        out.push(Array.from(child.querySelectorAll('tr'))
          .map((tr) => indent + Array.from(tr.children).map((c) => inline(c).trim()).join('  |  '))
          .join('\n'));
      } else if (tag === 'PRE' && child.classList.contains('doc-raw')) {
        // A table: one row per line, cells separated by " | ", without Markdown marks.
        out.push((child.textContent || '').split('\n')
          .filter((l) => !/^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(l))
          .map((l) => indent + l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/)
            .map((c) => c.trim().replace(/\\\|/g, '|').replace(/\*\*|__|~~|<\/?u>|`/g, '').replace(/\\(.)/g, '$1'))
            .join('  |  '))
          .join('\n'));
      } else if (tag === 'PRE') out.push((child.textContent || '').split('\n').map((l) => indent + '    ' + l).join('\n'));
      else if (tag === 'BLOCKQUOTE') out.push(blocks(child).join('\n\n').split('\n').map((l) => `${indent}> ${l}`.trimEnd()).join('\n'));
      else if (tag === 'UL' || tag === 'OL') {
        const lines: string[] = [];
        let n = Number(child.getAttribute('start') || 1);
        Array.from(child.children).forEach((li) => {
          const item = li as HTMLElement;
          const marker = item.dataset.task === 'true' ? (item.dataset.checked === 'true' ? '☑' : '☐') : tag === 'OL' ? `${n++}.` : '•';
          const own = Array.from(item.childNodes).filter((c) => !(c instanceof Element && /^(UL|OL)$/.test(c.tagName))).map(inline).join('').trim();
          lines.push(`${indent}${marker} ${own}`);
          Array.from(item.children).filter((c) => /^(UL|OL)$/.test(c.tagName)).forEach((sub) => {
            const wrap = document.createElement('div');
            wrap.appendChild(sub.cloneNode(true));
            lines.push(...blocks(wrap, indent + '   '));
          });
        });
        out.push(lines.join('\n'));
      } else out.push(indent + inline(child).trim());
    });
    return out;
  };
  return `${title && `${title}\n${'='.repeat(Math.min(Math.max(title.length, 3), 60))}\n\n`}${blocks(root).join('\n\n')}\n${
    labels.length ? `\n────────────\n${labels.map((l, i) => `[${i + 1}] ${inline(parse(footnoteToHtml(notes.get(l) || ''))).trim()}`).join('\n')}\n` : ''}`;
}

async function inlineImages(html: string): Promise<string> {
  const parsed = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const holder = parsed.body.firstElementChild!;
  await Promise.all(Array.from(holder.querySelectorAll('img')).map(async (img) => {
    const src = img.getAttribute('src') || '';
    if (!src.startsWith('/api/attachments/')) return;
    try {
      const blob = await (await fetch(src, { credentials: 'same-origin' })).blob();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      img.setAttribute('src', dataUrl);
    } catch { /* keep the link */ }
  }));
  holder.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'));
  holder.querySelectorAll('[data-raw]').forEach((el) => el.removeAttribute('data-raw'));
  holder.querySelectorAll('span[spellcheck]').forEach((el) => el.replaceWith(...Array.from(el.childNodes)));
  return holder.innerHTML;
}

const PAGE_CSS = `
  body { margin: 0; background: #f6f5f2; color: #1f2328; font: 17px/1.7 Georgia, 'Iowan Old Style', 'Times New Roman', serif; }
  main { max-width: 720px; margin: 48px auto; padding: 56px 64px; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.08); border-radius: 4px; }
  h1, h2, h3, h4 { font-family: system-ui, 'Segoe UI', sans-serif; line-height: 1.25; }
  h1.doc-title { font-size: 2em; margin: 0 0 .8em; }
  a { color: #0b62c4; }
  blockquote { margin: 0 0 1em; padding-left: 1em; border-left: 3px solid #d0a85c; color: #555; }
  code { font: .88em Consolas, 'Cascadia Code', monospace; background: #f1f1f1; padding: .1em .3em; border-radius: 4px; }
  pre { background: #f4f4f4; padding: 12px 14px; border-radius: 6px; overflow-x: auto; font: .85em/1.5 Consolas, monospace; }
  pre code { background: none; padding: 0; }
  img { max-width: 100%; height: auto; }
  hr { border: 0; border-top: 1px solid #ddd; margin: 2em 0; }
  table { border-collapse: collapse; margin: 0 0 1em; } th, td { border: 1px solid #ccc; padding: 6px 10px; text-align: left; } th { background: #f4f4f4; }
  li[data-task] { list-style: none; position: relative; }
  li[data-task]::before { content: '☐'; position: absolute; left: -1.3em; }
  li[data-task][data-checked="true"]::before { content: '☑'; }
  li[data-task][data-checked="true"] { color: #888; text-decoration: line-through; }
  .doc-wikilink { color: #6d4fc2; }
  .doc-fnref { line-height: 0; } .doc-fnref a { text-decoration: none; padding: 0 .1em; }
  .footnotes { margin-top: 3em; padding-top: 1em; border-top: 1px solid #ddd; font-size: .86em; color: #444; }
  .footnotes ol { margin: 0; padding-left: 1.6em; } .footnotes li { margin: 0 0 .4em; } .footnotes .back { text-decoration: none; }
  @media (max-width: 760px) { main { margin: 0; padding: 24px 20px; box-shadow: none; border-radius: 0; } }
  @media print { body { background: #fff; } main { margin: 0; padding: 0; max-width: none; box-shadow: none; } }
`;

/** The body as HTML, with footnote marks that link to a numbered list at the end. */
function bodyWithFootnotes(body: string): string {
  const { body: text, notes } = splitFootnotes(body);
  if (!notes.size) return markdownToHtml(text);
  const root = new DOMParser().parseFromString(`<div>${markdownToHtml(text, notes)}</div>`, 'text/html').body.firstElementChild!;
  const labels = numberFootnotes(root);
  root.querySelectorAll<HTMLElement>('sup.doc-fnref').forEach((mark) => {
    const n = mark.textContent;
    if (!root.querySelector(`#ref-${n}`)) mark.id = `ref-${n}`;
    mark.innerHTML = `<a href="#note-${n}">${n}</a>`;
  });
  return `${root.innerHTML}<section class="footnotes"><ol>${labels
    .map((l, i) => `<li id="note-${i + 1}">${footnoteToHtml(notes.get(l) || '')} <a class="back" href="#ref-${i + 1}">↩</a></li>`).join('')}</ol></section>`;
}

/** A standalone web page; pictures are embedded so it opens anywhere. */
export async function docToHtmlFile(title: string, body: string, lang: string, heading = true): Promise<Blob> {
  const content = await inlineImages(bodyWithFootnotes(body));
  const html = `<!doctype html>
<html lang="${escHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'">
<title>${escHtml(title)}</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<main>
${heading ? `<h1 class="doc-title">${escHtml(title)}</h1>\n` : ''}${content}
</main>
</body>
</html>
`;
  return new Blob([html], { type: 'text/html;charset=utf-8' });
}
