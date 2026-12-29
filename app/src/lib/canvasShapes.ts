import type { CanvasNode } from '../types';

// As in room_zip.py. A colour such as url(https://...) would make the app contact that address.
const COLOUR = /^(#[0-9a-f]{3,8}|[a-z]{3,20}|(rgb|hsl)a?\([\d\s.,%/]+\))$/i;

/** The value when it is a plain colour. A canvas can come from someone else, so anything else is not used. */
export const safeColour = (value: unknown): string | undefined =>
  (typeof value === 'string' && COLOUR.test(value.trim()) ? value.trim() : undefined);

/** The shapes in the order a click finds them: the newest first, and frames last, because they are drawn behind the rest. */
export function frontFirst(nodes: CanvasNode[]): CanvasNode[] {
  const newest = [...nodes].reverse();
  return [...newest.filter((n) => n.type !== 'frame'), ...newest.filter((n) => n.type === 'frame')];
}
