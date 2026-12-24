// Formatting for the stream's text boxes: wraps the selection in Discord-style Markdown
// (**bold**, *italic*, __underline__, ~~strike~~, `code`, ||spoiler||) or changes whole
// lines (# / ## / ### to make text bigger, -# to make it smaller, > quote, lists).

import { keyLetter } from './keys';

export type InlineFormat = 'bold' | 'italic' | 'underline' | 'strike' | 'code' | 'spoiler';
export type LineFormat = 'bigger' | 'smaller' | 'quote' | 'bullet' | 'numbered';
export type TextFormat = InlineFormat | LineFormat;

/** Replace value[start, end) with text, then select [selStart, selEnd) of the new value. */
export interface TextEdit {
  start: number;
  end: number;
  text: string;
  selStart: number;
  selEnd: number;
}

const MARKERS: Record<InlineFormat, string> = {
  bold: '**',
  italic: '*',
  underline: '__',
  strike: '~~',
  code: '`',
  spoiler: '||',
};

const LINE_FORMATS = new Set<TextFormat>(['bigger', 'smaller', 'quote', 'bullet', 'numbered']);

// What starts a line and stays outside the markers: indentation, a task box, a bullet or
// number, a quote, a heading or small-text mark.
const LINE_PREFIX_RE = /^(\s*(?:[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d{1,9}[.)]\s+|>\s+|#{1,3}\s+|-#\s+)*)/;

function runOf(s: string, ch: string, fromEnd: boolean): number {
  let n = 0;
  if (fromEnd) for (let i = s.length - 1; i >= 0 && s[i] === ch; i--) n++;
  else for (let i = 0; i < s.length && s[i] === ch; i++) n++;
  return n;
}

/** Whether `before` ends with and `after` starts with the marker (stars are counted, so ** is not read as *). */
function hasMarkers(before: string, after: string, fmt: InlineFormat): boolean {
  const m = MARKERS[fmt];
  if (fmt === 'italic') {
    const a = runOf(before, '*', true);
    const b = runOf(after, '*', false);
    return (a === 1 || a === 3) && (b === 1 || b === 3);
  }
  if (fmt === 'bold') return runOf(before, '*', true) >= 2 && runOf(after, '*', false) >= 2;
  return before.endsWith(m) && after.startsWith(m);
}

/** Whether the text starts and ends with the marker. */
function wrapsItself(sel: string, fmt: InlineFormat): boolean {
  const m = MARKERS[fmt];
  if (sel.length < 2 * m.length || !sel.startsWith(m) || !sel.endsWith(m)) return false;
  if (fmt === 'italic' || fmt === 'bold') {
    const a = runOf(sel, '*', false);
    const b = runOf(sel, '*', true);
    if (a + b > sel.length) return false;
    return fmt === 'bold' ? a >= 2 && b >= 2 : (a === 1 || a === 3) && (b === 1 || b === 3);
  }
  return true;
}

function inlineEdit(value: string, s: number, e: number, fmt: InlineFormat): TextEdit {
  const m = MARKERS[fmt];
  const ml = m.length;
  // Leave out spaces at the edges of the selection (a double-click often takes the space after a word).
  if (e > s) {
    while (s < e && /\s/.test(value[s])) s++;
    while (e > s && /\s/.test(value[e - 1])) e--;
  }
  const sel = value.slice(s, e);

  // The markers are just outside the selection (or around the caret): take them away.
  if (s >= ml && hasMarkers(value.slice(0, s), value.slice(e), fmt)) {
    return { start: s - ml, end: e + ml, text: sel, selStart: s - ml, selEnd: e - ml };
  }
  // The selection includes its markers: take them away.
  if (!sel.includes('\n') && wrapsItself(sel, fmt)) {
    const inner = sel.slice(ml, -ml);
    return { start: s, end: e, text: inner, selStart: s, selEnd: s + inner.length };
  }
  if (s === e) {
    return { start: s, end: e, text: m + m, selStart: s + ml, selEnd: s + ml };
  }
  if (fmt === 'code' && sel.includes('\n')) {
    const text = '```\n' + sel + '\n```';
    return { start: s, end: e, text, selStart: s, selEnd: s + text.length };
  }
  if (!sel.includes('\n')) {
    // A whole line with a list mark or heading: keep the mark outside the markers.
    const lineStart = value.lastIndexOf('\n', s - 1) + 1;
    const prefix = (LINE_PREFIX_RE.exec(value.slice(lineStart, e)) || [''])[0];
    if (s === lineStart && prefix && prefix.length < sel.length) s += prefix.length;
    const inner = value.slice(s, e);
    return { start: s, end: e, text: m + inner + m, selStart: s + ml, selEnd: e + ml };
  }
  // Several lines: each line gets its own markers, since formatting stops at the end of a line.
  const text = sel
    .split('\n')
    .map((line) => {
      const prefix = (LINE_PREFIX_RE.exec(line) || [''])[0];
      const body = line.slice(prefix.length);
      const trimmed = body.trimEnd();
      if (!trimmed.trim()) return line;
      return prefix + m + trimmed + m + body.slice(trimmed.length);
    })
    .join('\n');
  return { start: s, end: e, text, selStart: s, selEnd: s + text.length };
}

// Text size of a line: -1 small (-#), 0 normal, 1..3 = ###, ##, #.
const SIZE_RE = /^(-#|#{1,3})\s+/;
const SIZE_PREFIX = ['-# ', '', '### ', '## ', '# '];

function sizeOf(line: string): number {
  const m = SIZE_RE.exec(line);
  if (!m) return 0;
  return m[1] === '-#' ? -1 : 4 - m[1].length;
}

function lineEdit(value: string, s: number, e: number, fmt: LineFormat): TextEdit {
  const lineStart = value.lastIndexOf('\n', s - 1) + 1;
  // A selection that ends right after a line break does not take in the next line.
  const lastCh = e > s && value[e - 1] === '\n' ? e - 1 : e;
  let lineEnd = value.indexOf('\n', lastCh);
  if (lineEnd < 0) lineEnd = value.length;
  const old = value.slice(lineStart, lineEnd);
  const lines = old.split('\n');
  const filled = lines.filter((l) => l.trim());
  const isTask = (l: string) => /^\s*[-*]\s+\[[ xX]\]/.test(l);

  let next: string[];
  if (fmt === 'bigger' || fmt === 'smaller') {
    next = lines.map((l) => {
      if (!l.trim()) return l;
      const size = sizeOf(l);
      const to = Math.max(-1, Math.min(3, size + (fmt === 'bigger' ? 1 : -1)));
      return SIZE_PREFIX[to + 1] + l.replace(SIZE_RE, '');
    });
  } else if (fmt === 'quote') {
    const all = filled.length > 0 && filled.every((l) => /^>\s?/.test(l));
    next = lines.map((l) => (!l.trim() ? l : all ? l.replace(/^>\s?/, '') : '> ' + l));
  } else if (fmt === 'bullet') {
    const isBullet = (l: string) => /^\s*[-*]\s+(?!\[[ xX]\])/.test(l);
    const listed = filled.filter((l) => !isTask(l));
    const all = listed.length > 0 && listed.every(isBullet);
    next = lines.map((l) =>
      !l.trim() || isTask(l) ? l : all ? l.replace(/^(\s*)[-*]\s+/, '$1') : isBullet(l) ? l : '- ' + l.replace(/^\s*\d{1,9}[.)]\s+/, ''));
  } else {
    const listed = filled.filter((l) => !isTask(l));
    const all = listed.length > 0 && listed.every((l) => /^\s*\d{1,9}[.)]\s+/.test(l));
    let n = 0;
    next = lines.map((l) =>
      !l.trim() || isTask(l) ? l : all ? l.replace(/^(\s*)\d{1,9}[.)]\s+/, '$1') : `${++n}. ` + l.replace(/^\s*[-*]\s+(?!\[[ xX]\])/, ''));
  }
  // An empty line gets the mark too, so a list or heading can be started before typing.
  if (!filled.length && lines.length === 1) {
    const mark = { bigger: '### ', smaller: '-# ', quote: '> ', bullet: '- ', numbered: '1. ' }[fmt];
    next = [mark + lines[0]];
  }
  const text = next.join('\n');
  if (lines.length === 1) {
    const delta = text.length - old.length;
    // Keep the caret where it was in the words, after any mark that was added or taken away.
    const fromEndS = lineEnd - s;
    const fromEndE = lineEnd - e;
    const newEnd = lineStart + text.length;
    const prefixLen = text.length - text.replace(/^(-#|#{1,3}|>|[-*]|\d{1,9}[.)])\s+/, '').length;
    const clamp = (p: number) => Math.max(lineStart + prefixLen, Math.min(newEnd, p));
    return {
      start: lineStart,
      end: lineEnd,
      text,
      selStart: clamp(delta === 0 ? s : newEnd - fromEndS),
      selEnd: clamp(delta === 0 ? e : newEnd - fromEndE),
    };
  }
  return { start: lineStart, end: lineEnd, text, selStart: lineStart, selEnd: lineStart + text.length };
}

export function formatEdit(value: string, selStart: number, selEnd: number, fmt: TextFormat): TextEdit {
  const s = Math.min(selStart, selEnd);
  const e = Math.max(selStart, selEnd);
  return LINE_FORMATS.has(fmt) ? lineEdit(value, s, e, fmt as LineFormat) : inlineEdit(value, s, e, fmt as InlineFormat);
}

/**
 * Apply a format to a text box. Goes through the browser's own typing so Ctrl+Z undoes it,
 * and falls back to setting the value when that is not available.
 */
export function applyFormat(ta: HTMLTextAreaElement, fmt: TextFormat, setValue: (value: string) => void): void {
  if (ta.readOnly || ta.disabled) return;
  const value = ta.value;
  const edit = formatEdit(value, ta.selectionStart, ta.selectionEnd, fmt);
  const expected = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
  ta.focus();
  ta.setSelectionRange(edit.start, edit.end);
  let done = false;
  try {
    done = edit.text
      ? document.execCommand('insertText', false, edit.text)
      : edit.start === edit.end || document.execCommand('delete');
  } catch {
    done = false;
  }
  if (done && ta.value === expected) {
    ta.setSelectionRange(edit.selStart, edit.selEnd);
    return;
  }
  setValue(expected);
  requestAnimationFrame(() => {
    ta.focus();
    ta.setSelectionRange(edit.selStart, edit.selEnd);
  });
}

/** The format for a keyboard shortcut (Ctrl+B, Ctrl+I, …), or null. */
export function formatForKey(e: { key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): TextFormat | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (!e.shiftKey) {
    switch (keyLetter(e)) {
      case 'b': return 'bold';
      case 'i': return 'italic';
      case 'u': return 'underline';
      case 'e': return 'code';
      default: return null;
    }
  }
  // The physical key first (any keyboard layout), then the character it typed.
  const byCode: Record<string, TextFormat> = {
    KeyX: 'strike', Period: 'bigger', Comma: 'smaller', Digit7: 'numbered', Digit8: 'bullet', Digit9: 'quote',
  };
  const byKey: Record<string, TextFormat> = {
    x: 'strike', '.': 'bigger', '>': 'bigger', ',': 'smaller', '<': 'smaller',
    '7': 'numbered', '&': 'numbered', '8': 'bullet', '*': 'bullet', '9': 'quote', '(': 'quote',
  };
  return byCode[e.code] || byKey[e.key.toLowerCase()] || null;
}

/**
 * Stream text as plain Markdown for Docs and the calendar: __underline__ becomes <u>, and
 * the Discord-only spoiler and small-text marks are dropped. Code is left as it is.
 */
export function streamToDocMarkdown(text: string): string {
  let inFence = false;
  return text
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line
        .replace(/^(\s*)-#\s+/, '$1')
        .split(/(`[^`]+`)/)
        .map((part, i) =>
          i % 2
            ? part
            : part
                .replace(/(^|[^\w])__(?=\S)(.*?\S)__(?!\w)/g, '$1<u>$2</u>')
                .replace(/\|\|(?=\S)(.*?\S)\|\|/g, '$1'))
        .join('');
    })
    .join('\n');
}
