/** The letter of a shortcut. On a Cyrillic layout it is the Latin letter on that key, so Ctrl+S works there too. */
export function keyLetter(e: { key: string; code: string }): string {
  const key = e.key.toLowerCase();
  if (!/^[\u0400-\u04ff]$/.test(key)) return key;
  return /^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase() || key;
}

const TEXT = '.md-body, .transcript-text, .transcript-note, .conflict-server-preview, .hm-hl-quote, .rl-body, .ai-text';
const FIELD = 'textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"])';

/** Ctrl+A outside a typing field selects the text of the box you clicked or selected in, never the whole app. */
export function selectBoxText(e: KeyboardEvent): void {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || keyLetter(e) !== 'a') return;
  const target = e.target as HTMLElement | null;
  if (target?.isContentEditable || target?.closest?.(FIELD)) return;
  e.preventDefault();
  const selection = document.getSelection();
  const node = selection?.anchorNode;
  const at = node instanceof Element ? node : node?.parentElement;
  const card = at?.closest('.memo-card');
  const box = at?.closest(TEXT) || card?.querySelector(TEXT) || card || at?.closest('.hm-card, .modal-body');
  if (box) selection!.selectAllChildren(box);
}
