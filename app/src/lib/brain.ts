import type { Category, GraphData, GraphEdge, GraphNode } from '../types';

export const LOOKS = ['glow', 'clean', 'stars'] as const;
export type Look = typeof LOOKS[number];

/** What the map shows. Kept on this device. */
export type MapView = {
  entries: boolean; tags: boolean; dates: boolean;
  /** Show only what is connected to the selected item, this many steps away. 0 shows everything. */
  near: 0 | 1 | 2;
  spacing: number;
  look: Look;
};
export const DEFAULT_VIEW: MapView = { entries: true, tags: true, dates: false, near: 0, spacing: 100, look: 'glow' };

export function readView(raw: string | null): MapView {
  let v: Partial<MapView> = {};
  try { v = JSON.parse(raw || '{}') || {}; } catch { /* use the defaults */ }
  const flag = (key: 'entries' | 'tags' | 'dates') => typeof v[key] === 'boolean' ? v[key]! : DEFAULT_VIEW[key];
  return {
    entries: flag('entries'), tags: flag('tags'), dates: flag('dates'),
    near: v.near === 1 || v.near === 2 ? v.near : 0,
    spacing: typeof v.spacing === 'number' && v.spacing >= 60 && v.spacing <= 180 ? v.spacing : DEFAULT_VIEW.spacing,
    look: LOOKS.includes(v.look as Look) ? v.look as Look : DEFAULT_VIEW.look,
  };
}

const PALETTE = ['#e5a94c', '#34c98b', '#8b8cf8', '#f2789f', '#38bdf8', '#f08a5d', '#b4c94a', '#c084fc', '#2dd4bf', '#94a3b8'];

/** Each section keeps its own colour. A colour that is already taken gets the next free one, so sections stay apart. */
export function sectionColors(categories: Pick<Category, 'id' | 'color'>[]): Record<string, string> {
  const own = categories.map((c) => (c.color || '').toLowerCase());
  const used = new Set<string>();
  const out: Record<string, string> = {};
  categories.forEach((c, i) => {
    let color = own[i];
    if (!color || used.has(color)) {
      color = PALETTE.find((p) => !used.has(p) && !own.includes(p)) || PALETTE[i % PALETTE.length];
    }
    used.add(color);
    out[c.id] = color;
  });
  return out;
}

/** A link someone made, as opposed to where something is stored. */
export const isLink = (e: GraphEdge) => e.kind === 'wikilink' || e.kind === 'canvas';

/** Everything within the given number of steps, including the item itself. */
export function nearby(edges: GraphEdge[], id: string, steps: number): Set<string> {
  const seen = new Set([id]);
  let edge = [id];
  for (let i = 0; i < steps; i++) {
    const from = new Set(edge);
    edge = [];
    for (const e of edges) {
      for (const [a, b] of [[e.source, e.target], [e.target, e.source]]) {
        if (from.has(a) && !seen.has(b)) { seen.add(b); edge.push(b); }
      }
    }
  }
  return seen;
}

/** The part of the map that is shown, with a section and a clear label for every item. */
export function visibleGraph(graph: GraphData, view: MapView, selected: string | null): GraphData {
  let nodes = graph.nodes.filter((n) =>
    (view.entries || n.type !== 'memo') && (view.tags || n.type !== 'tag') && (view.dates || n.type !== 'daily'));
  const ids = new Set(nodes.map((n) => n.id));
  let edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  if (view.near && selected && ids.has(selected)) {
    const keep = nearby(edges, selected, view.near);
    nodes = nodes.filter((n) => keep.has(n.id));
    edges = edges.filter((e) => keep.has(e.source) && keep.has(e.target));
  }
  return { nodes, edges };
}

/** Section of every item: its room's section, or its own group for docs. */
export function sectionsOf(graph: GraphData): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of graph.nodes) if (n.type === 'section' && n.refId) out.set(n.id, n.refId);
  for (const n of graph.nodes) if (n.type === 'channel') out.set(n.id, n.group);
  for (const e of graph.edges) {
    if (e.kind !== 'contains' && e.kind !== 'memo') continue;
    const s = out.get(e.source);
    if (s) out.set(e.target, s);
  }
  return out;
}

