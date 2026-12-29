import type { CanvasNode } from '../types';
import { DOC_FONTS, type DocFont } from './docPages';

export type TextAlign = 'left' | 'center' | 'right';

const DEFAULT_FONT = 'Inter, "Segoe UI", sans-serif';
export const DEFAULT_LINES = 1.3;

/** Plain text was always drawn bolder than the text in a shape. */
export const isBold = (n: CanvasNode): boolean => n.bold ?? n.type === 'text';
export const textAlignOf = (n: CanvasNode): TextAlign => (n.align === 'left' || n.align === 'right' ? n.align : 'center');
export const textFontOf = (n: CanvasNode): DocFont =>
  (n.font && Object.prototype.hasOwnProperty.call(DOC_FONTS, n.font) ? n.font as DocFont : 'sans');

/** How the text of a shape looks, the same on the canvas and while it is typed. Spacing is in em, so it grows with the text. */
export function canvasTextStyle(n: CanvasNode) {
  const font = textFontOf(n);
  return {
    // A picture of the canvas does not know the app's own font setting, so the default is spelled out.
    fontFamily: font === 'sans' ? DEFAULT_FONT : DOC_FONTS[font],
    fontWeight: n.bold ? 700 : n.bold === undefined && n.type === 'text' ? 650 : n.bold === undefined ? 500 : 400,
    fontStyle: n.italic ? 'italic' : 'normal',
    textDecoration: n.underline ? 'underline' : 'none',
    textAlign: textAlignOf(n),
    letterSpacing: n.letterSpacing ? `${n.letterSpacing}em` : 'normal',
    wordSpacing: n.wordSpacing ? `${n.wordSpacing}em` : 'normal',
    lineHeight: n.lineHeight || DEFAULT_LINES,
  };
}

/** One press of a − or + button, kept inside the limits and free of 0.30000000000000004. */
export function stepped(value: number, by: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round((value + by) * 100) / 100));
}
