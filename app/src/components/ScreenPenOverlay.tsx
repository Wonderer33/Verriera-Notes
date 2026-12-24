import React from 'react';
import {
  ArrowUpRight,
  Camera,
  Circle,
  Eraser,
  ExternalLink,
  Eye,
  EyeOff,
  Flame,
  Highlighter,
  Minus,
  MousePointer2,
  Pen,
  Pin,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { appPrompt } from './AppDialog';
import type { UILanguage } from '../types';
import { t } from '../lib/i18n';
import { keyLetter } from '../lib/keys';

type PenTool = 'select' | 'pen' | 'highlighter' | 'eraser' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'text';

interface Stroke {
  id: string;
  tool: Exclude<PenTool, 'eraser' | 'select'>;
  color: string;
  width: number;
  opacity: number;
  pts: [number, number][];
  text?: string;
  fadeAt?: number; // timestamp ms when fade begins
  alpha: number;
  temp?: boolean; // true = session-only (not persisted to disk)
}

interface MarqueeBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Drawing palette
const SCREENPEN_PALETTE = [
  '#00adef',
  '#fef200',
  '#ff0b88',
  '#1fd430',
  '#e74c3c',
  '#27ae60',
  '#ffffff',
  '#000000',
];

function segDist(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

function getStrokeBounds(s: Stroke): { x1: number; y1: number; x2: number; y2: number } {
  if (!s.pts.length) return { x1: 0, y1: 0, x2: 0, y2: 0 };
  if (s.tool === 'text') {
    const [x, y] = s.pts[0];
    const fontPx = 14 + s.width * 3;
    const w = Math.max(36, (s.text?.length || 2) * (fontPx * 0.58));
    const h = fontPx * 1.3;
    return { x1: x - 4, y1: y - 4, x2: x + w + 4, y2: y + h + 4 };
  }
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const [px, py] of s.pts) {
    x1 = Math.min(x1, px);
    y1 = Math.min(y1, py);
    x2 = Math.max(x2, px);
    y2 = Math.max(y2, py);
  }
  const pad = s.width / 2 + 6;
  return { x1: x1 - pad, y1: y1 - pad, x2: x2 + pad, y2: y2 + pad };
}

function strokeIntersectsBox(s: Stroke, box: MarqueeBox): boolean {
  const b = getStrokeBounds(s);
  return b.x1 <= box.x + box.w && b.x2 >= box.x && b.y1 <= box.y + box.h && b.y2 >= box.y;
}

function hitStroke(s: Stroke, p: [number, number], r: number): boolean {
  const reach = r + s.width / 2;
  if (s.tool === 'text') {
    const b = getStrokeBounds(s);
    return p[0] >= b.x1 - r && p[0] <= b.x2 + r && p[1] >= b.y1 - r && p[1] <= b.y2 + r;
  }
  if (s.tool === 'rect' || s.tool === 'ellipse') {
    const [x0, y0] = s.pts[0];
    const [x1, y1] = s.pts[s.pts.length - 1];
    const l = Math.min(x0, x1),
      rt = Math.max(x0, x1),
      t = Math.min(y0, y1),
      b = Math.max(y0, y1);
    const edges: [[number, number], [number, number]][] = [
      [[l, t], [rt, t]],
      [[rt, t], [rt, b]],
      [[rt, b], [l, b]],
      [[l, b], [l, t]],
    ];
    return edges.some(([a, c]) => segDist(p, a, c) <= reach);
  }
  if (s.pts.length === 1) return Math.hypot(p[0] - s.pts[0][0], p[1] - s.pts[0][1]) <= reach;
  for (let i = 1; i < s.pts.length; i++) {
    if (segDist(p, s.pts[i - 1], s.pts[i]) <= reach) return true;
  }
  return false;
}

function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, selected = false) {
  if (s.alpha <= 0.01 || !s.pts.length) return;
  ctx.save();
  ctx.globalAlpha = s.alpha * s.opacity;
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = s.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const p0 = s.pts[0];
  const p1 = s.pts[s.pts.length - 1];

  if (s.tool === 'text') {
    ctx.font = `700 ${14 + s.width * 3}px "Segoe UI", Inter, sans-serif`;
    ctx.textBaseline = 'top';
    ctx.fillText(s.text || '', p0[0], p0[1]);
  } else if (s.tool === 'pen' || s.tool === 'highlighter') {
    ctx.beginPath();
    if (s.pts.length === 1) {
      ctx.arc(p0[0], p0[1], s.width / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(p0[0], p0[1]);
      for (let i = 1; i < s.pts.length - 1; i++) {
        ctx.quadraticCurveTo(
          s.pts[i][0],
          s.pts[i][1],
          (s.pts[i][0] + s.pts[i + 1][0]) / 2,
          (s.pts[i][1] + s.pts[i + 1][1]) / 2
        );
      }
      ctx.lineTo(p1[0], p1[1]);
      ctx.stroke();
    }
  } else if (s.tool === 'line') {
    ctx.beginPath();
    ctx.moveTo(p0[0], p0[1]);
    ctx.lineTo(p1[0], p1[1]);
    ctx.stroke();
  } else if (s.tool === 'arrow') {
    const dx = p1[0] - p0[0],
      dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    if (len > 2) {
      const ux = dx / len,
        uy = dy / len;
      const head = Math.min(12 + s.width * 2.5, len);
      const w = head * 0.45;
      const nx = p1[0] - ux * head,
        ny = p1[1] - uy * head;
      ctx.beginPath();
      ctx.moveTo(p0[0], p0[1]);
      ctx.lineTo(nx + ux, ny + uy);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(p1[0], p1[1]);
      ctx.lineTo(nx - uy * w, ny + ux * w);
      ctx.lineTo(nx + uy * w, ny - ux * w);
      ctx.closePath();
      ctx.fill();
    }
  } else if (s.tool === 'rect') {
    ctx.strokeRect(Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]));
  } else if (s.tool === 'ellipse') {
    const cx = (p0[0] + p1[0]) / 2,
      cy = (p0[1] + p1[1]) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.abs(p1[0] - p0[0]) / 2, Math.abs(p1[1] - p0[1]) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  if (selected) {
    const b = getStrokeBounds(s);
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = '#e5a94c';
    ctx.fillStyle = 'rgba(229,169,76,0.08)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.fillRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
    ctx.strokeRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
  }
  ctx.restore();
}

