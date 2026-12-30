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
  Settings,
  Strikethrough,
  Superscript,
  TextSelect,
  Trash2,
  Type,
  Underline,
  Undo2,
  ChevronUp,
  Ellipsis,
} from 'lucide-react';
import { ApiError, api } from '../api';
import { docToHtmlFile, docToMarkdownFile, docToPlainText, downloadBlob, fileNameFor } from '../lib/docFiles';
import {
  afterFootnoteMark, footnoteMark, footnoteMarkBefore, htmlToMarkdown, joinFootnotes, markdownToHtml, numberFootnotes, plainTextToHtml, safeHref, sanitizePastedHtml, splitFootnotes,
} from '../lib/docMarkdown';
import { DOC_FONTS, NORMAL_SIZE, layoutPages, printNumbersCss, readDocPrefs, writeDocPrefs, type DocPrefs, type PageBox } from '../lib/docPages';
import { clockCycle } from '../lib/clock';
import { UI_LANGUAGES, localeOf, t } from '../lib/i18n';
import { keyLetter } from '../lib/keys';
import { openExternalLink } from '../lib/openLink';
import type { Doc, UILanguage } from '../types';
import { appPrompt } from './AppDialog';
import { DocNotes, DocSettings, PageNumbers, PrintedNotes } from './DocPage';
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

/** The name a doc gets when it has no title, in any language: the title field is empty then. */
const isUntitled = (title: string) => UI_LANGUAGES.some((l) => t(l.code, 'untitledDoc') === title);
const sameText = (a: string, b: string) => a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();