/** Items connected by a link, in either direction. */
export function linkedTo(graph: GraphData, id: string): GraphNode[] {
  const ids = new Set(graph.edges.filter(isLink).flatMap((e) => e.source === id ? [e.target] : e.target === id ? [e.source] : []));
  return graph.nodes.filter((n) => ids.has(n.id));
}

/** What a section, room, tag or day holds, newest entries first. */
export function insideOf(graph: GraphData, id: string): GraphNode[] {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node || !['section', 'channel', 'tag', 'daily'].includes(node.type)) return [];
  const ids = new Set(graph.edges.filter((e) => !isLink(e))
    .flatMap((e) => e.source === id ? [e.target] : e.target === id ? [e.source] : []));
  const rows = graph.nodes.filter((n) => ids.has(n.id) && n.type !== 'section' && !(node.type !== 'section' && n.type === 'channel'));
  return [...rows.filter((n) => n.type !== 'memo'), ...rows.filter((n) => n.type === 'memo').reverse()];
}

/** The item a [[link]] points to. */
export function findTarget(graph: GraphData, target: string): GraphNode | undefined {
  const low = target.trim().toLowerCase();
  const named = graph.nodes.filter((n) => n.type !== 'tag' && n.type !== 'daily' && n.type !== 'section');
  return named.find((n) => n.refId?.toLowerCase() === low)
    || named.find((n) => n.type !== 'memo' && n.label.replace(/^#/, '').toLowerCase() === low);
}

// A line that holds only links: "[[a|A]] · [[b|B]]". Links that are part of a sentence are the user's own text.
const LINK = String.raw`\[\[[^\]]+\]\]`;
const LINK_LINE = new RegExp(`^${LINK}(?: · ${LINK})*$`);
const targetOf = (link: string) => link.slice(2, -2).split(/[|#]/)[0].trim().toLowerCase();

export function addLink(body: string, id: string, label: string): string {
  const name = label.replace(/^#/, '').replace(/[[\]|\s]+/g, ' ').trim().slice(0, 60);
  const link = name && name.toLowerCase() !== id.toLowerCase() ? `[[${id}|${name}]]` : `[[${id}]]`;
  const text = body.replace(/\s+$/, '');
  const last = text.split('\n').pop()!;
  if (LINK_LINE.test(last)) {
    return last.match(new RegExp(LINK, 'g'))!.some((l) => targetOf(l) === id.toLowerCase()) ? body : `${text} · ${link}`;
  }
  return text ? `${text}\n\n${link}` : link;
}

/** Removes a link made with Connect. Returns the text unchanged if the link is part of a sentence. */
export function removeLink(body: string, targets: string[]): string {
  const wanted = targets.map((x) => x.toLowerCase());
  const lines = body.split('\n');
  const next = lines.flatMap((line) => {
    if (!LINK_LINE.test(line.trim())) return [line];
    const links = line.match(new RegExp(LINK, 'g'))!;
    const keep = links.filter((l) => !wanted.includes(targetOf(l)));
    return keep.length === links.length ? [line] : keep.length ? [keep.join(' · ')] : [];
  });
  return next.length === lines.length && next.every((l, i) => l === lines[i]) ? body : next.join('\n').replace(/\s+$/, '');
}

/* ---------- Layout ---------- */

export type Dot = GraphNode & { section: string; tint: string; x: number; y: number; vx: number; vy: number };
export type Line = { a: Dot; b: Dot; kind: string; link: boolean };

export const dotRadius = (n: GraphNode) =>
  n.type === 'section' ? 15 : n.type === 'channel' ? 8 : n.type === 'memo' ? 4.5 + Math.min(3, (n.degree - 1) * 0.6) : n.type === 'tag' || n.type === 'daily' || n.type === 'concept' ? 5 : 6.5;

// A steady number from 0 to 1 for each id, so the map looks the same every time it opens.
function steady(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return ((h >>> 0) % 9973) / 9973;
}

export function placeDots(graph: GraphData, sections: Map<string, string>, colors: Record<string, string>, old: Map<string, Dot>): Dot[] {
  const hubs = graph.nodes.filter((n) => n.type === 'section');
  const angle = new Map(hubs.map((n, i) => [n.refId, (i / hubs.length) * Math.PI * 2 - Math.PI / 2]));
  const ring = hubs.length > 1 ? 110 + hubs.length * 26 : 0;
  return graph.nodes.map((n) => {
    const section = sections.get(n.id) || '';
    const was = old.get(n.id);
    const own = n.type === 'tag' || n.type === 'daily' || n.type === 'concept';
    const tint = (!own && colors[section]) || (own ? '' : n.color);
    if (was) return { ...n, section, tint, x: was.x, y: was.y, vx: 0, vy: 0 };
    const at = angle.get(section);
    const turn = steady(n.id) * Math.PI * 2;
    const far = n.type === 'section' ? 0 : n.type === 'channel' ? 55 : 95;
    return {
      ...n, section, tint, vx: 0, vy: 0,
      x: (at === undefined ? 0 : Math.cos(at) * ring) + Math.cos(turn) * far,
      y: (at === undefined ? 0 : Math.sin(at) * ring) + Math.sin(turn) * far,
    };
  });
}

/** One step of the layout. heat goes from 1 to 0 as it settles. */
export function settle(dots: Dot[], lines: Line[], spacing: number, heat: number, held: Dot | null) {
  const s = spacing / 100;
  const weight = (n: Dot) => n.type === 'section' ? 5 : n.type === 'channel' ? 2.2 : 1;
  for (let i = 0; i < dots.length; i++) {
    const a = dots[i];
    a.vx -= a.x * 0.006 * heat;
    a.vy -= a.y * 0.006 * heat;
    for (let j = i + 1; j < dots.length; j++) {
      const b = dots[j];
      let dx = a.x - b.x, dy = a.y - b.y;
      if (!dx && !dy) { dx = 0.1; dy = 0.1; }
      const d2 = dx * dx + dy * dy + 30;
      if (d2 > 160000) continue;
      // Different sections push each other away more, so each one stays a group.
      const f = (520 * s * s * heat * Math.sqrt(weight(a) * weight(b)) * (a.section !== b.section ? 2 : 1)) / d2;
      const d = Math.sqrt(d2);
      a.vx += (dx / d) * f; a.vy += (dy / d) * f;
      b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
    }
  }
  for (const { a, b, kind } of lines) {
    const home = kind === 'hierarchy' || kind === 'contains' || kind === 'memo';
    const length = (kind === 'hierarchy' ? 72 : home ? 40 : 90) * s;
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const pull = (d - length) * (home ? 0.09 : 0.012) * heat;
    a.vx += (dx / d) * pull; a.vy += (dy / d) * pull;
    b.vx -= (dx / d) * pull; b.vy -= (dy / d) * pull;
  }
  for (const n of dots) {
    n.vx *= 0.7; n.vy *= 0.7;
    if (n === held) { n.vx = n.vy = 0; continue; }
    n.x += Math.max(-20, Math.min(20, n.vx));
    n.y += Math.max(-20, Math.min(20, n.vy));
  }
}

/** Camera that shows every dot inside a w by h area, leaving `top` pixels free for the buttons. */
export function fitCamera(dots: Dot[], w: number, h: number, top: number) {
  if (!dots.length) return { x: 0, y: top / 2, z: 1 };
  const pad = Math.min(48, w * 0.09);
  const xs = dots.map((n) => n.x), ys = dots.map((n) => n.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const z = Math.max(0.2, Math.min(1.6, (w - pad * 2) / (x1 - x0 + 30), (h - top - pad * 1.6) / (y1 - y0 + 30)));
  return { x: -((x0 + x1) / 2) * z, y: -((y0 + y1) / 2) * z + top / 2, z };
}
