// Separate pages in Docs: the user's page settings, and the layout that puts each footnote at the
// bottom of the page it belongs to, like in Word.

export type PageLayout = 'two' | 'one' | 'wide';
export type NumberPlace = 'bottom-center' | 'bottom-left' | 'bottom-right' | 'top-center' | 'top-left' | 'top-right' | 'none';

export interface DocPrefs {
  layout: PageLayout;
  numbers: NumberPlace;
  /** Show "2 / 5" instead of "2". */
  total: boolean;
  /** Number the first page too. */
  first: boolean;
  /** In points, as printed. */
  size: number;
  font: DocFont;
  spelling: boolean;
}

export const NUMBER_PLACES: NumberPlace[] = ['bottom-center', 'bottom-left', 'bottom-right', 'top-center', 'top-left', 'top-right', 'none'];
/** Fonts that come with Windows and also have Cyrillic letters; `sans` is the app's own font. docx_io.py has the same list. */
export const DOC_FONTS = {
  sans: 'var(--font-sans)',
  serif: "Georgia, 'Iowan Old Style', 'Times New Roman', serif",
  Arial: 'Arial, Helvetica, sans-serif',
  Calibri: 'Calibri, Carlito, sans-serif',
  Verdana: 'Verdana, sans-serif',
  'Times New Roman': "'Times New Roman', Times, serif",
  'Courier New': "'Courier New', Courier, monospace",
};
export type DocFont = keyof typeof DOC_FONTS;
export const TEXT_SIZES = [9, 10, 11, 12, 13, 14, 16, 18];
export const NORMAL_SIZE = 11;
/** The sizes had names before. */
const OLD_SIZES: Record<string, number> = { small: 10, normal: 11, large: 13 };
const DEFAULTS: DocPrefs = { layout: 'two', numbers: 'bottom-center', total: false, first: true, size: NORMAL_SIZE, font: 'sans', spelling: true };
const PREFS_KEY = 'atrium.docsPage';
/** Before there were page settings, only the choice of two pages or one was kept. */
const OLD_LAYOUT_KEY = 'atrium.docsTwoPages';

const oneOf = <T,>(value: unknown, list: readonly T[], fallback: T): T => (list.includes(value as T) ? value as T : fallback);

export function readDocPrefs(): DocPrefs {
  let saved: Partial<DocPrefs> = {};
  let old: string | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {};
    old = localStorage.getItem(OLD_LAYOUT_KEY);
  } catch { /* the defaults */ }
  return {
    layout: oneOf<PageLayout>(saved.layout, ['two', 'one', 'wide'], old === '0' ? 'wide' : DEFAULTS.layout),
    numbers: oneOf(saved.numbers, NUMBER_PLACES, DEFAULTS.numbers),
    total: saved.total === true,
    first: saved.first !== false,
    size: oneOf(OLD_SIZES[saved.size as unknown as string] ?? saved.size, TEXT_SIZES, DEFAULTS.size),
    font: oneOf(saved.font, Object.keys(DOC_FONTS) as DocFont[], DEFAULTS.font),
    spelling: saved.spelling !== false,
  };
}

export function writeDocPrefs(prefs: DocPrefs): void {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* only this time */ }
}

/** Page numbers on paper and in a PDF, which the browser's print dialog adds in the margin. */
export function printNumbersCss(prefs: DocPrefs): string {
  if (prefs.numbers === 'none') return '';
  const box = `@${prefs.numbers}`;
  const text = prefs.total ? 'counter(page) " / " counter(pages)' : 'counter(page)';
  // Empty, not none: without a box the browser puts its own header or footer on that page.
  return `@page { ${box} { content: ${text}; font: 9pt sans-serif; color: #555; } }${prefs.first ? '' : ` @page :first { ${box} { content: ''; } }`}`;
}

/** Sizes of the pages on screen, in pixels. */
export interface PageBox {
  cols: number;
  width: number;
  height: number;
  margin: number;
  gap: number;
}

/** Space above the first footnote of a page, where the short line is drawn. */
const NOTE_LINE = 15;
/** Footnotes may fill this part of a page; the rest go on to the next one. */
const NOTE_PART = 0.6;

const last = <T,>(list: ArrayLike<T>): T | undefined => list[list.length - 1];

/** Where the text of the doc ends, or null when it cannot be measured. */
function endOf(body: HTMLElement): DOMRect | null {
  let node: Node = body;
  while (node.lastChild) node = node.lastChild;
  if (node instanceof Element) return last(node.getClientRects()) || null;
  const range = document.createRange();
  range.selectNodeContents(node);
  return last(range.getClientRects()) || (node.parentElement && last(node.parentElement.getClientRects())) || null;
}

/**
 * Moves every footnote to the bottom of the page its mark is on, and returns how many pages the doc has.
 *
 * The notes are floats in front of the text: an empty one with no width takes up the height above a
 * note, and the note itself fills the width below it, so the text of that page ends above the note.
 */
export function layoutPages(article: HTMLElement, body: HTMLElement, box: PageBox): number {
  const area = box.height - box.margin * 2;
  const limit = Math.floor(area * NOTE_PART);
  const pageAt = (rect: DOMRect): number => {
    const page = article.getBoundingClientRect();
    const zoom = page.width / (article.offsetWidth || page.width) || 1;
    const col = Math.floor((rect.left - page.left) / zoom / (box.width + box.gap));
    const row = Math.floor(((rect.top + rect.bottom) / 2 - page.top) / zoom / (box.height + box.gap));
    return Math.max(0, row) * box.cols + Math.max(0, Math.min(box.cols - 1, col));
  };

  const notes = Array.from(article.querySelectorAll<HTMLElement>('.doc-note.paged'));
  const spaces = notes.map((n) => n.previousElementSibling as HTMLElement);
  const marks = notes.map((n) => Array.from(body.querySelectorAll<HTMLElement>('sup.doc-fnref')).find((m) => m.dataset.fn === n.dataset.fn));
  notes.forEach((n) => { n.style.maxHeight = `${limit}px`; });
  const heights = notes.map((n) => n.offsetHeight - (n.classList.contains('first') ? NOTE_LINE : 0));
  const measure = () => marks.map((m) => (m ? pageAt(m.getBoundingClientRect()) : 0));

  let lastNotePage = -1;
  const place = (wanted: number[]) => {
    const pages: number[] = [];
    const used = new Map<number, number>();
    wanted.forEach((want, i) => {
      let page = Math.max(want, pages[i - 1] ?? 0);
      if (used.has(page) && used.get(page)! + heights[i] > limit) page++;
      used.set(page, (used.get(page) ?? NOTE_LINE) + heights[i]);
      pages.push(page);
    });
    notes.forEach((note, i) => {
      const before = pages[i - 1] ?? -1;
      const first = pages[i] !== before;
      const space = first ? (pages[i] - before) * area - used.get(pages[i])! : 0;
      note.classList.toggle('first', first);
      if (spaces[i].style.height !== `${space}px`) spaces[i].style.height = `${space}px`;
    });
    lastNotePage = last(pages) ?? -1;
  };

  if (notes.length) {
    // A note can push its own mark to the next page. After a few rounds a note only moves forward, so this ends.
    let want = measure();
    for (let round = 0; round < 12; round++) {
      place(want);
      const now = measure();
      const next = round < 4 ? now : want.map((p, i) => Math.max(p, now[i]));
      if (next.every((p, i) => p === want[i])) break;
      want = next;
    }
  }
  const end = endOf(body);
  return Math.max(end ? pageAt(end) : 0, lastNotePage) + 1;
}
