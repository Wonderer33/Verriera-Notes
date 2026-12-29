import type { CanvasNode, CanvasNodeType } from '../types';

/** Shapes travel as plain text, so they also go between windows, and an AI assistant can write them. */
const FORMAT = 'verriera-notes-shapes';
const TYPES: CanvasNodeType[] = ['rect', 'diamond', 'ellipse', 'text', 'frame', 'memo', 'arrow', 'line', 'pen', 'highlighter'];
const COLOUR = /^(#[0-9a-f]{3,8}|[a-z]{3,20}|(rgb|hsl)a?\([\d\s.,%/]+\))$/i;

export function shapesToText(nodes: CanvasNode[]): string {
  return JSON.stringify({ format: FORMAT, nodes });
}

function number(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined;
}
const place = (value: unknown) => number(value, -1e6, 1e6);
const string = (value: unknown) => (typeof value === 'string' ? value : undefined);
const colour = (value: unknown) => (typeof value === 'string' && COLOUR.test(value.trim()) ? value.trim() : undefined);

/**
 * The shapes in copied text, or null when it holds none. The text can come from anywhere, so only known
 * values are kept. Every shape gets a new id that starts with `prefix`, and arrows follow the new ids.
 */
export function shapesFromText(text: string, prefix: string): CanvasNode[] | null {
  // AI assistants put the shapes in a code block, sometimes with words around it.
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  let found: unknown;
  try {
    found = JSON.parse(json)?.nodes;
  } catch {
    return null;
  }
  if (!Array.isArray(found)) return null;

  const boxes = new Map<string, string>();
  const shapes: { raw: Record<string, unknown>; node: CanvasNode }[] = [];
  for (const raw of found) {
    if (!raw || typeof raw !== 'object' || !TYPES.includes(raw.type)) continue;
    const type: CanvasNodeType = raw.type;
    const node: CanvasNode = { id: `${prefix}_${shapes.length}`, type, x: place(raw.x) ?? 0, y: place(raw.y) ?? 0 };
    if (type === 'pen' || type === 'highlighter') {
      const pts = (Array.isArray(raw.pts) ? raw.pts : [])
        .map((p: unknown) => (Array.isArray(p) ? [place(p[0]), place(p[1])] : []))
        .filter((p: unknown[]) => p.length === 2 && p.every((v) => v !== undefined)) as [number, number][];
      if (!pts.length) continue;
      node.pts = pts;
    } else if (type === 'arrow' || type === 'line') {
      node.x2 = place(raw.x2);
      node.y2 = place(raw.y2);
    } else {
      node.w = number(raw.w, 10, 1e5);
      node.h = number(raw.h, 10, 1e5);
      if (typeof raw.id === 'string') boxes.set(raw.id, node.id);
    }
    Object.assign(node, {
      text: string(raw.text),
      label: string(raw.label),
      memoId: string(raw.memoId),
      stroke: colour(raw.stroke),
      fill: colour(raw.fill),
      strokeWidth: number(raw.strokeWidth, 0, 100),
      fontSize: number(raw.fontSize, 4, 400),
      opacity: number(raw.opacity, 0, 1),
      dashed: raw.dashed === true || undefined,
      textColor: colour(raw.textColor),
      font: string(raw.font),
      bold: typeof raw.bold === 'boolean' ? raw.bold : undefined,
      italic: raw.italic === true || undefined,
      underline: raw.underline === true || undefined,
      align: string(raw.align),
      letterSpacing: number(raw.letterSpacing, -0.1, 1),
      wordSpacing: number(raw.wordSpacing, -0.2, 3),
      lineHeight: number(raw.lineHeight, 0.8, 4),
    });
    shapes.push({ raw, node });
  }
  for (const { raw, node } of shapes) {
    if (node.type !== 'arrow' && node.type !== 'line') continue;
    node.fromId = boxes.get(raw.fromId as string);
    node.toId = boxes.get(raw.toId as string);
  }
  return shapes.length ? shapes.map((s) => s.node) : null;
}
