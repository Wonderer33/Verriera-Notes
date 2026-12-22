import React from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import type { GraphData, UILanguage } from '../types';
import { dotRadius, fitCamera, isLink, placeDots, settle, type Dot, type Line, type Look } from '../lib/brain';
import { t } from '../lib/i18n';
import { menuPoint } from './textMenu';

export interface BrainMapHandle { center: (id: string) => void; fit: () => void }

interface BrainMapProps {
  graph: GraphData;
  sections: Map<string, string>;
  colors: Record<string, string>;
  selected: string | null;
  look: Look;
  spacing: number;
  lang: UILanguage;
  onSelect: (id: string | null) => void;
  /** Right-click on a dot, or on the empty map (null). */
  onMenu: (id: string | null, at: { x: number; y: number }) => void;
}

// Space at the top for the search box and buttons.
const TOP = 58;

const readTheme = () => {
  const css = getComputedStyle(document.documentElement);
  const get = (name: string) => css.getPropertyValue(name).trim();
  return {
    text: get('--text-primary'), soft: get('--text-secondary'), muted: get('--text-muted'), accent: get('--accent'), ground: get('--bg-app'),
    font: get('--font-sans') || 'sans-serif', light: document.documentElement.dataset.scheme === 'light',
  };
};

export const BrainMap = React.forwardRef<BrainMapHandle, BrainMapProps>(function BrainMap(
  { graph, sections, colors, selected, look, spacing, lang, onSelect, onMenu }, ref) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const world = React.useRef({
    dots: [] as Dot[], lines: [] as Line[], cam: { x: 0, y: 0, z: 1 }, heat: 0, frame: 0,
    /** The user moved the map, so it no longer fits itself to the window. */
    moved: false, hovered: null as string | null, held: null as Dot | null,
    fingers: new Map<number, [number, number]>(), travel: 0, theme: readTheme(),
  });
  const [pointing, setPointing] = React.useState(false);
  const props = React.useRef({ selected, look, spacing });
  props.current = { selected, look, spacing };

  const draw = React.useCallback(() => {
    const cv = canvasRef.current;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    const { dots, lines, cam, theme, hovered } = world.current;
    const { selected: picked, look: style } = props.current;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const sx = (x: number) => w / 2 + cam.x + x * cam.z;
    const sy = (y: number) => h / 2 + cam.y + y * cam.z;
    // Dots shrink less than the map does, so they stay easy to see and tap.
    const size = (n: Dot) => dotRadius(n) * Math.max(0.55, Math.min(1.5, Math.sqrt(cam.z))) * (style === 'stars' ? 0.72 : 1);
    const active = hovered || picked;
    const near = new Set<string>();
    if (active) {
      near.add(active);
      for (const l of lines) {
        if (l.a.id === active) near.add(l.b.id);
        if (l.b.id === active) near.add(l.a.id);
      }
    }
    const tint = (n: Dot) => n.tint || (n.type === 'concept' ? theme.muted : theme.soft);

    if (style === 'glow') {
      for (const hub of dots) {
        if (hub.type !== 'section') continue;
        const mine = dots.filter((n) => n.section === hub.section && n.tint);
        const r = Math.max(60, ...mine.map((n) => Math.hypot(n.x - hub.x, n.y - hub.y) + 26)) * cam.z;
        const x = sx(hub.x), y = sy(hub.y);
        const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
        glow.addColorStop(0, hub.tint + (theme.light ? '38' : '30'));
        glow.addColorStop(1, hub.tint + '00');
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Where things are stored is drawn softly. Links between ideas stand out.
    for (const pass of [false, true]) {
      for (const l of lines) {
        if (l.link !== pass) continue;
        const hot = !!active && (l.a.id === active || l.b.id === active);
        ctx.globalAlpha = l.link ? (active && !hot ? 0.25 : 0.95) : hot ? 0.75 : active ? 0.12 : theme.light ? 0.34 : 0.26;
        ctx.strokeStyle = l.link ? theme.accent : hot ? theme.soft : theme.muted;
        ctx.lineWidth = l.link ? (hot ? 2.4 : 1.7) : style === 'stars' ? 0.6 : 0.9;
        ctx.beginPath(); ctx.moveTo(sx(l.a.x), sy(l.a.y)); ctx.lineTo(sx(l.b.x), sy(l.b.y)); ctx.stroke();
      }
    }

    for (const n of dots) {
      const x = sx(n.x), y = sy(n.y), r = size(n);
      const dim = active && !near.has(n.id);
      ctx.fillStyle = tint(n);
      if (style === 'stars') {
        ctx.globalAlpha = dim ? 0.05 : 0.2;
        ctx.beginPath(); ctx.arc(x, y, r * 2.4, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = dim ? 0.3 : 1;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      if (n.type === 'concept') { ctx.strokeStyle = tint(n); ctx.lineWidth = 1.4; ctx.stroke(); }
      else ctx.fill();
      if (n.id === picked || n.id === hovered) {
        ctx.strokeStyle = theme.text; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, r + 3, 0, Math.PI * 2); ctx.stroke();
      }
    }

    // Names, most important first. A name that would cover another one is left out until there is room.
    const rank = (n: Dot) => n.id === active ? 0 : near.has(n.id) ? 1 : n.type === 'section' ? 2 : n.type === 'channel' ? 3 : n.type === 'memo' ? 5 : 4;
    const taken: [number, number, number, number][] = [];
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    for (const n of [...dots].sort((a, b) => rank(a) - rank(b))) {
      const important = rank(n) < 3;
      if (!important && (style === 'stars' ? cam.z < 1.3 : n.type === 'memo' ? cam.z < 1.7 : cam.z < 0.5)) continue;
      const dim = active && !near.has(n.id);
      if (dim && n.type !== 'section') continue;
      const big = n.type === 'section';
      ctx.font = `${big ? 650 : n.type === 'channel' ? 600 : 500} ${big ? 13.5 : 11.5}px ${theme.font}`;
      const full = n.type === 'channel' ? n.label.replace(/^#/, '') : n.label;
      const max = n.id === active ? 60 : 24;
      const text = full.length > max ? full.slice(0, max - 1).trimEnd() + '…' : full;
      const half = ctx.measureText(text).width / 2;
      const x = Math.max(half + 6, Math.min(w - half - 6, sx(n.x))), y = sy(n.y) + size(n) + (big ? 16 : 14);
      if (sx(n.x) < -20 || sx(n.x) > w + 20 || y < 0 || y > h + 20) continue;
      const box: [number, number, number, number] = [x - half - 3, y - 12, x + half + 3, y + 4];
      if (n.id !== active && taken.some((b) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
      taken.push(box);
      ctx.globalAlpha = dim ? 0.45 : 1;
      ctx.strokeStyle = theme.ground; ctx.lineWidth = 3.5;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = big || n.id === active ? theme.text : theme.soft;
      ctx.fillText(text, x, y);
    }
    ctx.globalAlpha = 1;
  }, []);

  const fit = React.useCallback(() => {
    const cv = canvasRef.current;
    if (cv) world.current.cam = fitCamera(world.current.dots, cv.clientWidth, cv.clientHeight, TOP);
  }, []);

  // Draws once, and keeps going only while the dots are still moving.
  const wake = React.useCallback((heat = 0) => {
    const w = world.current;
    w.heat = Math.max(w.heat, heat);
    if (w.frame) return;
    const step = () => {
      w.frame = 0;
      if (w.heat > 0.02) {
        settle(w.dots, w.lines, props.current.spacing, w.heat, w.held);
        if (!w.held) w.heat *= 0.96;
        if (!w.moved) fit();
        w.frame = requestAnimationFrame(step);
      }
      draw();
    };
    w.frame = requestAnimationFrame(step);
  }, [draw, fit]);

  // New or changed items. The first layout is worked out before it is shown, so nothing jumps around.
  const opened = React.useRef(false);
  React.useEffect(() => {
    const w = world.current;
    const before = new Map(w.dots.map((n) => [n.id, n]));
    w.dots = placeDots(graph, sections, colors, before);
    const byId = new Map(w.dots.map((n) => [n.id, n]));
    w.lines = graph.edges.map((e) => ({ a: byId.get(e.source)!, b: byId.get(e.target)!, kind: e.kind, link: isLink(e) }))
      .filter((l) => l.a && l.b);
    w.hovered = null;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!opened.current || calm) {
      const rounds = w.dots.length > 350 ? 140 : 260;
      for (let i = 0; i < rounds; i++) settle(w.dots, w.lines, props.current.spacing, 1 - i / rounds, null);
      if (w.dots.length) opened.current = true;
      if (!w.moved) fit();
      wake();
    } else {
      wake(w.dots.some((n) => !before.has(n.id)) || before.size !== w.dots.length ? 0.5 : 0);
    }
  }, [graph, sections, colors, fit, wake]);

  const firstSpacing = React.useRef(true);
  React.useEffect(() => {
    if (firstSpacing.current) { firstSpacing.current = false; return; }
    wake(0.8);
  }, [spacing, wake]);

  React.useEffect(() => { wake(); }, [selected, look, wake]);

  React.useEffect(() => {
    const cv = canvasRef.current!;
    const w = world.current;
    const size = new ResizeObserver(() => { if (!w.moved) fit(); wake(); });
    size.observe(cv);
    const theme = new MutationObserver(() => { w.theme = readTheme(); wake(); });
    theme.observe(document.documentElement, { attributes: true });
    // React's own wheel handler can't stop the page from scrolling.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = cv.getBoundingClientRect();
      zoomAt(e.clientX - box.left, e.clientY - box.top, Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.003));
    };
    cv.addEventListener('wheel', wheel, { passive: false });
    return () => {
      size.disconnect();
      theme.disconnect();
      cv.removeEventListener('wheel', wheel);
      cancelAnimationFrame(w.frame);
      w.frame = 0;
    };
  }, [fit, wake]);

  const zoomAt = (x: number, y: number, by: number) => {
    const w = world.current, cv = canvasRef.current!;
    const z = Math.max(0.2, Math.min(4, w.cam.z * by));
    const ox = x - cv.clientWidth / 2, oy = y - cv.clientHeight / 2;
    w.cam = { x: ox - ((ox - w.cam.x) / w.cam.z) * z, y: oy - ((oy - w.cam.y) / w.cam.z) * z, z };
    w.moved = true;
    wake();
  };
  const zoomBy = (by: number) => zoomAt(canvasRef.current!.clientWidth / 2, canvasRef.current!.clientHeight / 2, by);

  const fitAll = () => { world.current.moved = false; fit(); wake(); };

  React.useImperativeHandle(ref, () => ({
    fit: fitAll,
    center: (id) => {
      const w = world.current;
      const dot = w.dots.find((n) => n.id === id);
      if (!dot) return;
      const z = Math.max(w.cam.z, 0.9);
      w.cam = { x: -dot.x * z, y: -dot.y * z + TOP / 2, z };
      w.moved = true;
      wake();
    },
  }), [wake]);

  const at = (e: React.PointerEvent): [number, number] => {
    const box = canvasRef.current!.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  };
  const toWorld = ([x, y]: [number, number]): [number, number] => {
    const cv = canvasRef.current!, { cam } = world.current;
    return [(x - cv.clientWidth / 2 - cam.x) / cam.z, (y - cv.clientHeight / 2 - cam.y) / cam.z];
  };
  // The nearest dot within reach. A finger gets more room than a mouse.
  const dotAt = (point: [number, number], touch: boolean): Dot | null => {
    const { dots, cam } = world.current;
    const [x, y] = toWorld(point);
    let best: Dot | null = null, dist = Infinity;
    for (const n of dots) {
      const d = Math.hypot(n.x - x, n.y - y) * cam.z - dotRadius(n);
      if (d < (touch ? 16 : 7) && d < dist) { best = n; dist = d; }
    }
    return best;
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return; // opens the menu
    const w = world.current;
    e.currentTarget.setPointerCapture(e.pointerId);
    w.fingers.set(e.pointerId, at(e));
    w.travel = w.fingers.size > 1 ? 99 : 0;
    w.held = w.fingers.size > 1 ? null : dotAt(at(e), e.pointerType === 'touch');
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const w = world.current;
    const now = at(e);
    const was = w.fingers.get(e.pointerId);
    if (!was) {
      const over = e.pointerType === 'touch' ? null : dotAt(now, false);
      if ((over?.id || null) !== w.hovered) { w.hovered = over?.id || null; setPointing(!!over); wake(); }
      return;
    }
    const [dx, dy] = [now[0] - was[0], now[1] - was[1]];
    w.travel += Math.hypot(dx, dy);
    if (w.fingers.size === 2) {
      const other = [...w.fingers].find(([id]) => id !== e.pointerId)![1];
      const gap = (p: [number, number]) => Math.hypot(p[0] - other[0], p[1] - other[1]) || 1;
      zoomAt((now[0] + other[0]) / 2, (now[1] + other[1]) / 2, gap(now) / gap(was));
      w.cam = { ...w.cam, x: w.cam.x + dx / 2, y: w.cam.y + dy / 2 };
    } else if (w.travel > 5) {
      w.moved = true;
      if (w.held) { [w.held.x, w.held.y] = toWorld(now); wake(0.35); }
      else { w.cam = { ...w.cam, x: w.cam.x + dx, y: w.cam.y + dy }; wake(); }
    }
    w.fingers.set(e.pointerId, now);
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const w = world.current;
    if (!w.fingers.delete(e.pointerId)) return;
    const dot = w.held;
    w.held = null;
    if (w.travel <= 5 && e.type === 'pointerup') onSelect(dot?.id || null);
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        className="brain-canvas"
        role="img"
        aria-label={t(lang, 'brainMapLabel')}
        style={{ cursor: pointing ? 'pointer' : 'grab' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onContextMenu={(e) => {
          const point = menuPoint(e);
          if (!point) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          onMenu(dotAt([e.clientX - box.left, e.clientY - box.top], false)?.id || null, point);
        }}
        onPointerLeave={() => { if (world.current.hovered) { world.current.hovered = null; setPointing(false); wake(); } }}
      />
      <div className="brain-zoom">
        <button type="button" className="icon-btn" title={t(lang, 'brainZoomIn')} aria-label={t(lang, 'brainZoomIn')} onClick={() => zoomBy(1.3)}><Plus size={15} /></button>
        <button type="button" className="icon-btn" title={t(lang, 'brainZoomOut')} aria-label={t(lang, 'brainZoomOut')} onClick={() => zoomBy(1 / 1.3)}><Minus size={15} /></button>
        <button type="button" className="icon-btn" title={t(lang, 'brainFit')} aria-label={t(lang, 'brainFit')} onClick={fitAll}><Maximize size={14} /></button>
      </div>
    </>
  );
});