// Separate pages need a browser that can start a new row of columns, and room for them.
const PAGES_SUPPORTED = typeof CSS !== 'undefined' && CSS.supports('column-wrap', 'wrap') && CSS.supports('column-height', '100px');
const TWO_PAGES_MIN_WIDTH = 1040;
const ONE_PAGE_MIN_WIDTH = 620;
const PAGE_GAP = 24;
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
  const [title, setTitle] = React.useState(isUntitled(doc.title) ? '' : doc.title);
  const [noTitle, setNoTitle] = React.useState(!!doc.noTitle);
  const [state, setState] = React.useState<SaveState>('saved');
  const [conflictDoc, setConflictDoc] = React.useState<Doc | null>(null);
  const [counts, setCounts] = React.useState({ words: doc.words, chars: 0, empty: false });
  const [active, setActive] = React.useState<{ marks: Record<string, boolean>; block: BlockKind | null; inNote?: boolean }>({ marks: {}, block: null });

  // Footnote texts by label. One whose mark was deleted stays here, so Undo brings it back whole.
  const notesRef = React.useRef(new Map<string, string>());
  // The labels in the order their marks appear, which gives each footnote its number.
  const [noteLabels, setNoteLabels] = React.useState<string[]>([]);
  const [, redrawNotes] = React.useReducer((n: number) => n + 1, 0);

  // What the server has: the editor saves only when the content differs, and sends the version
  // it started from so an edit made meanwhile on another device is never silently overwritten.
  const savedRef = React.useRef({ title: doc.title, noTitle: !!doc.noTitle, body: doc.body, updated: doc.updated });
  const titleRef = React.useRef(title);
  titleRef.current = title;
  const noTitleRef = React.useRef(noTitle);
  const titleInputRef = React.useRef<HTMLInputElement | null>(null);
  const nameNow = () => titleRef.current.trim() || (isUntitled(savedRef.current.title) ? savedRef.current.title : t(lang, 'untitledDoc'));
  const isSaved = (body: string) =>
    body === savedRef.current.body && nameNow() === savedRef.current.title && noTitleRef.current === savedRef.current.noTitle;
  const timerRef = React.useRef<number | null>(null);
  const savingRef = React.useRef<Promise<void> | null>(null);
  const conflictRef = React.useRef(false);
  const toldRef = React.useRef(false); // that a closed doc is not saved yet

  const refreshCounts = React.useCallback(() => {
    const text = editorRef.current?.innerText || '';
    const empty = !text.trim() && !editorRef.current?.querySelector('img, hr, table, ul, ol, pre, blockquote, h1, h2, h3');
    setCounts({ words: countWords(text), chars: text.replace(/\n/g, '').length, empty });
  }, []);

  /** Renumbers the footnotes after a change, and keeps each text with its mark for copying to another doc. */
  const refreshNotes = React.useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const labels = numberFootnotes(el);
    el.querySelectorAll<HTMLElement>('sup.doc-fnref').forEach((mark) => {
      const label = mark.dataset.fn || '';
      if (!notesRef.current.has(label)) notesRef.current.set(label, mark.dataset.note || '');
      const text = notesRef.current.get(label)!;
      if (mark.dataset.note !== text) mark.dataset.note = text;
      if (mark.dataset.doc !== doc.id) mark.dataset.doc = doc.id;
      if (mark.title !== text) mark.title = text;
    });
    setNoteLabels((old) => (old.join('\n') === labels.join('\n') ? old : labels));
  }, [doc.id]);

  const showBody = (md: string) => {
    const { body, notes } = splitFootnotes(md);
    notesRef.current = notes;
    if (editorRef.current) editorRef.current.innerHTML = markdownToHtml(body, notes);
    refreshNotes();
    redrawNotes();
    refreshCounts();
  };

  React.useEffect(() => {
    if (!editorRef.current) return;
    showBody(doc.body);
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
      document.execCommand('styleWithCSS', false, 'false');
    } catch { /* older browsers ignore these */ }
    // The parent remounts this editor (key = doc id) for every doc, so this runs once per doc.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The text when the editor closed with changes to save. React clears editorRef before that save can read it.
  const closedBodyRef = React.useRef<string | null>(null);
  const currentBody = () => (editorRef.current
    ? joinFootnotes(htmlToMarkdown(editorRef.current), notesRef.current)
    : closedBodyRef.current ?? savedRef.current.body);
  React.useLayoutEffect(() => () => {
    // Not for a doc that was only read: its Markdown may be written in another way, and must stay as it is.
    if (timerRef.current || savingRef.current) closedBodyRef.current = currentBody();
  }, []);

  /** The doc was changed or deleted elsewhere, and this editor is closed, so nobody can choose: keep both. */
  const saveAsCopy = async (title: string, folder: string, body: string): Promise<boolean> => {
    try {
      onSaved((await api.createDoc({ title: `${title} (2)`, folder, body })).doc);
      onToast(fill(t(lang, 'docConflictCopy'), { title }));
      return true;
    } catch {
      return false;
    }
  };

  const save = React.useCallback(async (force = false): Promise<void> => {
    if (trashed || conflictRef.current) return;
    if (timerRef.current) { window.clearTimeout(timerRef.current); timerRef.current = null; }
    while (savingRef.current) await savingRef.current;
    if (conflictRef.current) return;
    const body = currentBody();
    const sent = { title: nameNow(), noTitle: noTitleRef.current };
    if (!force && isSaved(body)) {
      setState('saved');
      return;
    }
    setState('saving');
    const run = (async () => {
      const done = (saved: Doc) => {
        savedRef.current = { title: saved.title, noTitle: !!saved.noTitle, body, updated: saved.updated };
        onSaved(saved);
        const stillSame = currentBody() === body && nameNow() === sent.title && noTitleRef.current === sent.noTitle;
        setState(stillSame ? 'saved' : 'dirty');
        if (!stillSame) schedule();
      };
      try {
        done((await api.saveDoc(doc.id, { ...sent, body, expectedUpdated: savedRef.current.updated })).doc);
      } catch (err) {
        const theirs = err instanceof ApiError && err.status === 409 ? err.data?.doc as Doc | undefined : undefined;
        if (theirs && theirs.title === sent.title && !!theirs.noTitle === sent.noTitle && sameText(theirs.body, body)) {
          // This text did arrive before; only the reply was lost.
          done(theirs);
        } else if (theirs && editorRef.current) {
          conflictRef.current = true;
          setConflictDoc(theirs);
          setState('conflict');
        } else if (!editorRef.current && err instanceof ApiError && (theirs || err.status === 404)
          && await saveAsCopy(sent.title, theirs?.folder || '', body)) {
          conflictRef.current = true; // Nothing is left to save here.
        } else {
          if (!editorRef.current && !toldRef.current) onToast(t(lang, 'docSaveFailed'));
          toldRef.current = !editorRef.current;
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
      if (isSaved(body)) return;
      try {
        void fetch(`/api/docs/${encodeURIComponent(doc.id)}`, {
          method: 'PATCH',
          keepalive: true,
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: nameNow(), noTitle: noTitleRef.current, body, expectedUpdated: savedRef.current.updated }),
        }).catch(() => {});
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
  /** The text a node is in: the doc itself or one of its footnotes. */
  const textOf = (node: Node | null | undefined): HTMLElement | null => {
    if (!node || !pageRef.current?.contains(node)) return null;
    if (editorRef.current?.contains(node)) return editorRef.current;
    return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('.doc-note-text') || null;
  };
  const pageRef = React.useRef<HTMLElement | null>(null);
  const restoreSelection = () => {
    const range = lastRangeRef.current;
    const el = textOf(range?.startContainer) || editorRef.current;
    if (!el) return;
    el.focus();
    const sel = document.getSelection();
    if (range && sel && el.contains(range.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
  };

  /** Takes the title off the page, or puts it back. The doc keeps its name in the list. */
  const showTitle = (show: boolean) => {
    noTitleRef.current = !show;
    setNoTitle(!show);
    schedule();
    const el = editorRef.current;
    if (show) window.setTimeout(() => titleInputRef.current?.focus());
    else if (el) {
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el.firstElementChild || el);
      range.collapse(true);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
    }
  };

  const caretToEnd = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    placeCaretIn((el.lastElementChild as HTMLElement | null)?.tagName === 'P' ? el.lastElementChild as HTMLElement : el);
  };

  const updateActive = React.useCallback(() => {
    const sel = document.getSelection();
    const el = textOf(sel?.anchorNode);
    if (!el || !sel) return;
    if (sel.rangeCount) lastRangeRef.current = sel.getRangeAt(0).cloneRange();
    const marks: Record<string, boolean> = {};
    for (const cmd of ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList']) {
      try { marks[cmd] = document.queryCommandState(cmd); } catch { marks[cmd] = false; }
    }
    const inNote = el !== editorRef.current;
    const block = inNote ? null : closestBlock(sel.anchorNode, el);
    let kind: BlockKind | null = null;
    if (block) {
      const tag = block.tagName.toLowerCase();
      kind = tag === 'li' ? 'li' : tag === 'div' ? 'p' : (['p', 'h1', 'h2', 'h3', 'blockquote', 'pre'].includes(tag) ? tag as BlockKind : 'p');
      if (block.closest('blockquote') && kind === 'p') kind = 'blockquote';
      marks.checklist = !!block.closest('li[data-task="true"]');
    }
    setActive({ marks, block: kind, inNote });
  }, []);

  React.useEffect(() => {
    document.addEventListener('selectionchange', updateActive);
    return () => document.removeEventListener('selectionchange', updateActive);
  }, [updateActive]);

  /** Keeps writing where the caret is: in a footnote, or else in the doc. */
  const focusText = () => {
    if (!textOf(document.activeElement)) editorRef.current?.focus();
  };

  const afterCommand = () => {
    focusText();
    refreshNotes();
    refreshCounts();
    updateActive();
    schedule();
  };

  const run = (command: string, value?: string) => {
    focusText();
    exec(command, value);
    afterCommand();
  };

  /** Starts or ends a list. Headings and code become plain text first: the browser would put the list inside them. */
  const toggleList = (command: 'insertUnorderedList' | 'insertOrderedList') => {
    focusText();
    const sel = document.getSelection();
    const styled = Array.from(editorRef.current?.querySelectorAll('h1, h2, h3, h4, h5, h6, pre:not(.doc-raw)') || []);
    if (sel && styled.some((block) => sel.containsNode(block, true))) exec('formatBlock', '<p>');
    run(command);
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

  /** Adds a footnote at the caret and puts the caret in its text. */
  const insertFootnote = () => {
    const el = editorRef.current;
    if (!el || trashed) return;
    if (textOf(document.getSelection()?.anchorNode) !== el) {
      if (textOf(lastRangeRef.current?.startContainer) === el) restoreSelection();
      else caretToEnd();
    }
    const sel = document.getSelection();
    if (!sel?.rangeCount) return;
    sel.collapseToEnd();
    // Code keeps its text as it is, so the mark goes after it.
    const code = sel.anchorNode?.parentElement?.closest<HTMLElement>('pre, code');
    if (code && el.contains(code)) {
      const outer = code.closest<HTMLElement>('pre');
      if (outer) {
        const p = document.createElement('p');
        p.innerHTML = '<br>';
        outer.after(p);
        placeCaretIn(p, false);
      } else sel.collapse(code.parentNode, Array.from(code.parentNode!.childNodes).indexOf(code) + 1);
    }
    const text = el.textContent || '';
    let n = 1;
    while (notesRef.current.has(String(n)) || text.includes(`[^${n}]`)) n++;
    const label = String(n);
    const paragraph = sel.anchorNode?.parentElement?.closest('p');
    exec('insertHTML', footnoteMark(label));
    let mark = markOf(label)[0];
    if (mark && paragraph && el.contains(paragraph) && !paragraph.contains(mark)) {
      // At the end of a quote Chrome puts the mark below the text. With a character after the caret it stays in the line.
      exec('undo');
      exec('insertText', '\ufeff');
      sel.modify('move', 'backward', 'character');
      exec('insertHTML', footnoteMark(label).slice(0, -1));
      mark = markOf(label)[0];
    }
    if (!mark) return; // a table, for example, cannot be written in
    notesRef.current.set(label, '');
    refreshNotes();
    refreshCounts();
    schedule();
    setNoteToFocus(label);
  };

  const markOf = (label: string) => Array.from(editorRef.current?.querySelectorAll<HTMLElement>('sup.doc-fnref') || []).filter((m) => m.dataset.fn === label);

  const [noteToFocus, setNoteToFocus] = React.useState<string | null>(null);
  const goToNote = (label: string) => {
    const field = Array.from(pageRef.current?.querySelectorAll<HTMLElement>('.doc-note') || []).find((n) => n.dataset.fn === label)?.querySelector<HTMLElement>('.doc-note-text');
    if (!field) return;
    field.focus({ preventScroll: true });
    placeCaretIn(field);
    field.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  React.useEffect(() => {
    if (!noteToFocus) return;
    layoutRef.current();
    goToNote(noteToFocus);
    setNoteToFocus(null);
  }, [noteToFocus]);

  /** From a footnote to its mark in the text. */
  const backToText = React.useCallback((label: string) => {
    const mark = markOf(label)[0];
    const sel = document.getSelection();
    if (!mark || !sel) return;
    editorRef.current?.focus({ preventScroll: true });
    const range = document.createRange();
    const after = afterFootnoteMark(mark);
    if (after) range.setStart(after, 1);
    else range.setStartAfter(mark);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    mark.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);

  /** Deletes the marks of a footnote, and with them the footnote. Undo brings both back. */
  const removeNote = (label: string) => {
    editorRef.current?.focus({ preventScroll: true });
    markOf(label).forEach((mark) => {
      const range = document.createRange();
      range.selectNode(mark);
      const after = afterFootnoteMark(mark);
      if (after) range.setEnd(after, 1);
      const sel = document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      exec('delete');
    });
    afterCommand();
  };

  const setNoteText = (label: string, text: string) => {
    notesRef.current.set(label, text);
    refreshNotes();
    updateActive();
    schedule();
    requestLayout();
  };
  // The footnotes are not drawn again on every key, so they get functions that never change.
  const noteActions = React.useRef({ setNoteText, removeNote });
  noteActions.current = { setNoteText, removeNote };
  const onNoteText = React.useCallback((label: string, text: string) => noteActions.current.setNoteText(label, text), []);
  const onNoteRemove = React.useCallback((label: string) => noteActions.current.removeNote(label), []);
  const onNoteLeave = React.useCallback(() => void saveRef.current(), []);

  /** False when the words could not go into the doc, so the caller can keep the recording. */
  const insertSpoken = (spoken: string): boolean => {
    const el = textOf(document.activeElement) || editorRef.current;
    if (!el || conflictRef.current) return false;
    const selection = window.getSelection();
    if (!selection?.anchorNode || !el.contains(selection.anchorNode)) {
      el.focus();
      selection?.selectAllChildren(el);
      selection?.collapseToEnd();
    } else if (document.activeElement !== el) el.focus();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const upTo = document.createRange();
    if (range) {
      upTo.setStart(closestBlock(range.startContainer, el) || el, 0);
      upTo.setEnd(range.startContainer, range.startOffset);
    }
    const previous = upTo.toString().slice(-1);
    const before = el.innerHTML;
    exec('insertText', (previous && !/\s/.test(previous) ? ' ' : '') + spoken.trim());
    return el.innerHTML !== before;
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

  /** A pasted footnote mark: moved within this doc it keeps its footnote, from another doc it brings a copy. */
  const adoptMark = (mark: HTMLElement): string => {
    const { fn = '', doc: from, note = '' } = mark.dataset;
    if (from === doc.id && notesRef.current.has(fn)) return fn;
    if (!from) return '';
    let n = 1;
    while (notesRef.current.has(String(n))) n++;
    notesRef.current.set(String(n), note);
    return String(n);
  };

  const insertPasted = (html: string, text: string) => {
    if (textOf(document.getSelection()?.anchorNode) !== editorRef.current) {
      exec('insertText', text.trim().replace(/\s*\n\s*/g, ' '));
      return;
    }
    if (html) exec('insertHTML', sanitizePastedHtml(html, notesRef.current, adoptMark));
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
    const text = (block.textContent || '').replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ');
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
      if (e.inputType === 'deleteContentBackward') {
        // The hidden character after a footnote mark goes together with the mark.
        const sel = document.getSelection();
        const node = sel?.anchorNode;
        const mark = footnoteMarkBefore(node);
        if (sel?.isCollapsed && node && mark && sel.anchorOffset === 1) {
          e.preventDefault();
          const range = document.createRange();
          range.setStartBefore(mark);
          range.setEnd(node, 1);
          sel.removeAllRanges();
          sel.addRange(range);
          exec('delete');
        }
        return;
      }
      if (e.inputType !== 'insertParagraph') return;
      const block = currentBlock();
      if (!block) return;
      const text = (block.textContent || '').replace(/[\u200b\ufeff]/g, '').trim();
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
    if ((e.ctrlKey || e.metaKey) && !e.altKey && keyLetter(e) === 's') {
      e.preventDefault();
      void save();
      return;
    }
    // Ctrl+Alt+F, as in Word. AltGr is left alone: it types letters on some keyboards.
    if (e.ctrlKey && e.altKey && e.code === 'KeyF' && !e.getModifierState('AltGraph')) {
      e.preventDefault();
      insertFootnote();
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
    const note = target.closest<HTMLElement>('.doc-fnref')?.dataset.fn;
    if (note) {
      e.preventDefault();
      goToNote(note);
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
    showBody(conflictDoc.body);
    setTitle(isUntitled(conflictDoc.title) ? '' : conflictDoc.title);
    noTitleRef.current = !!conflictDoc.noTitle;
    setNoTitle(noTitleRef.current);
    savedRef.current = { title: conflictDoc.title, noTitle: noTitleRef.current, body: conflictDoc.body, updated: conflictDoc.updated };
    conflictRef.current = false;
    setConflictDoc(null);
    setState('saved');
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

  // Separate pages, two side by side when the window has room for them, or one wide page.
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
  const [prefs, setPrefs] = React.useState(readDocPrefs);
  const changePrefs = (patch: Partial<DocPrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    writeDocPrefs(next);
  };
  const roomForPage = PAGES_SUPPORTED && scrollWidth >= ONE_PAGE_MIN_WIDTH;
  const roomForTwo = PAGES_SUPPORTED && scrollWidth >= TWO_PAGES_MIN_WIDTH;
  const twoPages = roomForTwo && prefs.layout === 'two';
  const paged = roomForPage && prefs.layout !== 'wide';
  const box = React.useMemo<PageBox | null>(() => {
    if (!paged) return null;
    // 24px on each side and 24px between the pages. Whole pixels, so the pages do not drift apart.
    const cols = twoPages ? 2 : 1;
    const width = Math.min(PAGE_MAX_WIDTH, Math.floor((scrollWidth - 48 - PAGE_GAP * (cols - 1)) / cols));
    return { cols, width, height: Math.round(width * A4_RATIO), margin: Math.round(width * 0.1), gap: PAGE_GAP };
  }, [paged, twoPages, scrollWidth]);
  const pageStyle = {
    '--doc-scale': prefs.size / NORMAL_SIZE,
    '--doc-font': DOC_FONTS[prefs.font],
    ...(box && { '--page-cols': box.cols, '--page-w': `${box.width}px`, '--page-h': `${box.height}px`, '--page-margin': `${box.margin}px`, '--page-gap': `${box.gap}px` }),
  } as React.CSSProperties;
  const togglePages = () => changePrefs({ layout: twoPages ? 'wide' : 'two' });

  // Page numbers and footnotes follow the text: worked out again after each change, once per frame.
  const [pages, setPages] = React.useState(1);
  const layoutRef = React.useRef(() => {});
  layoutRef.current = () => {
    if (box && pageRef.current && editorRef.current) setPages(layoutPages(pageRef.current, editorRef.current, box));
  };
  const frameRef = React.useRef(0);
  const requestLayout = React.useCallback(() => {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => { frameRef.current = 0; layoutRef.current(); });
  }, []);
  React.useLayoutEffect(() => { layoutRef.current(); }, [box, noteLabels, prefs.size, prefs.font, noTitle]);
  React.useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    // Any change to the text, also through a menu or Undo, and pictures that finish loading.
    const changes = new MutationObserver(requestLayout);
    changes.observe(el, { childList: true, characterData: true, subtree: true });
    el.addEventListener('load', requestLayout, true);
    void document.fonts?.ready.then(requestLayout);
    return () => {
      changes.disconnect();
      el.removeEventListener('load', requestLayout, true);
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    };
  }, [requestLayout]);

  // Right-click on the page: the app's own menu, working on the text selected when it opened.
  const [menu, setMenu] = React.useState<{ x: number; y: number; field?: HTMLInputElement; selected: boolean; href: string; wiki: string; note?: string; inNote?: boolean } | null>(null);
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
      selected: !!sel && !sel.isCollapsed && !!textOf(sel.anchorNode),
      note: target.closest<HTMLElement>('.doc-fnref, .doc-note')?.dataset.fn,
      inNote: !!target.closest('.doc-note'),
      href: safeHref(target.closest('a')?.getAttribute('href') || '') || '',
      wiki: (target.closest('.doc-wikilink') as HTMLElement | null)?.dataset.target || '',
    });
  };
  const onText = (action: () => void) => () => {
    if (textOf(lastRangeRef.current?.startContainer)) restoreSelection();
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
    if (menu.note) {
      const label = menu.note;
      items.push(
        menu.inNote
          ? { key: 'back', label: t(lang, 'docFootnoteBack'), icon: <Superscript size={14} />, run: () => backToText(label) }
          : { key: 'note', label: t(lang, 'docFootnoteGo'), icon: <Superscript size={14} />, run: () => goToNote(label) },
        ...(trashed ? [] : [{ key: 'delNote', label: t(lang, 'docFootnoteDelete'), icon: <Trash2 size={14} />, danger: true, run: () => removeNote(label) }]),
        'sep',
      );
    }
    const copy: MenuEntry = { key: 'copy', label: t(lang, 'copySelection'), icon: <Copy size={14} />, disabled: !menu.selected, run: () => { if (!trashed) restoreSelection(); exec('copy'); } };
    const selectAll: MenuEntry = {
      key: 'all',
      label: t(lang, 'selectAllText'),
      icon: <TextSelect size={14} />,
      run: () => {
        const el = (menu.inNote && textOf(lastRangeRef.current?.startContainer)) || editorRef.current;
        el?.focus();
        if (el) document.getSelection()?.selectAllChildren(el);
      },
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
    );
    if (menu.inNote) {
      items.push(
        item('bold', t(lang, 'fmtBold'), <Bold size={14} />, () => run('bold')),
        item('italic', t(lang, 'fmtItalic'), <Italic size={14} />, () => run('italic')),
        item('link', t(lang, 'fmtLink'), <Link2 size={14} />, () => void insertLink()),
      );
      return items;
    }
    items.push(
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
          item('ul', t(lang, 'fmtBullets'), <List size={14} />, () => toggleList('insertUnorderedList')),
          item('ol', t(lang, 'fmtNumbers'), <ListOrdered size={14} />, () => toggleList('insertOrderedList')),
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
          item('footnote', t(lang, 'docFootnote'), <Superscript size={14} />, insertFootnote),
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
  const [openMenuName, setOpenMenuName] = React.useState<'export' | 'settings' | null>(null);
  /** On a phone: also show the tools that do not fit in the first row. */
  const [allTools, setAllTools] = React.useState(false);
  const exportOpen = openMenuName === 'export';
  const settingsOpen = openMenuName === 'settings';
  const [exporting, setExporting] = React.useState(false);
  const exportBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const settingsBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const popRef = React.useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = React.useState<{ top: number; right: number }>({ top: 0, right: 0 });

  React.useEffect(() => {
    if (!openMenuName) return;
    const close = (e: Event) => {
      const target = e.target as Node;
      if (e.type !== 'resize' && [popRef, exportBtnRef, settingsBtnRef].some((r) => r.current?.contains(target))) return;
      setOpenMenuName(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenMenuName(null); };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [openMenuName]);

  const toggleMenu = (name: 'export' | 'settings') => {
    const rect = (name === 'export' ? exportBtnRef : settingsBtnRef).current?.getBoundingClientRect();
    if (rect) setMenuPos({ top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) });
    setOpenMenuName((open) => (open === name ? null : name));
  };

  const exportAs = async (format: 'md' | 'txt' | 'docx' | 'html' | 'pdf') => {
    setOpenMenuName(null);
    const body = currentBody();
    const titleText = nameNow();
    const heading = noTitle ? '' : titleText;
    setExporting(true);
    try {
      if (format === 'md') downloadBlob(docToMarkdownFile(heading, body), fileNameFor(titleText, 'md'));
      else if (format === 'txt') downloadBlob(new Blob([docToPlainText(heading, body)], { type: 'text/plain;charset=utf-8' }), fileNameFor(titleText, 'txt'));
      else if (format === 'html') downloadBlob(await docToHtmlFile(titleText, body, lang, !noTitle), fileNameFor(titleText, 'html'));
      else if (format === 'docx') {
        await save();
        downloadBlob(await api.exportDocx(doc.id, { numbers: prefs.numbers, total: prefs.total ? '1' : '0', first: prefs.first ? '1' : '0', font: prefs.font, size: String(prefs.size) }), fileNameFor(titleText, 'docx'));
      } else {
        window.print();
      }
    } catch (err: any) {
      onToast(err?.message || t(lang, 'exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const notes = (onPages: boolean) => (
    <DocNotes
      labels={noteLabels} notes={notesRef.current} paged={onPages} readOnly={!!trashed} spelling={prefs.spelling} lang={lang}
      onText={onNoteText} onBack={backToText} onRemove={onNoteRemove} onLeave={onNoteLeave}
    />
  );

  const statusText =
    state === 'saving' ? t(lang, 'docSaving')
    : state === 'dirty' ? t(lang, 'docUnsaved')
    : state === 'error' ? t(lang, 'docSaveFailed')
    : state === 'conflict' ? t(lang, 'docConflictShort')
    : t(lang, 'docSaved');

  const updatedLabel = new Date(savedRef.current.updated).toLocaleString(localeOf(lang), { dateStyle: 'medium', timeStyle: 'short', ...clockCycle() });
  /** `block` marks what works on whole paragraphs, which a footnote does not have. `main` stays in view on a phone. */
  const tool = (label: string, icon: React.ReactNode, onClick: () => void, on = false, block = false, main = false) => (
    <button
      type="button"
      className={`doc-tool ${main ? 'main' : ''} ${on ? 'active' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={trashed || (block && active.inNote)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </button>
  );

  return (
    <div className="doc-editor">
      <div className={`doc-toolbar ${allTools ? 'all' : ''}`} role="toolbar" aria-label={t(lang, 'docFormatting')}>
        <div className="doc-tools">
        {tool(t(lang, 'fmtUndo'), <Undo2 size={15} />, () => run('undo'), false, false, true)}
        {tool(t(lang, 'fmtRedo'), <Redo2 size={15} />, () => run('redo'), false, false, true)}
        <span className="doc-tool-sep" />
        {tool(t(lang, 'fmtParagraph'), <Pilcrow size={15} />, () => setBlock('p'), active.block === 'p', true)}
        {tool(t(lang, 'fmtHeading1'), <Heading1 size={16} />, () => setBlock('h1'), active.block === 'h1', true)}
        {tool(t(lang, 'fmtHeading2'), <Heading2 size={16} />, () => setBlock('h2'), active.block === 'h2', true)}
        {tool(t(lang, 'fmtHeading3'), <Heading3 size={16} />, () => setBlock('h3'), active.block === 'h3', true)}
        <span className="doc-tool-sep" />
        {tool(t(lang, 'fmtBold'), <Bold size={15} />, () => run('bold'), active.marks.bold, false, true)}
        {tool(t(lang, 'fmtItalic'), <Italic size={15} />, () => run('italic'), active.marks.italic, false, true)}
        {tool(t(lang, 'fmtUnderline'), <Underline size={15} />, () => run('underline'), active.marks.underline)}
        {tool(t(lang, 'fmtStrike'), <Strikethrough size={15} />, () => run('strikeThrough'), active.marks.strikeThrough)}
        {tool(t(lang, 'fmtCode'), <Code size={15} />, insertInlineCode)}
        <span className="doc-tool-sep" />
        {tool(t(lang, 'fmtBullets'), <List size={15} />, () => toggleList('insertUnorderedList'), active.marks.insertUnorderedList && !active.marks.checklist, true, true)}
        {tool(t(lang, 'fmtNumbers'), <ListOrdered size={15} />, () => toggleList('insertOrderedList'), active.marks.insertOrderedList, true)}
        {tool(t(lang, 'fmtChecklist'), <CheckSquare size={15} />, toggleChecklist, active.marks.checklist, true, true)}
        <span className="doc-tool-sep" />
        {tool(t(lang, 'fmtQuote'), <Quote size={15} />, () => setBlock('blockquote'), active.block === 'blockquote', true)}
        {tool(t(lang, 'fmtCodeBlock'), <Code2 size={15} />, () => setBlock('pre'), active.block === 'pre', true)}
        {tool(t(lang, 'fmtDivider'), <Minus size={15} />, () => run('insertHorizontalRule'), false, true)}
        {tool(t(lang, 'fmtLink'), <Link2 size={15} />, () => void insertLink())}
        {tool(`${t(lang, 'docFootnote')} (Ctrl+Alt+F)`, <Superscript size={15} />, insertFootnote, false, true)}
        {tool(t(lang, 'fmtImage'), <ImagePlus size={15} />, () => imageInputRef.current?.click(), false, true)}
        {tool(t(lang, 'fmtClear'), <RemoveFormatting size={15} />, () => { run('removeFormat'); setBlock('p'); })}
        {!trashed && <MicButton className="doc-mic" onText={insertSpoken} keep />}
        </div>
        <button
          type="button"
          className={`doc-tool main doc-more ${allTools ? 'active' : ''}`}
          title={t(lang, 'more')}
          aria-label={t(lang, 'more')}
          aria-expanded={allTools}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { setOpenMenuName(null); setAllTools((open) => !open); }}
        >
          {allTools ? <ChevronUp size={17} /> : <Ellipsis size={17} />}
        </button>
        <div className="doc-actions">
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
        <button type="button" className="doc-tool doc-print" title={t(lang, 'dlPrint')} aria-label={t(lang, 'dlPrint')} onClick={() => window.print()}>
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
              className={`doc-tool named ${exportOpen ? 'active' : ''}`}
              title={t(lang, 'download')}
              aria-label={t(lang, 'download')}
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              disabled={exporting}
              onClick={() => toggleMenu('export')}
            >
              {exporting ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
              <span>{t(lang, 'download')}</span>
            </button>
            {exportOpen && (
              <div ref={popRef} className="doc-export-menu" role="menu" style={{ top: menuPos.top, right: menuPos.right }}>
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
                if (!editorRef.current || conflictRef.current || !isSaved(currentBody())) return;
                onTrash(doc.id);
              }}
            >
              <Trash2 size={15} />
            </button>
          </>
        )}
        <button
          ref={settingsBtnRef}
          type="button"
          className={`doc-tool doc-gear ${settingsOpen ? 'active' : ''}`}
          title={t(lang, 'docSettings')}
          aria-label={t(lang, 'docSettings')}
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          onClick={() => toggleMenu('settings')}
        >
          <Settings size={15} />
        </button>
        {settingsOpen && (
          <div ref={popRef} className="doc-settings" role="dialog" aria-label={t(lang, 'docSettings')} style={{ top: menuPos.top, right: menuPos.right }}>
            <DocSettings
              prefs={prefs} onChange={changePrefs} lang={lang} paged={paged} canPage={roomForPage}
              title={!noTitle} onTitle={trashed ? undefined : showTitle}
            />
          </div>
        )}
        </div>
      </div>

      {conflictDoc && (
        <div className="doc-conflict" role="alert">
          <span>{t(lang, 'docConflict')}</span>
          <button type="button" className="btn" onClick={loadLatest}>{t(lang, 'docLoadLatest')}</button>
          <button type="button" className="btn" onClick={keepMine}>{t(lang, 'docKeepMine')}</button>
        </div>
      )}
      {trashed && <div className="doc-trash-note">{t(lang, 'inTrashReadOnly')}</div>}

      <style>{printNumbersCss(prefs)}</style>
      <div ref={scrollRef} className={`doc-scroll ${paged ? 'paged' : ''}`}>
        <article
          ref={pageRef}
          className="doc-page"
          style={pageStyle}
          data-print-title={noTitle ? undefined : title.trim() || t(lang, 'untitledDoc')}
          onContextMenu={openMenu}
          onMouseDown={(e) => {
            // The empty part of a page continues the text, as in any word processor.
            if (e.button !== 0 || e.target !== e.currentTarget || trashed) return;
            e.preventDefault();
            caretToEnd();
          }}
        >
          {paged && notes(true)}
          {box && <PageNumbers pages={pages} box={box} prefs={prefs} />}
          {!noTitle && (
            <input
              ref={titleInputRef}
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
                } else if ((e.key === 'Backspace' || e.key === 'Delete') && !e.currentTarget.value && !e.repeat && !trashed) {
                  // One more press in the empty title removes it. The settings button brings it back.
                  e.preventDefault();
                  showTitle(false);
                }
              }}
            />
          )}
          <div
            ref={editorRef}
            className={`doc-body ${counts.empty ? 'is-empty' : ''}`}
            contentEditable={!trashed}
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label={t(lang, 'docBody')}
            data-placeholder={t(lang, 'docBodyPlaceholder')}
            spellCheck={prefs.spelling}
            onInput={() => {
              if (applyTypedShortcut() || applyTypedWikilink()) return;
              refreshNotes();
              refreshCounts();
              schedule();
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onDrop={onDrop}
            onClick={onEditorClick}
            onBlur={() => void save()}
          />
          {paged ? <PrintedNotes labels={noteLabels} notes={notesRef.current} /> : notes(false)}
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
