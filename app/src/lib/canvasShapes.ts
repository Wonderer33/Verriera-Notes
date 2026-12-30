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

/** The title for a copy: "Plan" becomes "Plan (2)", or the next number that is free. */
export function nextTitle(title: string, taken: string[]): string {
  const used = new Set(taken.map((x) => x.toLowerCase()));
  const base = title.replace(/ \(\d{1,2}\)$/, '');
  let n = 2;
  while (used.has(`${base} (${n})`.toLowerCase())) n++;
  return `${base} (${n})`;
}

/** The canvas whose file still has the name from this title: a link can hold the title from before a rename. */
export function byFirstTitle<T extends { id: string }>(canvases: T[], title: string): T | undefined {
  const slug = title.trim().toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return slug ? canvases.find((c) => c.id === slug) : undefined;
}