interface ScreenPenOverlayProps {
  lang: UILanguage;
  active: boolean;
  syncVersion?: number;
  screenPenAvailable: boolean;
  onClose: () => void;
  onSaveSnapshot: (blob: Blob) => void;
  onLaunchDesktopPen: () => void;
}

export const ScreenPenOverlay: React.FC<ScreenPenOverlayProps> = ({
  lang,
  active,
  syncVersion = 0,
  screenPenAvailable,
  onClose,
  onSaveSnapshot,
  onLaunchDesktopPen,
}) => {
  const cvRef = React.useRef<HTMLCanvasElement | null>(null);
  const [tool, setTool] = React.useState<PenTool>('pen');
  const [color, setColor] = React.useState('#00adef');
  const [lastColor, setLastColor] = React.useState('#27ae60');
  const [width, setWidth] = React.useState(4);
  const [permanent, setPermanent] = React.useState(true); // ON by default: survives app close/reopen!
  const [fading, setFading] = React.useState(false);
  const [hidden, setHidden] = React.useState(false);
  const [board, setBoard] = React.useState<'none' | 'black' | 'white'>('none');
  const [strokes, setStrokes] = React.useState<Stroke[]>([]);
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [redoStack, setRedoStack] = React.useState<Stroke[][]>([]);
  const [undoStack, setUndoStack] = React.useState<Stroke[][]>([]);
  const [hydrated, setHydrated] = React.useState(false);
  const hydratedRef = React.useRef(false);

  const liveRef = React.useRef<Stroke | null>(null);
  const marqueeRef = React.useRef<MarqueeBox | null>(null);
  const selectStartRef = React.useRef<[number, number] | null>(null);
  const moveRef = React.useRef<{ start: [number, number]; orig: Stroke[]; ids: Set<string>; pushed: boolean } | null>(null);
  const erasingRef = React.useRef(false);
  const erasedRef = React.useRef(false);
  const saveTimerRef = React.useRef<number | null>(null);
  const lastSavedSigRef = React.useRef<string>('');

  const selectedSet = React.useMemo(() => new Set(selectedIds), [selectedIds]);

  // Load permanent strokes from disk on startup & whenever Sync bumps syncVersion
  React.useEffect(() => {
    api
      .getScreenPenInk()
      .then((res) => {
        if (saveTimerRef.current) return; // newer ink from here is on its way to the disk
        const first = !hydratedRef.current;
        const perm = res.permanent !== false;
        const loaded = Array.isArray(res.strokes)
          ? res.strokes.filter((s) => s && Array.isArray(s.pts) && s.pts.length)
          : [];
        const sig = JSON.stringify({
          permanent: perm,
          strokes: loaded.map(({ alpha, fadeAt, ...rest }: any) => ({ ...rest, alpha: 1 })),
        });
        lastSavedSigRef.current = sig;
        setPermanent(perm);
        const saved = new Set(loaded.map((s) => s.id));
        setStrokes((prev) => [...loaded, ...prev.filter((s) => !saved.has(s.id) && (first || s.temp || s.fadeAt))]);
        // Only after a good read: saving before it would replace the ink on the disk with nothing.
        hydratedRef.current = true;
        setHydrated(true);
      })
      .catch(() => {});
  }, [syncVersion]);

  // Persist permanent strokes whenever ink or permanent toggle changes
  React.useEffect(() => {
    if (!hydrated) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    const toPersist = strokes
      .filter((s) => !s.fadeAt && !s.temp)
      .map(({ alpha, fadeAt, ...rest }) => ({ ...rest, alpha: 1 }));
    const sig = JSON.stringify({ permanent, strokes: toPersist });
    if (sig === lastSavedSigRef.current) return;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      lastSavedSigRef.current = sig;
      api.saveScreenPenInk({ permanent, strokes: toPersist }).catch(() => { lastSavedSigRef.current = ''; });
    }, 280);
  }, [strokes, permanent, hydrated]);

  // Clear selection when leaving Pen drawing mode
  React.useEffect(() => {
    // The pen's keys work at once, also when a writing box had the cursor.
    if (active) (document.activeElement as HTMLElement | null)?.blur?.();
    else {
      setSelectedIds([]);
      marqueeRef.current = null;
    }
  }, [active]);

  const pickColor = (c: string) => {
    if (c !== color) setLastColor(color);
    setColor(c);
  };

  const renderAll = React.useCallback(
    (list: Stroke[], live: Stroke | null, marquee: MarqueeBox | null = null) => {
      const cv = cvRef.current;
      if (!cv) return;
      const dpr = window.devicePixelRatio || 1;
      const W = window.innerWidth,
        H = window.innerHeight;
      if (cv.width !== Math.floor(W * dpr) || cv.height !== Math.floor(H * dpr)) {
        cv.width = Math.floor(W * dpr);
        cv.height = Math.floor(H * dpr);
      }
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (board === 'black' && active) {
        ctx.fillStyle = '#090b10';
        ctx.fillRect(0, 0, W, H);
      } else if (board === 'white' && active) {
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(0, 0, W, H);
      }
      if (hidden) return;
      for (const s of list) drawStroke(ctx, s, active && selectedSet.has(s.id));
      if (live) drawStroke(ctx, live, false);
      if (active && marquee && (marquee.w > 2 || marquee.h > 2)) {
        ctx.save();
        ctx.fillStyle = 'rgba(229,169,76,0.13)';
        ctx.strokeStyle = '#e5a94c';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.fillRect(marquee.x, marquee.y, marquee.w, marquee.h);
        ctx.strokeRect(marquee.x, marquee.y, marquee.w, marquee.h);
        ctx.restore();
      }
    },
    [board, hidden, active, selectedSet]
  );

  React.useEffect(() => {
    renderAll(strokes, liveRef.current, marqueeRef.current);
    const onResize = () => renderAll(strokes, liveRef.current, marqueeRef.current);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [strokes, renderAll]);

  // Fading ink animation loop (matches ScreenPen 3s hold + 700ms fade)
  React.useEffect(() => {
    if (!strokes.some((s) => s.fadeAt)) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      let changed = false;
      const next = strokes
        .map((s) => {
          if (!s.fadeAt) return s;
          if (now < s.fadeAt) return s;
          changed = true;
          const a = Math.max(0, 1 - (now - s.fadeAt) / 700);
          return { ...s, alpha: a };
        })
        .filter((s) => s.alpha > 0.01);
      if (changed) setStrokes(next);
    }, 45);
    return () => window.clearInterval(id);
  }, [strokes]);

  const undo = React.useCallback(() => {
    if (!undoStack.length) return;
    setUndoStack(undoStack.slice(0, -1));
    setRedoStack((r) => [...r, strokes]);
    setStrokes(undoStack[undoStack.length - 1]);
    setSelectedIds([]);
  }, [strokes, undoStack]);

  const redo = React.useCallback(() => {
    if (!redoStack.length) return;
    setRedoStack(redoStack.slice(0, -1));
    setUndoStack((u) => [...u, strokes]);
    setStrokes(redoStack[redoStack.length - 1]);
    setSelectedIds([]);
  }, [strokes, redoStack]);

  const deleteSelected = React.useCallback(() => {
    if (!selectedIds.length) return;
    const del = new Set(selectedIds);
    setUndoStack((u) => [...u, strokes]);
    setRedoStack([]);
    setStrokes((s) => s.filter((item) => !del.has(item.id)));
    setSelectedIds([]);
  }, [selectedIds, strokes]);

  const clearAll = () => {
    if (!strokes.length) return;
    setUndoStack((u) => [...u, strokes]);
    setRedoStack([]);
    setStrokes([]);
    setSelectedIds([]);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active) return;
    if (e.button === 2) return; // onContextMenu below handles it
    const p: [number, number] = [e.clientX, e.clientY];

    if (tool === 'select') {
      const hit = [...strokes].reverse().find((s) => hitStroke(s, p, 8));
      if (hit) {
        let nextSel: string[];
        if (e.shiftKey) {
          nextSel = selectedSet.has(hit.id)
            ? selectedIds.filter((id) => id !== hit.id)
            : [...selectedIds, hit.id];
          setSelectedIds(nextSel);
          return;
        } else if (selectedSet.has(hit.id)) {
          nextSel = selectedIds;
        } else {
          nextSel = [hit.id];
          setSelectedIds(nextSel);
        }
        moveRef.current = { start: p, orig: strokes, ids: new Set(nextSel), pushed: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      } else {
        if (!e.shiftKey) setSelectedIds([]);
        selectStartRef.current = p;
        marqueeRef.current = { x: p[0], y: p[1], w: 0, h: 0 };
        e.currentTarget.setPointerCapture(e.pointerId);
        renderAll(strokes, null, marqueeRef.current);
      }
      return;
    }

    if (tool === 'text') {
      appPrompt({
        title: t(lang, 'screenPen'),
        label: t(lang, 'cv_text'),
        placeholder: t(lang, 'docBodyPlaceholder'),
        confirmText: t(lang, 'addTask'),
        cancelText: t(lang, 'cancel'),
      }).then((txt) => {
        if (!txt) return;
        setUndoStack((u) => [...u, strokes]);
        setRedoStack([]);
        setStrokes((s) => [
          ...s,
          {
            id: `sp_${Date.now()}`,
            tool: 'text',
            color,
            width,
            opacity: 1,
            pts: [p],
            text: txt,
            alpha: 1,
            fadeAt: fading ? Date.now() + 3000 : undefined,
            temp: !permanent && !fading,
          },
        ]);
      });
      return;
    }
    if (tool === 'eraser') {
      erasingRef.current = true;
      erasedRef.current = false;
      const remain = strokes.filter((s) => !hitStroke(s, p, width * 2 + 8));
      if (remain.length !== strokes.length) {
        setUndoStack((u) => [...u, strokes]);
        setRedoStack([]);
        setStrokes(remain);
        erasedRef.current = true;
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    liveRef.current = {
      id: `sp_${Date.now()}`,
      tool,
      color,
      width: tool === 'highlighter' ? Math.max(12, width * 3) : width,
      opacity: tool === 'highlighter' ? 0.35 : 1,
      pts: [p],
      alpha: 1,
      fadeAt: fading ? Date.now() + 3000 : undefined,
      temp: !permanent && !fading,
    };
    renderAll(strokes, liveRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active) return;
    const p: [number, number] = [e.clientX, e.clientY];

    if (tool === 'select') {
      if (moveRef.current) {
        const mv = moveRef.current;
        const dx = p[0] - mv.start[0],
          dy = p[1] - mv.start[1];
        if (!mv.pushed && Math.hypot(dx, dy) > 2) {
          setUndoStack((u) => [...u, mv.orig]);
          setRedoStack([]);
          mv.pushed = true;
        }
        if (mv.pushed) {
          setStrokes(
            mv.orig.map((s) =>
              mv.ids.has(s.id)
                ? { ...s, pts: s.pts.map(([x, y]) => [x + dx, y + dy] as [number, number]) }
                : s
            )
          );
        }
        return;
      }
      if (selectStartRef.current) {
        const [sx, sy] = selectStartRef.current;
        marqueeRef.current = {
          x: Math.min(sx, p[0]),
          y: Math.min(sy, p[1]),
          w: Math.abs(p[0] - sx),
          h: Math.abs(p[1] - sy),
        };
        renderAll(strokes, null, marqueeRef.current);
      }
      return;
    }

    if (erasingRef.current && tool === 'eraser') {
      const remain = strokes.filter((s) => !hitStroke(s, p, width * 2 + 8));
      if (remain.length !== strokes.length) {
        if (!erasedRef.current) {
          setUndoStack((u) => [...u, strokes]);
          setRedoStack([]);
          erasedRef.current = true;
        }
        setStrokes(remain);
      }
      return;
    }
    const live = liveRef.current;
    if (!live) return;
    if (live.tool === 'pen' || live.tool === 'highlighter') {
      if (e.shiftKey && live.pts.length >= 1) {
        live.pts = [live.pts[0], p];
      } else {
        live.pts.push(p);
      }
    } else {
      live.pts = [live.pts[0], p];
    }
    renderAll(strokes, live);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    erasingRef.current = false;
    moveRef.current = null;
    if (selectStartRef.current) {
      const box = marqueeRef.current;
      selectStartRef.current = null;
      marqueeRef.current = null;
      if (box && (box.w > 4 || box.h > 4)) {
        const hits = strokes.filter((s) => strokeIntersectsBox(s, box)).map((s) => s.id);
        setSelectedIds((prev) => (e.shiftKey ? Array.from(new Set([...prev, ...hits])) : hits));
      }
      renderAll(strokes, null, null);
      return;
    }
    const live = liveRef.current;
    if (!live) return;
    liveRef.current = null;
    setUndoStack((u) => [...u, strokes]);
    setRedoStack([]);
    setStrokes((s) => [...s, live]);
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (!active) return;
    setWidth((w) => Math.max(1, Math.min(28, w + (e.deltaY < 0 ? 1 : -1))));
  };

  const handleSnapshot = () => {
    const cv = cvRef.current;
    if (!cv) return;
    const out = document.createElement('canvas');
    out.width = cv.width;
    out.height = cv.height;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = board === 'white' ? '#f8fafc' : '#0c0e13';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(cv, 0, 0);
    out.toBlob((blob) => {
      if (blob) onSaveSnapshot(blob);
    }, 'image/png');
  };

  // Keyboard shortcuts while drawing
  React.useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('textarea, input:not([type="color"]), select, [contenteditable="true"], [role="alertdialog"]')) return;
      const letter = keyLetter(e);
      const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
      if (e.key === 'Escape') {
        if (selectedIds.length) setSelectedIds([]);
        else onClose();
        return;
      }
      if (ctrl && letter === 'a') {
        e.preventDefault();
        setTool('select');
        setSelectedIds(strokes.map((s) => s.id));
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.length) {
        e.preventDefault();
        deleteSelected();
        return;
      }
      if (ctrl && (letter === 'z' || letter === 'y')) {
        e.preventDefault();
        if (letter === 'y' || e.shiftKey) redo();
        else undo();
        return;
      }
      if (letter === 'v' && !e.ctrlKey && !e.metaKey && !e.altKey) setTool('select');
      if (e.key === '[') setWidth((w) => Math.max(1, w - 1));
      if (e.key === ']') setWidth((w) => Math.min(28, w + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onClose, undo, redo, deleteSelected, selectedIds, strokes]);

  return (
    <>
      <canvas
        ref={cvRef}
        className={`pen-overlay-canvas ${active ? 'active' : ''} ${tool === 'eraser' ? 'erase' : ''}`}
        style={active && tool === 'select' ? { cursor: 'default' } : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onContextMenu={(e) => {
          if (active) {
            e.preventDefault();
            if (selectedIds.length) setSelectedIds([]);
            else onClose();
          }
        }}
      />

      {active && (
        <div className="pen-toolbar" role="toolbar" aria-label={t(lang, 'screenPen')}>
          {(
            [
              ['select', MousePointer2, t(lang, 'tipPenSelect')],
              ['pen', Pen, t(lang, 'tipPenStraight')],
              ['highlighter', Highlighter, t(lang, 'cv_highlighter')],
              ['eraser', Eraser, t(lang, 'cv_eraser')],
              ['line', Minus, t(lang, 'cv_line')],
              ['arrow', ArrowUpRight, t(lang, 'tipArrow')],
              ['rect', Square, t(lang, 'cv_rect')],
              ['ellipse', Circle, t(lang, 'cv_ellipse')],
              ['text', Type, t(lang, 'cv_text')],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              className={`cv-tool-btn ${tool === id ? 'active' : ''}`}
              title={label}
              onClick={() => setTool(id)}
            >
              <Icon size={15} />
            </button>
          ))}

          {selectedIds.length > 0 && (
            <button
              type="button"
              className="btn btn-danger"
              style={{ height: 28, padding: '0 8px', fontSize: 11, marginLeft: 2 }}
              title={t(lang, 'tipPenDelete')}
              onClick={deleteSelected}
            >
              <Trash2 size={12} /> {selectedIds.length}
            </button>
          )}

          <div className="cv-divider" />

          {SCREENPEN_PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              className={`swatch ${color === c ? 'active' : ''}`}
              style={{ background: c }}
              title={`${t(lang, 'color')} ${c}`}
              onClick={() => pickColor(c)}
            />
          ))}
          <input
            type="color"
            value={color}
            onChange={(e) => pickColor(e.target.value)}
            title={t(lang, 'tipCustomColor')}
            style={{ width: 22, height: 22, border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}
          />
          <button
            type="button"
            className="swatch"
            style={{ background: lastColor, borderStyle: 'dashed' }}
            title={t(lang, 'tipPreviousColor')}
            onClick={() => pickColor(lastColor)}
          />

          <div className="cv-divider" />

          <span
            style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-secondary)', width: 28, textAlign: 'center' }}
            title={t(lang, 'tipThickness')}
          >
            {width}px
          </span>

          <button
            type="button"
            className={`cv-tool-btn ${permanent ? 'active' : ''}`}
            style={{ width: 'auto', padding: '0 7px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
            title={t(lang, permanent ? 'tipPermanent' : 'tipTemporary')}
            onClick={() => {
              const next = !permanent;
              setPermanent(next);
              if (next) setFading(false);
            }}
          >
            <Pin size={13} />
            <span style={{ fontSize: 10.5, fontWeight: 600 }}>{permanent ? t(lang, 'perm') : t(lang, 'temp')}</span>
          </button>

          <button
            type="button"
            className={`cv-tool-btn ${fading ? 'active' : ''}`}
            title={t(lang, 'tipFade')}
            onClick={() => setFading((f) => !f)}
          >
            <Flame size={15} />
          </button>
          <button
            type="button"
            className={`cv-tool-btn ${board !== 'none' ? 'active' : ''}`}
            title={t(lang, `tipBoard_${board}`)}
            aria-label={t(lang, `tipBoard_${board}`)}
            onClick={() => setBoard((b) => (b === 'none' ? 'black' : b === 'black' ? 'white' : 'none'))}
          >
            <span
              aria-hidden="true"
              style={{
                width: 16,
                height: 16,
                borderRadius: 3,
                boxShadow: '0 0 0 1px #b8c0cc',
                background: board === 'none'
                  ? 'conic-gradient(#d7dce4 25%, #697381 0 50%, #d7dce4 0 75%, #697381 0) 0 0 / 8px 8px'
                  : board,
              }}
            />
          </button>
          <button
            type="button"
            className="cv-tool-btn"
            title={t(lang, hidden ? 'tipShowInk' : 'tipHideInk')}
            onClick={() => setHidden((h) => !h)}
          >
            {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>

          <div className="cv-divider" />

          <button type="button" className="cv-tool-btn" title={t(lang, 'cv_undo') + ' (Ctrl+Z)'} onClick={undo}>
            <Undo2 size={15} />
          </button>
          <button type="button" className="cv-tool-btn" title={t(lang, 'cv_redo') + ' (Ctrl+Y)'} onClick={redo}>
            <Redo2 size={15} />
          </button>
          <button type="button" className="cv-tool-btn" title={t(lang, 'tipClearInk')} onClick={clearAll}>
            <Trash2 size={15} />
          </button>
          <button
            type="button"
            className="cv-tool-btn"
            style={{ color: 'var(--emerald)' }}
            title={t(lang, 'tipSaveInk')}
            onClick={handleSnapshot}
          >
            <Camera size={15} />
          </button>
          {screenPenAvailable && (
            <button
              type="button"
              className="cv-tool-btn"
              title={t(lang, 'tipDesktopPen')}
              onClick={onLaunchDesktopPen}
            >
              <ExternalLink size={14} />
            </button>
          )}
          <button type="button" className="cv-tool-btn" title={t(lang, 'tipExitPen')} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      )}
    </>
  );
};
