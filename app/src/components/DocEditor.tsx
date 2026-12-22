import React from 'react';
import {
  Bold,
  BookOpen,
  CheckSquare,
  ClipboardPaste,
  Code,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  FileType2,
  Globe,
  Loader2,
  Printer,
  FolderInput,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  RemoveFormatting,
  RotateCcw,
  Scissors,
  Strikethrough,
  TextSelect,
  Trash2,
  Type,
  Underline,
  Undo2,
} from 'lucide-react';
import { ApiError, api } from '../api';
import { docToHtmlFile, docToMarkdownFile, docToPlainText, downloadBlob, fileNameFor } from '../lib/docFiles';
import { htmlToMarkdown, markdownToHtml, plainTextToHtml, safeHref, sanitizePastedHtml } from '../lib/docMarkdown';
import { localeOf, t } from '../lib/i18n';
import { openExternalLink } from '../lib/openLink';
import type { Doc, UILanguage } from '../types';
import { appPrompt } from './AppDialog';
import { EntryContextMenu, copyToClipboard, type MenuEntry } from './EntryContextMenu';
import { MicButton } from './MicButton';
import { fieldMenuItems, menuPoint, readClipboard } from './textMenu';

type SaveState = 'saved' | 'saving' | 'dirty' | 'error' | 'conflict';
type BlockKind = 'p' | 'h1' | 'h2' | 'h3' | 'blockquote' | 'pre' | 'li';

interface Props {
  doc: Doc;
  lang: UILanguage;
  folders: string[];
  /** Read-only view of a doc in the Trash. */
  trashed?: boolean;
  onSaved: (doc: Doc) => void;
  onTrash: (id: string) => void;
  trashButtonRef: React.Ref<HTMLButtonElement>;
  /** Lets the doc list move this doc without racing its unsaved text. */
  moveRef: React.MutableRefObject<((folder: string) => Promise<void>) | null>;
  onRestore: (id: string) => void;
  onWikilink: (target: string) => void;
  onToast: (msg: string) => void;
  /** Files dropped on the page that are not pictures become new docs. */
  onImportFiles?: (files: File[]) => void;
}

const SAVE_DELAY_MS = 900;

// Two pages side by side need a browser that can start a new row of columns, and room for both.
const TWO_PAGES_KEY = 'atrium.docsTwoPages';
const TWO_PAGES_SUPPORTED = typeof CSS !== 'undefined' && CSS.supports('column-wrap', 'wrap') && CSS.supports('column-height', '100px');
const TWO_PAGES_MIN_WIDTH = 1040;
const PAGE_MAX_WIDTH = 900;
const A4_RATIO = 297 / 210;

export const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_m, k) => String(vars[k] ?? ''));

function exec(command: string, value?: string) {
  document.execCommand(command, false, value);
}

function closestBlock(node: Node | null, root: HTMLElement): HTMLElement | null {
  let el: Node | null = node;
  while (el && el !== root) {
    if (el instanceof HTMLElement && /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|PRE)$/.test(el.tagName)) return el;
    el = el.parentNode;
  }
  return null;
}

function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}'’-]+/gu) || []).length;
}

export const DocEditor: React.FC<Props> = ({ doc, lang, folders, trashed, onSaved, onTrash, trashButtonRef, moveRef, onRestore, onWikilink, onToast, onImportFiles }) => {
  const editorRef = React.useRef<HTMLDivElement | null>(null);
  const imageInputRef = React.useRef<HTMLInputElement | null>(null);
  const [title, setTitle] = React.useState(doc.title);
  const [state, setState] = React.useState<SaveState>('saved');
  const [conflictDoc, setConflictDoc] = React.useState<Doc | null>(null);
  const [counts, setCounts] = React.useState({ words: doc.words, chars: 0 });
  const [active, setActive] = React.useState<{ marks: Record<string, boolean>; block: BlockKind | null }>({ marks: {}, block: null });

  // What the server has: the editor saves only when the content differs, and sends the version
  // it started from so an edit made meanwhile on another device is never silently overwritten.
  const savedRef = React.useRef({ title: doc.title, body: doc.body, updated: doc.updated });
  const titleRef = React.useRef(doc.title);
  titleRef.current = title;
  const timerRef = React.useRef<number | null>(null);
  const savingRef = React.useRef<Promise<void> | null>(null);
  const conflictRef = React.useRef(false);

  const refreshCounts = React.useCallback(() => {
    const text = editorRef.current?.innerText || '';
    setCounts({ words: countWords(text), chars: text.replace(/\n/g, '').length });
  }, []);

  React.useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    el.innerHTML = markdownToHtml(doc.body);
    refreshCounts();
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
      document.execCommand('styleWithCSS', false, 'false');
    } catch { /* older browsers ignore these */ }
    // The parent remounts this editor (key = doc id) for every doc, so this runs once per doc.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentBody = () => (editorRef.current ? htmlToMarkdown(editorRef.current) : savedRef.current.body);

  const save = React.useCallback(async (force = false): Promise<void> => {
    if (trashed || conflictRef.current) return;
    if (timerRef.current) { window.clearTimeout(timerRef.current); timerRef.current = null; }
    if (savingRef.current) await savingRef.current;
    const body = currentBody();
    const nextTitle = titleRef.current.trim() || t(lang, 'untitledDoc');
    if (!force && body === savedRef.current.body && nextTitle === savedRef.current.title) {
      setState('saved');
      return;
    }
    setState('saving');
    const run = (async () => {
      try {
        const res = await api.saveDoc(doc.id, { title: nextTitle, body, expectedUpdated: savedRef.current.updated });
        savedRef.current = { title: res.doc.title, body, updated: res.doc.updated };
        onSaved(res.doc);
        const stillSame = currentBody() === body && (titleRef.current.trim() || t(lang, 'untitledDoc')) === nextTitle;
        setState(stillSame ? 'saved' : 'dirty');
        if (!stillSame) schedule();
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.data?.doc) {
          conflictRef.current = true;
          setConflictDoc(err.data.doc as Doc);
          setState('conflict');
        } else {
          setState('error');
          if (timerRef.current) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => void save(), 5000);
        }
      }
    })();
    savingRef.current = run;
    await run;
    savingRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, lang, trashed, onSaved]);

  const saveRef = React.useRef(save);
  saveRef.current = save;

  function schedule() {
    if (trashed || conflictRef.current) return;
    setState('dirty');
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void saveRef.current(), SAVE_DELAY_MS);
  }

  // Save what is pending when switching docs, closing the view or leaving the page.
  React.useEffect(() => {
    const flushOnHide = () => {
      if (trashed || conflictRef.current || !editorRef.current) return;
      const body = currentBody();
      const nextTitle = titleRef.current.trim() || t(lang, 'untitledDoc');
      if (body === savedRef.current.body && nextTitle === savedRef.current.title) return;
      try {
        void fetch(`/api/docs/${encodeURIComponent(doc.id)}`, {
          method: 'PATCH',
          keepalive: true,
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: nextTitle, body, expectedUpdated: savedRef.current.updated }),
        });
      } catch { /* the next visit shows the last saved version */ }
    };
    const onVisibility = () => { if (document.hidden) void saveRef.current(); };
    window.addEventListener('pagehide', flushOnHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flushOnHide);
      document.removeEventListener('visibilitychange', onVisibility);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      void saveRef.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  // Last caret position inside the page, so dialogs (link, image) insert where the user was.
  const lastRangeRef = React.useRef<Range | null>(null);
  const restoreSelection = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const range = lastRangeRef.current;
    const sel = document.getSelection();
    if (range && sel && el.contains(range.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
  };

  const caretToEnd = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    placeCaretIn((el.lastElementChild as HTMLElement | null)?.tagName === 'P' ? el.lastElementChild as HTMLElement : el);
  };

  const updateActive = React.useCallback(() => {
    const el = editorRef.current;
    const sel = document.getSelection();
    if (!el || !sel || !sel.anchorNode || !el.contains(sel.anchorNode)) return;
    if (sel.rangeCount) lastRangeRef.current = sel.getRangeAt(0).cloneRange();
    const marks: Record<string, boolean> = {};
    for (const cmd of ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList']) {
      try { marks[cmd] = document.queryCommandState(cmd); } catch { marks[cmd] = false; }
    }
    const block = closestBlock(sel.anchorNode, el);
    let kind: BlockKind | null = null;
    if (block) {
      const tag = block.tagName.toLowerCase();
      kind = tag === 'li' ? 'li' : tag === 'div' ? 'p' : (['p', 'h1', 'h2', 'h3', 'blockquote', 'pre'].includes(tag) ? tag as BlockKind : 'p');
      if (block.closest('blockquote') && kind === 'p') kind = 'blockquote';
      marks.checklist = !!block.closest('li[data-task="true"]');
    }
    setActive({ marks, block: kind });
  }, []);

  React.useEffect(() => {
    document.addEventListener('selectionchange', updateActive);
    return () => document.removeEventListener('selectionchange', updateActive);
  }, [updateActive]);

  const afterCommand = () => {
    editorRef.current?.focus();
    refreshCounts();
    updateActive();
    schedule();
  };

  const run = (command: string, value?: string) => {
    editorRef.current?.focus();
    exec(command, value);
    afterCommand();
  };

  const setBlock = (tag: 'p' | 'h1' | 'h2' | 'h3' | 'blockquote' | 'pre') => {
    editorRef.current?.focus();
    const same = active.block === tag;
    exec('formatBlock', same ? '<p>' : `<${tag}>`);
    afterCommand();
  };

  const placeCaretIn = (node: HTMLElement, atEnd = true) => {
    const sel = document.getSelection();
    if (!sel) return;
    const r = document.createRange();
    r.selectNodeContents(node);
    r.collapse(!atEnd);
    sel.removeAllRanges();
    sel.addRange(r);
  };

  /** Turns one block into a one-item list of its own (never merged into a list next to it). */
  const makeListFrom = (block: HTMLElement, tag: 'ul' | 'ol', task: boolean) => {
    const list = document.createElement(tag);
    const li = document.createElement('li');
    if (task) { li.dataset.task = 'true'; li.dataset.checked = 'false'; }
    while (block.firstChild) li.appendChild(block.firstChild);
    if (!li.firstChild) li.innerHTML = '<br>';
    list.appendChild(li);
    block.replaceWith(list);
    placeCaretIn(li);
  };

  // Checklist button: ticks-boxes only the selected lines, or turns this line into a checklist item.
  const toggleChecklist = () => {
    const el = editorRef.current;
    const sel = document.getSelection();
    if (!el || !sel?.anchorNode || !el.contains(sel.anchorNode)) return;
    el.focus();
    const block = closestBlock(sel.anchorNode, el);
    if (!block) return;
    const current = block.closest('li') as HTMLElement | null;
    if (!current) {
      makeListFrom(block, 'ul', true);
      afterCommand();
      return;
    }
    const selected = Array.from(el.querySelectorAll('li')).filter((li) => sel.containsNode(li, true)) as HTMLElement[];
    const innermost = selected.filter((li) => !selected.some((o) => o !== li && li.contains(o)));
    const targets = innermost.length ? innermost : [current];
    const makeTask = targets.some((li) => li.dataset.task !== 'true');
    targets.forEach((li) => {
      if (makeTask) { li.dataset.task = 'true'; li.dataset.checked = li.dataset.checked === 'true' ? 'true' : 'false'; }
      else { delete li.dataset.task; delete li.dataset.checked; }
    });
    afterCommand();
  };

  const insertInlineCode = () => {
    const sel = document.getSelection();
    const text = sel?.toString() || '';
    if (!text) return run('insertHTML', '<code>\u200b</code>');
    const span = document.createElement('code');
    span.textContent = text;
    run('insertHTML', span.outerHTML);
  };

  const insertLink = async () => {
    const range = lastRangeRef.current?.cloneRange() ?? null;
    const url = await appPrompt({ title: t(lang, 'fmtLink'), label: t(lang, 'fmtLinkPrompt'), placeholder: 'https://' });
    if (!url) return;
    const href = safeHref(/^[a-z]+:/i.test(url) || url.startsWith('/') ? url : `https://${url}`);
    if (!href) return onToast(t(lang, 'fmtLinkInvalid'));
    lastRangeRef.current = range;
    restoreSelection();
    if (range && !range.collapsed) exec('createLink', href);
    else {
      const a = document.createElement('a');
      a.href = href;
      a.textContent = url;
      exec('insertHTML', a.outerHTML);
    }
    afterCommand();
  };

  const insertSpoken = (spoken: string) => {
    const el = editorRef.current;
    if (!el || conflictRef.current) return;
    const selection = window.getSelection();
    if (!selection?.anchorNode || !el.contains(selection.anchorNode)) {
      el.focus();
      selection?.selectAllChildren(el);
      selection?.collapseToEnd();
    } else if (document.activeElement !== el) el.focus();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const previous = range?.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.textContent?.[range.startOffset - 1] : '';
    exec('insertText', (previous && !/\s/.test(previous) ? ' ' : '') + spoken.trim());
  };

  const insertImages = async (files: File[]) => {
    for (const file of files.filter((f) => f.type.startsWith('image/'))) {
      try {
        const uploaded = await api.uploadFile(file);
        const img = document.createElement('img');
        img.src = uploaded.url;
        img.alt = uploaded.name || '';
        restoreSelection();
        exec('insertHTML', img.outerHTML);
        afterCommand();
      } catch (err: any) {
        onToast(err?.message || t(lang, 'imageUploadFailed'));
      }
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (trashed) return;
    const files = Array.from(e.clipboardData.files || []);
    if (files.some((f) => f.type.startsWith('image/'))) {
      e.preventDefault();
      void insertImages(files);
      return;
    }
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');
    e.preventDefault();
    insertPasted(html, text);
  };

  const insertPasted = (html: string, text: string) => {
    if (html) exec('insertHTML', sanitizePastedHtml(html));
    else if (text.includes('\n')) exec('insertHTML', plainTextToHtml(text));
    else exec('insertText', text);
    afterCommand();
  };

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    // Never let the browser open a dropped file in place of the app.
    e.preventDefault();
    if (trashed) return;
    const images = files.filter((f) => f.type.startsWith('image/'));
    const others = files.filter((f) => !f.type.startsWith('image/'));
    if (images.length) void insertImages(images);
    if (others.length) onImportFiles?.(others);
  };

  const currentBlock = (): HTMLElement | null => {
    const el = editorRef.current;
    const sel = document.getSelection();
    if (!el || !sel?.anchorNode || !sel.isCollapsed || !el.contains(sel.anchorNode)) return null;
    let block = closestBlock(sel.anchorNode, el);
    if (!block && sel.anchorNode !== el) {
      // Text typed straight into an emptied page has no paragraph yet: give it one.
      exec('formatBlock', '<p>');
      const again = document.getSelection();
      block = again?.anchorNode ? closestBlock(again.anchorNode, el) : null;
    }
    return block;
  };

  /** Empties a block, puts the caret in it, then runs a formatting command on it. */
  const convertBlock = (block: HTMLElement, fn: () => void) => {
    const sel = document.getSelection();
    if (!sel) return;
    block.innerHTML = '<br>';
    const r = document.createRange();
    r.setStart(block, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    fn();
    afterCommand();
  };

  // Markdown-style shortcuts typed at the start of an empty line: "# " heading, "- " list,
  // "1. " numbered, "[] " checklist, "> " quote. Checked after each input rather than on key
  // presses, because phone keyboards don't say which key was pressed.
  const applyTypedShortcut = (): boolean => {
    const block = currentBlock();
    if (!block || block.tagName === 'PRE') return false;
    const text = (block.textContent || '').replace(/\u200b/g, '').replace(/\u00a0/g, ' ');
    const m = /^(#{1,3}|[-*]|1\.|\[ ?\]|>) $/.exec(text);
    if (!m) return false;
    const mark = m[1];
    const isTask = mark.startsWith('[');
    if (block.tagName === 'LI' && !isTask) return false;
    if (isTask && block.dataset.task === 'true') return false;
    if (block.tagName === 'LI') {
      block.innerHTML = '<br>';
      block.dataset.task = 'true';
      block.dataset.checked = 'false';
      placeCaretIn(block);
      afterCommand();
      return true;
    }
    if (mark === '-' || mark === '*' || mark === '1.' || isTask) {
      block.innerHTML = '';
      makeListFrom(block, mark === '1.' ? 'ol' : 'ul', isTask);
      afterCommand();
      return true;
    }
    convertBlock(block, () => exec('formatBlock', mark === '>' ? '<blockquote>' : `<h${mark.length}>`));
    return true;
  };

  const applyTypedWikilink = (): boolean => {
    const el = editorRef.current;
    const sel = document.getSelection();
    const node = sel?.anchorNode;
    if (!el || !sel?.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE || !el.contains(node)) return false;
    if (node.parentElement?.closest('code, pre')) return false;
    const before = (node.textContent || '').slice(0, sel.anchorOffset);
    const m = /\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]$/.exec(before);
    if (!m || !m[1].trim()) return false;
    // Built by hand: the browser's insertHTML moves a non-editable span out of its paragraph.
    const range = document.createRange();
    range.setStart(node, sel.anchorOffset - m[0].length);
    range.setEnd(node, sel.anchorOffset);
    range.deleteContents();
    const chip = document.createElement('span');
    chip.className = 'doc-wikilink';
    chip.contentEditable = 'false';
    chip.dataset.target = m[1].trim();
    chip.textContent = (m[2] || m[1]).trim();
    const after = document.createTextNode('\u00a0');
    range.insertNode(after);
    range.insertNode(chip);
    const caret = document.createRange();
    caret.setStart(after, 1);
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);
    afterCommand();
    return true;
  };

  // Enter after "```" or "---" makes a code block or a divider; a new checklist line starts unticked.
  React.useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType !== 'insertParagraph') return;
      const block = currentBlock();
      if (!block) return;
      const text = (block.textContent || '').replace(/\u200b/g, '').trim();
      if (block.tagName !== 'PRE' && block.tagName !== 'LI' && (text === '```' || text === '---')) {
        e.preventDefault();
        convertBlock(block, () => (text === '```' ? exec('formatBlock', '<pre>') : exec('insertHorizontalRule')));
        return;
      }
      const quote = block.closest('blockquote') as HTMLElement | null;
      if (quote && !text) {
        e.preventDefault();
        const p = document.createElement('p');
        p.innerHTML = '<br>';
        if (block === quote) {
          quote.replaceWith(p);
        } else {
          quote.after(p);
          block.remove();
          if (!quote.textContent?.trim()) quote.remove();
        }
        placeCaretIn(p, false);
        afterCommand();
        return;
      }
      if (block.tagName === 'LI' && block.dataset.task === 'true') {
        window.setTimeout(() => {
          const li = currentBlock();
          if (li && li !== block && li.tagName === 'LI' && li.dataset.task === 'true') li.dataset.checked = 'false';
        }, 0);
      }
    };
    el.addEventListener('beforeinput', onBeforeInput);
    return () => el.removeEventListener('beforeinput', onBeforeInput);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const block = currentBlock();
      if (block?.tagName === 'LI') exec(e.shiftKey ? 'outdent' : 'indent');
      else if (!e.shiftKey) exec('insertText', '\t');
      afterCommand();
    }
  };

  const onEditorClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const wiki = target.closest('.doc-wikilink') as HTMLElement | null;
    if (wiki?.dataset.target) {
      e.preventDefault();
      void save().then(() => onWikilink(wiki.dataset.target!));
      return;
    }
    const link = target.closest('a') as HTMLAnchorElement | null;
    if (link && (e.ctrlKey || e.metaKey || trashed)) {
      e.preventDefault();
      const href = safeHref(link.getAttribute('href') || '');
      if (href) openExternalLink(href);
      return;
    }
    // Clicking the checkbox area of a checklist item ticks it.
    if (target.tagName === 'LI' && target.dataset.task === 'true' && !trashed) {
      const rect = target.getBoundingClientRect();
      const x = e.clientX - rect.left;
      if (x < 24 && x > -30) {
        target.dataset.checked = target.dataset.checked === 'true' ? 'false' : 'true';
        schedule();
      }
    }
  };

  const loadLatest = () => {
    if (!conflictDoc || !editorRef.current) return;
    editorRef.current.innerHTML = markdownToHtml(conflictDoc.body);
    setTitle(conflictDoc.title);
    savedRef.current = { title: conflictDoc.title, body: conflictDoc.body, updated: conflictDoc.updated };
    conflictRef.current = false;
    setConflictDoc(null);
    setState('saved');
    refreshCounts();
    onSaved(conflictDoc);
  };

  const keepMine = () => {
    if (!conflictDoc) return;
    savedRef.current = { ...savedRef.current, updated: conflictDoc.updated };
    conflictRef.current = false;
    setConflictDoc(null);
    void save(true);
  };

  const moveTo = async (folder: string) => {
    await save();
    try {
      const res = await api.saveDoc(doc.id, { folder, expectedUpdated: savedRef.current.updated });
      savedRef.current = { ...savedRef.current, updated: res.doc.updated };
      onSaved(res.doc);
      onToast(fill(t(lang, 'docMovedTo'), { folder: folder || t(lang, 'docFolderTop') }));
    } catch (err: any) {
      onToast(err?.message || t(lang, 'docSaveFailed'));
    }
  };

  React.useEffect(() => {
    moveRef.current = moveTo;
    return () => { moveRef.current = null; };
  });

  // One wide page, or two pages side by side when the window has room for them.
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const [scrollWidth, setScrollWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setScrollWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const [wantTwoPages, setWantTwoPages] = React.useState(() => {
    try { return localStorage.getItem(TWO_PAGES_KEY) !== '0'; } catch { return true; }
  });
  const roomForTwo = TWO_PAGES_SUPPORTED && scrollWidth >= TWO_PAGES_MIN_WIDTH;
  const twoPages = roomForTwo && wantTwoPages;
  // 24px on each side and 24px between the pages.
  const pageWidth = Math.min(PAGE_MAX_WIDTH, Math.floor((scrollWidth - 72) / 2));
  const pageStyle = twoPages
    ? { '--page-w': `${pageWidth}px`, '--page-h': `${Math.round(pageWidth * A4_RATIO)}px` } as React.CSSProperties
    : undefined;
  const togglePages = () => {
    try { localStorage.setItem(TWO_PAGES_KEY, wantTwoPages ? '0' : '1'); } catch {}
    setWantTwoPages(!wantTwoPages);
  };

  // Right-click on the page: the app's own menu, working on the text selected when it opened.
  const [menu, setMenu] = React.useState<{ x: number; y: number; field?: HTMLInputElement; selected: boolean; href: string; wiki: string } | null>(null);
  const closeMenu = React.useCallback(() => setMenu(null), []);
  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    const at = menuPoint(e);
    if (!at) return;
    e.preventDefault();
    const target = e.target as HTMLElement;
    const sel = document.getSelection();
    setMenu({
      ...at,
      field: target instanceof HTMLInputElement ? target : undefined,
      selected: !!sel && !sel.isCollapsed && !!editorRef.current?.contains(sel.anchorNode),
      href: safeHref(target.closest('a')?.getAttribute('href') || '') || '',
      wiki: (target.closest('.doc-wikilink') as HTMLElement | null)?.dataset.target || '',
    });
  };
  const onText = (action: () => void) => () => {
    if (lastRangeRef.current && editorRef.current?.contains(lastRangeRef.current.startContainer)) restoreSelection();
    else caretToEnd();
    action();
  };
  const pasteFromMenu = async () => {
    const clip = await readClipboard();
    if (!editorRef.current) return;
    if (!clip) return onToast(t(lang, 'pasteBlocked'));
    // Word and Excel add a picture of the copied text; use the text then.
    if (clip.images.length && !clip.text) return void insertImages(clip.images);
    if (clip.html || clip.text) onText(() => insertPasted(clip.html, clip.text))();
  };
  const menuItems = (): MenuEntry[] => {
    if (!menu) return [];
    if (menu.field) return fieldMenuItems(menu.field, lang, onToast);
    const item = (key: string, label: string, icon: React.ReactNode, action: () => void) => ({ key, label, icon, run: onText(action) });
    const items: MenuEntry[] = [];
    if (menu.wiki) {
      items.push({ key: 'open', label: t(lang, 'openLink'), icon: <ExternalLink size={14} />, run: () => void save().then(() => onWikilink(menu.wiki)) }, 'sep');
    } else if (menu.href) {
      items.push(
        { key: 'open', label: t(lang, 'openLink'), icon: <ExternalLink size={14} />, run: () => openExternalLink(menu.href) },
        { key: 'copyLink', label: t(lang, 'copyLink'), icon: <Link2 size={14} />, run: () => void copyToClipboard(menu.href) },
        'sep',
      );
    }
    const copy: MenuEntry = { key: 'copy', label: t(lang, 'copySelection'), icon: <Copy size={14} />, disabled: !menu.selected, run: () => { if (!trashed) restoreSelection(); exec('copy'); } };
    const selectAll: MenuEntry = {
      key: 'all',
      label: t(lang, 'selectAllText'),
      icon: <TextSelect size={14} />,
      run: () => { editorRef.current?.focus(); if (editorRef.current) document.getSelection()?.selectAllChildren(editorRef.current); },
    };
    const print: MenuEntry = { key: 'print', label: t(lang, 'dlPrint'), icon: <Printer size={14} />, run: () => window.print() };
    if (trashed) {
      return [...items, copy, selectAll, 'sep', print, { key: 'restore', label: t(lang, 'restore'), icon: <RotateCcw size={14} />, run: () => onRestore(doc.id) }];
    }
    items.push(
      { key: 'cut', label: t(lang, 'cutText'), icon: <Scissors size={14} />, disabled: !menu.selected, run: onText(() => exec('cut')) },
      copy,
      { key: 'paste', label: t(lang, 'pasteText'), icon: <ClipboardPaste size={14} />, run: () => void pasteFromMenu() },
      selectAll,
      'sep',
      {
        key: 'format',
        label: t(lang, 'docFormatting'),
        icon: <Type size={14} />,
        submenu: [
          item('bold', t(lang, 'fmtBold'), <Bold size={14} />, () => run('bold')),
          item('italic', t(lang, 'fmtItalic'), <Italic size={14} />, () => run('italic')),
          item('underline', t(lang, 'fmtUnderline'), <Underline size={14} />, () => run('underline')),
          item('strike', t(lang, 'fmtStrike'), <Strikethrough size={14} />, () => run('strikeThrough')),
          item('code', t(lang, 'fmtCode'), <Code size={14} />, insertInlineCode),
          'sep',
          item('clear', t(lang, 'fmtClear'), <RemoveFormatting size={14} />, () => { run('removeFormat'); setBlock('p'); }),
        ],
      },
      {
        key: 'paragraph',
        label: t(lang, 'docParagraph'),
        icon: <Pilcrow size={14} />,
        submenu: [
          item('p', t(lang, 'fmtParagraph'), <Pilcrow size={14} />, () => setBlock('p')),
          item('h1', t(lang, 'fmtHeading1'), <Heading1 size={14} />, () => setBlock('h1')),
          item('h2', t(lang, 'fmtHeading2'), <Heading2 size={14} />, () => setBlock('h2')),
          item('h3', t(lang, 'fmtHeading3'), <Heading3 size={14} />, () => setBlock('h3')),
          'sep',
          item('ul', t(lang, 'fmtBullets'), <List size={14} />, () => run('insertUnorderedList')),
          item('ol', t(lang, 'fmtNumbers'), <ListOrdered size={14} />, () => run('insertOrderedList')),
          item('check', t(lang, 'fmtChecklist'), <CheckSquare size={14} />, toggleChecklist),
          'sep',
          item('quote', t(lang, 'fmtQuote'), <Quote size={14} />, () => setBlock('blockquote')),
          item('pre', t(lang, 'fmtCodeBlock'), <Code2 size={14} />, () => setBlock('pre')),
        ],
      },
      {
        key: 'insert',
        label: t(lang, 'docInsert'),
        icon: <ImagePlus size={14} />,
        submenu: [
          item('link', t(lang, 'fmtLink'), <Link2 size={14} />, () => void insertLink()),
          item('image', t(lang, 'fmtImage'), <ImagePlus size={14} />, () => imageInputRef.current?.click()),
          item('hr', t(lang, 'fmtDivider'), <Minus size={14} />, () => run('insertHorizontalRule')),
        ],
      },
      'sep',
    );
    if (roomForTwo) {
      items.push({
        key: 'pages',
        label: t(lang, twoPages ? 'docOnePage' : 'docTwoPages'),
        icon: twoPages ? <FileText size={14} /> : <BookOpen size={14} />,
        run: togglePages,
      });
    }
    items.push(print);
    return items;
  };

  // Download menu: Markdown, plain text and web page are made here; Word comes from the server
  // (after saving, so it has the latest text); PDF goes through the browser's print dialog.
  const [exportOpen, setExportOpen] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const exportBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const exportMenuRef = React.useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = React.useState<{ top: number; right: number }>({ top: 0, right: 0 });

  React.useEffect(() => {
    if (!exportOpen) return;
    const close = (e: Event) => {
      const target = e.target as Node;
      if (exportMenuRef.current?.contains(target) || exportBtnRef.current?.contains(target)) return;
      setExportOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setExportOpen(false); };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [exportOpen]);

  const toggleExportMenu = () => {
    const rect = exportBtnRef.current?.getBoundingClientRect();
    if (rect) setMenuPos({ top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) });
    setExportOpen((open) => !open);
  };

  const exportAs = async (format: 'md' | 'txt' | 'docx' | 'html' | 'pdf') => {
    setExportOpen(false);
    const body = currentBody();
    const titleText = title.trim() || t(lang, 'untitledDoc');
    setExporting(true);
    try {
      if (format === 'md') downloadBlob(docToMarkdownFile(titleText, body), fileNameFor(titleText, 'md'));
      else if (format === 'txt') downloadBlob(new Blob([docToPlainText(titleText, body)], { type: 'text/plain;charset=utf-8' }), fileNameFor(titleText, 'txt'));
      else if (format === 'html') downloadBlob(await docToHtmlFile(titleText, body, lang), fileNameFor(titleText, 'html'));
      else if (format === 'docx') {
        await save();
        downloadBlob(await api.exportDocx(doc.id), fileNameFor(titleText, 'docx'));
      } else {
        window.print();
      }
    } catch (err: any) {
      onToast(err?.message || t(lang, 'exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const statusText =
    state === 'saving' ? t(lang, 'docSaving')
    : state === 'dirty' ? t(lang, 'docUnsaved')
    : state === 'error' ? t(lang, 'docSaveFailed')
    : state === 'conflict' ? t(lang, 'docConflictShort')
    : t(lang, 'docSaved');

  const updatedLabel = new Date(savedRef.current.updated).toLocaleString(localeOf(lang), { dateStyle: 'medium', timeStyle: 'short' });
  const tool = (label: string, icon: React.ReactNode, onClick: () => void, on = false) => (
    <button
      type="button"
      className={`doc-tool ${on ? 'active' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={trashed}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </button>
  );

  return (
    <div className="doc-editor">
      <div className="doc-toolbar" role="toolbar" aria-label={t(lang, 'docFormatting')}>
        {tool(t(lang, 'fmtUndo'), <Undo2 size={15} />, () => run('undo'))}
        {tool(t(lang, 'fmtRedo'), <Redo2 size={15} />, () => run('redo'))}
        <span className="doc-tool-sep" />
        {tool(t(lang, 'fmtParagraph'), <Pilcrow size={15} />, () => setBlock('p'), active.block === 'p')}
        {tool(t(lang, 'fmtHeading1'), <Heading1 size={16} />, () => setBlock('h1'), active.block === 'h1')}
        {tool(t(lang, 'fmtHeading2'), <Heading2 size={16} />, () => setBlock('h2'), active.block === 'h2')}
        {tool(t(lang, 'fmtHeading3'), <Heading3 size={16} />, () => setBlock('h3'), active.block === 'h3')}
        <span className="doc-tool-sep" />
        {tool(t(lang, 'fmtBold'), <Bold size={15} />, () => run('bold'), active.marks.bold)}
        {tool(t(lang, 'fmtItalic'), <Italic size={15} />, () => run('italic'), active.marks.italic)}
        {tool(t(lang, 'fmtUnderline'), <Underline size={15} />, () => run('underline'), active.marks.underline)}
        {tool(t(lang, 'fmtStrike'), <Strikethrough size={15} />, () => run('strikeThrough'), active.marks.strikeThrough)}
        {tool(t(lang, 'fmtCode'), <Code size={15} />, insertInlineCode)}
        <span className="doc-tool-sep" />
        {tool(t(lang, 'fmtBullets'), <List size={15} />, () => run('insertUnorderedList'), active.marks.insertUnorderedList && !active.marks.checklist)}
        {tool(t(lang, 'fmtNumbers'), <ListOrdered size={15} />, () => run('insertOrderedList'), active.marks.insertOrderedList)}
        {tool(t(lang, 'fmtChecklist'), <CheckSquare size={15} />, toggleChecklist, active.marks.checklist)}
        <span className="doc-tool-sep" />
        {tool(t(lang, 'fmtQuote'), <Quote size={15} />, () => setBlock('blockquote'), active.block === 'blockquote')}
        {tool(t(lang, 'fmtCodeBlock'), <Code2 size={15} />, () => setBlock('pre'), active.block === 'pre')}
        {tool(t(lang, 'fmtDivider'), <Minus size={15} />, () => run('insertHorizontalRule'))}
        {tool(t(lang, 'fmtLink'), <Link2 size={15} />, () => void insertLink())}
        {tool(t(lang, 'fmtImage'), <ImagePlus size={15} />, () => imageInputRef.current?.click())}
        {tool(t(lang, 'fmtClear'), <RemoveFormatting size={15} />, () => { run('removeFormat'); setBlock('p'); })}
        {!trashed && <MicButton className="doc-mic" onText={insertSpoken} />}
        <span className="doc-toolbar-spacer" />
        {roomForTwo && (
          <button
            type="button"
            className={`doc-tool ${twoPages ? 'active' : ''}`}
            title={t(lang, twoPages ? 'docOnePage' : 'docTwoPages')}
            aria-label={t(lang, 'docTwoPages')}
            aria-pressed={twoPages}
            onMouseDown={(e) => e.preventDefault()}
            onClick={togglePages}
          >
            <BookOpen size={15} />
          </button>
        )}
        <button type="button" className="doc-tool" title={t(lang, 'dlPrint')} aria-label={t(lang, 'dlPrint')} onClick={() => window.print()}>
          <Printer size={15} />
        </button>
        {trashed ? (
          <button type="button" className="btn doc-restore-btn" onClick={() => onRestore(doc.id)}>
            <RotateCcw size={13} /> {t(lang, 'restore')}
          </button>
        ) : (
          <>
            <label className="doc-tool doc-move" title={t(lang, 'moveToFolder')}>
              <FolderInput size={15} />
              <select
                aria-label={t(lang, 'moveToFolder')}
                value={doc.folder}
                onChange={(e) => void moveTo(e.target.value)}
              >
                <option value="">{t(lang, 'docFolderTop')}</option>
                {folders.map((f) => <option key={f} value={f}>{f.split('/').join(' › ')}</option>)}
              </select>
            </label>
            <button
              ref={exportBtnRef}
              type="button"
              className={`doc-tool ${exportOpen ? 'active' : ''}`}
              title={t(lang, 'download')}
              aria-label={t(lang, 'download')}
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              disabled={exporting}
              onClick={toggleExportMenu}
            >
              {exporting ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
            </button>
            {exportOpen && (
              <div ref={exportMenuRef} className="doc-export-menu" role="menu" style={{ top: menuPos.top, right: menuPos.right }}>
                {([
                  ['docx', <FileType2 size={14} key="i" />, 'dlWord'],
                  ['pdf', <Printer size={14} key="i" />, 'dlPrint'],
                  ['md', <FileCode2 size={14} key="i" />, 'dlMarkdown'],
                  ['txt', <FileText size={14} key="i" />, 'dlText'],
                  ['html', <Globe size={14} key="i" />, 'dlHtml'],
                ] as const).map(([format, icon, label]) => (
                  <button key={format} type="button" role="menuitem" onClick={() => void exportAs(format)}>
                    {icon}
                    <span>{t(lang, label)}</span>
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="doc-tool danger"
              ref={trashButtonRef}
              title={t(lang, 'moveToTrash')}
              aria-label={t(lang, 'moveToTrash')}
              onClick={async () => {
                await save();
                if (!editorRef.current || conflictRef.current || currentBody() !== savedRef.current.body ||
                    (titleRef.current.trim() || t(lang, 'untitledDoc')) !== savedRef.current.title) return;
                onTrash(doc.id);
              }}
            >
              <Trash2 size={15} />
            </button>
          </>
        )}
      </div>

      {conflictDoc && (
        <div className="doc-conflict" role="alert">
          <span>{t(lang, 'docConflict')}</span>
          <button type="button" className="btn" onClick={loadLatest}>{t(lang, 'docLoadLatest')}</button>
          <button type="button" className="btn" onClick={keepMine}>{t(lang, 'docKeepMine')}</button>
        </div>
      )}
      {trashed && <div className="doc-trash-note">{t(lang, 'inTrashReadOnly')}</div>}

      <div ref={scrollRef} className={`doc-scroll ${twoPages ? 'two-pages' : ''}`}>
        <article
          className="doc-page"
          style={pageStyle}
          data-print-title={title.trim() || t(lang, 'untitledDoc')}
          onContextMenu={openMenu}
          onMouseDown={(e) => {
            // The empty part of a page continues the text, as in any word processor.
            if (e.button !== 0 || e.target !== e.currentTarget || trashed) return;
            e.preventDefault();
            caretToEnd();
          }}
        >
          <input
            className="doc-title"
            value={title}
            placeholder={t(lang, 'untitledDoc')}
            aria-label={t(lang, 'docTitle')}
            readOnly={trashed}
            onChange={(e) => { setTitle(e.target.value); schedule(); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                editorRef.current?.focus();
              }
            }}
          />
          <div
            ref={editorRef}
            className="doc-body"
            contentEditable={!trashed}
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label={t(lang, 'docBody')}
            data-placeholder={t(lang, 'docBodyPlaceholder')}
            spellCheck
            onInput={() => {
              if (applyTypedShortcut() || applyTypedWikilink()) return;
              refreshCounts();
              schedule();
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onDrop={onDrop}
            onClick={onEditorClick}
            onBlur={() => void save()}
          />
        </article>
      </div>

      <footer className="doc-status">
        <span>{fill(t(lang, 'docWords'), { n: counts.words.toLocaleString(localeOf(lang)) })}</span>
        <span>{fill(t(lang, 'docChars'), { n: counts.chars.toLocaleString(localeOf(lang)) })}</span>
        <span>{fill(t(lang, 'docReadTime'), { n: Math.max(1, Math.round(counts.words / 220)) })}</span>
        <span className="doc-status-spacer" />
        <span className="doc-status-folder">{(() => { const f = trashed ? doc.originalFolder ?? doc.folder : doc.folder; return f ? f.split('/').join(' › ') : t(lang, 'docFolderTop'); })()}</span>
        <span className={`doc-save-state ${state}`} title={updatedLabel}>
          {trashed ? fill(t(lang, 'deletedOn'), { date: new Date(doc.deletedAt || doc.updated).toLocaleDateString(localeOf(lang)) }) : statusText}
        </span>
      </footer>

      {menu && (
        <EntryContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems()}
          label={title.trim() || t(lang, 'untitledDoc')}
          backLabel={t(lang, 'menuBack')}
          onClose={closeMenu}
        />
      )}

      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        hidden
        multiple
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          void insertImages(files);
        }}
      />
    </div>
  );
};
