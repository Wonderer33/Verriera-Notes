import { starterShape } from '../lib/starter';
import React from 'react';
import {
  ALargeSmall,
  ArrowUpRight,
  Check,
  Circle,
  ClipboardPaste,
  Copy,
  CopyPlus,
  ExternalLink,
  Diamond,
  Download,
  Eraser,
  Frame,
  Hand,
  Highlighter,
  Loader2,
  Maximize2,
  Mic,
  Minus,
  MousePointer2,
  PanelLeftClose,
  PanelLeftOpen,
  Pen,
  Pencil,
  Plus,
  Redo2,
  Scissors,
  Search,
  Share2,
  Square,
  StickyNote,
  TextSelect,
  Trash2,
  Type,
  Undo2,
  Wallpaper,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { CanvasDoc, CanvasNode, CanvasSummary, Channel, Memo, Settings, UILanguage } from '../types';
import { api } from '../api';
import { appConfirm, appPrompt } from './AppDialog';
import { MicButton, useSpeechToText } from './MicButton';
import { plainText } from '../lib/tasks';
import { localeOf, t } from '../lib/i18n';
import { downloadSharePack } from './SharePackModal';
import { createCanvasSaves } from '../lib/canvasSaves';
import { canvasTextStyle, isBold, textAlignOf } from '../lib/canvasText';
import { CanvasTextBar } from './CanvasTextBar';
import { frontFirst, nextTitle, safeColour } from '../lib/canvasShapes';
import { shapesFromText, shapesToText } from '../lib/canvasClipboard';
import { EntryContextMenu, copyToClipboard, type MenuEntry } from './EntryContextMenu';
import { SaveConflict } from './SaveConflict';
import { entryText } from './SendToDialogs';
import { keyLetter } from '../lib/keys';
import { fieldMenuItems, menuPoint, readClipboard, textField } from './textMenu';
import { relativeDate } from './DocsView';
import { useColumnResize } from '../lib/useColumnResize';

const saves = createCanvasSaves((id, doc) => api.saveCanvas(id, doc));
// Save at once whenever the user may be about to leave: the pointer goes to the title bar or
// another window, or a phone switches apps.
const flushSaves = () => void saves.flush();
document.documentElement.addEventListener('mouseleave', flushSaves);
window.addEventListener('blur', flushSaves);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSaves(); });
window.addEventListener('beforeunload', (event) => {
  flushSaves();
  if (saves.status() !== 'saved') event.preventDefault();
});

type CanvasTool =
  | 'select'
  | 'hand'
  | 'rect'
  | 'diamond'
  | 'ellipse'
  | 'arrow'
  | 'line'
  | 'pen'
  | 'highlighter'
  | 'text'
  | 'frame'
  | 'eraser';

const STROKE_SWATCHES = ['#000000', '#ffffff', '#e5e7eb', '#3b82f6', '#34c98b', '#e5a94c', '#f87171', '#a78bfa', '#38bdf8', '#ff0b88', '#fef200'];
const FILL_SWATCHES = [
  'transparent',
  'rgba(255,255,255,0.05)',
  'rgba(59,130,246,0.16)',
  'rgba(52,201,139,0.16)',
  'rgba(229,169,76,0.16)',
  'rgba(248,113,113,0.16)',
  'rgba(167,139,250,0.16)',
  '#000000',
  '#ffffff',
  '#3b82f6',
  '#34c98b',
  '#e5a94c',
  '#f87171',
  '#a78bfa',
];

const BACKGROUNDS: CanvasDoc['background'][] = ['dots', 'grid', 'blank', 'white'];
// White with a red line, as in other drawing apps.
const NO_FILL = 'linear-gradient(to top right,#fff 45%,#ef4444 45% 55%,#fff 55%)';

const LIST_COLLAPSED_KEY = 'atrium.canvasListCollapsed';
const isPhone = () => window.matchMedia('(max-width: 780px)').matches;

/** What the side bar has open next to it. */
type Panel = 'stroke' | 'fill' | 'width' | 'font' | 'background' | 'entries';

/** Red, green, blue and opacity (0 to 1) of a fill. "transparent" and unknown values are see-through. */
function colourParts(fill: string): [number, number, number, number] {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(fill)?.[1];
  const full = hex && hex.length < 6 ? hex.replace(/./g, '$&$&') : hex;
  const [r, g, b, a = 1] = full
    ? (full.match(/../g) || []).map((v, i) => parseInt(v, 16) / (i === 3 ? 255 : 1))
    : /^rgba?\(/i.test(fill) ? (fill.match(/[\d.]+/g) || []).map(Number) : [0, 0, 0, 0];
  return [r, g, b, a];
}

/** Whether the text in a box needs a dark colour: its fill, as far as it is not see-through, over the canvas. */
function isLightBehind(fill: string, lightCanvas: boolean): boolean {
  const [r, g, b, a] = colourParts(fill);
  return (0.299 * r + 0.587 * g + 0.114 * b) * a + (lightCanvas ? 250 : 11) * (1 - a) > 140;
}

/** The same colour, more or less see-through. No fill stays no fill. */
function withStrength(fill: string, strength: number): string {
  const [r, g, b, a] = colourParts(fill);
  return a ? `rgba(${r},${g},${b},${strength})` : fill;
}

/** The colour of the text in a shape: the chosen one, or one that can be read. */
function textColorOf(n: CanvasNode, lightCanvas: boolean): string {
  if (n.type === 'text') return safeColour(n.stroke) || (lightCanvas ? '#1e293b' : '#e5e7eb');
  return safeColour(n.textColor) || (isLightBehind(n.fill || '', lightCanvas) ? '#0f172a' : '#f1f5f9');
}

function isBox(n: CanvasNode): boolean {
  return n.type === 'rect' || n.type === 'diamond' || n.type === 'ellipse' || n.type === 'text' || n.type === 'frame' || n.type === 'memo';
}

function getBoxBounds(n: CanvasNode) {
  return { x: n.x, y: n.y, w: n.w || 140, h: n.h || 56 };
}

function anchorPoint(box: CanvasNode, towardsX: number, towardsY: number): [number, number] {
  const { x, y, w, h } = getBoxBounds(box);
  const cx = x + w / 2,
    cy = y + h / 2;
  const dx = towardsX - cx,
    dy = towardsY - cy;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return [cx, cy];
  const sx = dx !== 0 ? (w / 2) / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? (h / 2) / Math.abs(dy) : Infinity;
  const t = Math.min(sx, sy);
  return [cx + dx * t, cy + dy * t];
}

function getEdgeEndpoints(edge: CanvasNode, nodeMap: Map<string, CanvasNode>): [number, number, number, number] {
  const src = edge.fromId ? nodeMap.get(edge.fromId) : undefined;
  const dst = edge.toId ? nodeMap.get(edge.toId) : undefined;
  const x1r = edge.x,
    y1r = edge.y,
    x2r = edge.x2 ?? edge.x + 80,
    y2r = edge.y2 ?? edge.y;
  const targetX = dst ? dst.x + (dst.w || 140) / 2 : x2r;
  const targetY = dst ? dst.y + (dst.h || 56) / 2 : y2r;
  const sourceX = src ? src.x + (src.w || 140) / 2 : x1r;
  const sourceY = src ? src.y + (src.h || 56) / 2 : y1r;
  const [ax, ay] = src ? anchorPoint(src, targetX, targetY) : [x1r, y1r];
  const [bx, by] = dst ? anchorPoint(dst, sourceX, sourceY) : [x2r, y2r];
  return [ax, ay, bx, by];
}

function getNodeAABB(n: CanvasNode, nodeMap: Map<string, CanvasNode>): { x1: number; y1: number; x2: number; y2: number } {
  if (isBox(n)) {
    const { x, y, w, h } = getBoxBounds(n);
    return { x1: x, y1: y, x2: x + w, y2: y + h };
  }
  if (n.type === 'arrow' || n.type === 'line') {
    const [ax, ay, bx, by] = getEdgeEndpoints(n, nodeMap);
    return { x1: Math.min(ax, bx), y1: Math.min(ay, by), x2: Math.max(ax, bx), y2: Math.max(ay, by) };
  }
  if ((n.type === 'pen' || n.type === 'highlighter') && n.pts?.length) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const [px, py] of n.pts) {
      x1 = Math.min(x1, px);
      y1 = Math.min(y1, py);
      x2 = Math.max(x2, px);
      y2 = Math.max(y2, py);
    }
    return { x1, y1, x2, y2 };
  }
  return { x1: n.x, y1: n.y, x2: n.x, y2: n.y };
}

function intersectsRect(
  a: { x1: number; y1: number; x2: number; y2: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return a.x1 <= b.x + b.w && a.x2 >= b.x && a.y1 <= b.y + b.h && a.y2 >= b.y;
}

function segDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1,
    dy = y2 - y1,
    l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l)) : 0;
  return Math.hypot(px - x1 - t * dx, py - y1 - t * dy);
}

function findBoxAt(nodes: CanvasNode[], wx: number, wy: number, pad = 6): CanvasNode | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (!isBox(n)) continue;
    const { x, y, w, h } = getBoxBounds(n);
    if (wx >= x - pad && wx <= x + w + pad && wy >= y - pad && wy <= y + h + pad) return n;
  }
  return null;
}

function hitTestNode(n: CanvasNode, wx: number, wy: number, nodeMap: Map<string, CanvasNode>): boolean {
  if (isBox(n)) {
    const { x, y, w, h } = getBoxBounds(n);
    // In overlapping circles, the corners around one must not catch clicks meant for another.
    if (n.type === 'ellipse') return Math.hypot((wx - x - w / 2) / (w / 2 + 4), (wy - y - h / 2) / (h / 2 + 4)) <= 1;
    return wx >= x - 4 && wx <= x + w + 4 && wy >= y - 4 && wy <= y + h + 4;
  }
  if (n.type === 'arrow' || n.type === 'line') {
    const [x1, y1, x2, y2] = getEdgeEndpoints(n, nodeMap);
    return segDist(wx, wy, x1, y1, x2, y2) <= 10;
  }
  if ((n.type === 'pen' || n.type === 'highlighter') && n.pts?.length) {
    for (let i = 1; i < n.pts.length; i++) {
      if (segDist(wx, wy, n.pts[i - 1][0], n.pts[i - 1][1], n.pts[i][0], n.pts[i][1]) <= (n.strokeWidth || 3) + 8) {
        return true;
      }
    }
  }
  return false;
}

function translateNode(orig: CanvasNode, dx: number, dy: number): CanvasNode {
  if (orig.type === 'pen' || orig.type === 'highlighter') {
    return {
      ...orig,
      x: Math.round(orig.x + dx),
      y: Math.round(orig.y + dy),
      pts: orig.pts?.map(([px, py]) => [px + dx, py + dy] as [number, number]),
    };
  }
  if (orig.type === 'arrow' || orig.type === 'line') {
    return {
      ...orig,
      x: Math.round(orig.x + dx),
      y: Math.round(orig.y + dy),
      x2: orig.x2 !== undefined ? Math.round(orig.x2 + dx) : undefined,
      y2: orig.y2 !== undefined ? Math.round(orig.y2 + dy) : undefined,
    };
  }
  return { ...orig, x: Math.round(orig.x + dx), y: Math.round(orig.y + dy) };
}

interface CanvasViewProps {
  canvases: CanvasSummary[];
  activeCanvasId: string | null;
  channels: Channel[];
  memos: Memo[];
  settings: Settings;
  pendingMemoForCanvas: Memo | null;
  onClearPendingMemo: () => void;
  onSelectCanvas: (id: string) => void;
  onCanvasesChanged: (list: CanvasSummary[]) => void;
  onOpenMemoChannel: (channelSlug: string) => void;
  onToast: (msg: string) => void;
}

export const CanvasView: React.FC<CanvasViewProps> = ({
  canvases,
  activeCanvasId,
  channels,
  memos,
  settings,
  pendingMemoForCanvas,
  onClearPendingMemo,
  onSelectCanvas,
  onCanvasesChanged,
  onOpenMemoChannel,
  onToast,
}) => {
  const [doc, setDoc] = React.useState<CanvasDoc | null>(null);
  // The newest drawing, for work that goes on after a dialog or a reply from the PC.
  const docRef = React.useRef(doc);
  docRef.current = doc;
  const [tool, setTool] = React.useState<CanvasTool>('select');
  const [stroke, setStroke] = React.useState('#e5e7eb');
  const [fill, setFill] = React.useState('rgba(255,255,255,0.04)');
  const [strokeWidth, setStrokeWidth] = React.useState(1.8);
  const [dashed, setDashed] = React.useState(false);
  const [fontSize, setFontSize] = React.useState(14);

  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [marquee, setMarquee] = React.useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingText, setEditingText] = React.useState('');
  const [undoStack, setUndoStack] = React.useState<CanvasNode[][]>([]);
  const [redoStack, setRedoStack] = React.useState<CanvasNode[][]>([]);
  const [saveState, setSaveState] = React.useState(saves.status);
  const [conflict, setConflict] = React.useState<CanvasDoc | null>(null);
  const [loadError, setLoadError] = React.useState('');
  const [panel, setPanel] = React.useState<{ id: Panel; top: number } | null>(null);
  const [query, setQuery] = React.useState('');
  // On a phone the list lies over the drawing, so it starts closed there.
  const [listCollapsed, setListCollapsed] = React.useState(() => {
    if (isPhone()) return true;
    try { return localStorage.getItem(LIST_COLLAPSED_KEY) === '1'; } catch { return false; }
  });
  const toggleList = () => {
    const next = !listCollapsed;
    setListCollapsed(next);
    if (isPhone()) return;
    try { localStorage.setItem(LIST_COLLAPSED_KEY, next ? '1' : '0'); } catch {}
  };
  const listResize = useColumnResize({ storageKey: 'atrium.canvasListWidth', defaultSize: 230, min: 180, max: 420, direction: 'left' });
  const [spaceDown, setSpaceDown] = React.useState(false);
  // Without a way to make text, the shared microphone is hidden. This bar then explains why there is none.
  const hasSpeechToText = useSpeechToText() !== null;
  const lang = settings.uiLanguage || 'en';

  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const dragRef = React.useRef<{
    mode: 'pan' | 'move' | 'resize' | 'marquee' | 'draw-shape' | 'draw-edge' | 'draw-free' | 'erase';
    startClient: [number, number];
    startWorld: [number, number];
    origVp?: { x: number; y: number; zoom: number };
    nodeId?: string;
    origBox?: { x: number; y: number; w: number; h: number };
    origNodes?: CanvasNode[];
    moveIds?: Set<string>;
    additive?: boolean;
    historyPushed?: boolean;
  } | null>(null);

  const [previewNode, setPreviewNode] = React.useState<CanvasNode | null>(null);

  const selectedSet = React.useMemo(() => new Set(selectedIds), [selectedIds]);

  const currentId = activeCanvasId || canvases[0]?.id;
  React.useEffect(() => {
    let current = true;
    setDoc(null);
    setLoadError('');
    if (!currentId) return;
    const load = async () => {
      const canvas = await saves.open(currentId, async (id) => (await api.getCanvas(id)).canvas);
      if (!current) return;
      setDoc(canvas);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedIds([]);
      setEditingId(null);
    };
    load().catch((err) => { if (current) { setLoadError(err.message); onToast(err.message); } });
    return () => { current = false; flushSaves(); };
  }, [currentId]);

  // The latest drawing of each board is kept until its own save succeeds.
  const scheduleSave = saves.schedule;

  // Show the version from the other device. The old nodes must not come back through a drag or Undo.
  const showOther = (next: CanvasDoc, undo: CanvasNode[][]) => {
    dragRef.current = null;
    setPreviewNode(null);
    setMarquee(null);
    setEditingId(null);
    setSelectedIds([]);
    setUndoStack(undo);
    setRedoStack([]);
    setDoc(next);
  };

  // Another part of the app may read the canvas next, so save when the user turns to it.
  React.useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.('.canvas-view')) flushSaves();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, []);

  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  React.useEffect(() => {
    const onChange = () => {
      setSaveState(saves.status());
      setConflict(saves.conflict(currentId));
    };
    saves.listen({
      onChange,
      onSaved: onCanvasesChanged,
      onError: (failedDoc, err) => onToast(t(lang, 'saveFailedNamed').replace('{name}', () => failedDoc.title).replace('{error}', err.message)),
      onNewer: (next) => {
        if (next.id !== currentId) return true;
        if (editingId || (dragRef.current && dragRef.current.mode !== 'pan')) return false;
        showOther(next, []);
        return true;
      },
      onConflict: (mine) => {
        if (!mounted.current || mine.id !== currentId) onToast(`${mine.title}: ${t(lang, 'canvasConflict')}`);
      },
    });
    onChange();
  }, [currentId, editingId, lang, onCanvasesChanged, onToast]);

  const commitNodes = React.useCallback(
    (change: CanvasNode[] | ((nodes: CanvasNode[]) => CanvasNode[]), pushHistory = true) => {
      setDoc((prev) => {
        if (!prev) return prev;
        if (pushHistory) {
          setUndoStack((u) => [...u.slice(-40), prev.nodes]);
          setRedoStack([]);
        }
        const updated = { ...prev, nodes: typeof change === 'function' ? change(prev.nodes) : change };
        scheduleSave(updated);
        return updated;
      });
    },
    [scheduleSave]
  );

  // Inject memo card if user clicked "Send to Canvas" from Stream
  React.useEffect(() => {
    if (!pendingMemoForCanvas || !doc) return;
    const vp = doc.viewport;
    const cx = (-vp.x + 420) / vp.zoom;
    const cy = (-vp.y + 240) / vp.zoom;
    const newNode: CanvasNode = {
      id: `mc_${Date.now()}`,
      type: 'memo',
      x: Math.round(cx),
      y: Math.round(cy),
      w: 250,
      h: 112,
      text: entryText(pendingMemoForCanvas).replace(/\s+/g, ' ').trim().slice(0, 140),
      memoId: pendingMemoForCanvas.id,
      stroke: '#e5a94c',
      fill: 'rgba(24,28,38,0.95)',
      strokeWidth: 1.5,
    };
    commitNodes([...doc.nodes, newNode]);
    setSelectedIds([newNode.id]);
    onClearPendingMemo();
    onToast(t(lang, 'cvPlaced'));
  }, [pendingMemoForCanvas, doc?.id]);

  const toWorld = (clientX: number, clientY: number): [number, number] => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !doc) return [clientX, clientY];
    const vp = doc.viewport;
    return [(clientX - rect.left - vp.x) / vp.zoom, (clientY - rect.top - vp.y) / vp.zoom];
  };

  const nodeMap = React.useMemo(() => {
    const map = new Map<string, CanvasNode>();
    for (const n of doc?.nodes || []) map.set(n.id, n);
    return map;
  }, [doc?.nodes]);

  const primarySelected = selectedIds.length === 1 ? nodeMap.get(selectedIds[0]) || null : null;
  const anySelected = selectedIds.length > 0;
  const sampleSelected = selectedIds.length ? nodeMap.get(selectedIds[0]) || null : null;

  const undo = () => {
    if (!doc || !undoStack.length) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, doc.nodes]);
    setUndoStack((u) => u.slice(0, -1));
    const updated = { ...doc, nodes: prev };
    setDoc(updated);
    scheduleSave(updated);
  };

  const redo = () => {
    if (!doc || !redoStack.length) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, doc.nodes]);
    setRedoStack((r) => r.slice(0, -1));
    const updated = { ...doc, nodes: next };
    setDoc(updated);
    scheduleSave(updated);
  };

  // The arrows tied to a removed shape go with it.
  const removeNodes = (ids: Set<string>) => {
    // From the newest shapes, not those of the last drawing: a fast eraser removes several in between.
    commitNodes((nodes) => nodes.filter((n) => !ids.has(n.id) && !(n.fromId && ids.has(n.fromId)) && !(n.toId && ids.has(n.toId))));
  };

  const deleteSelected = () => {
    if (!doc || !selectedIds.length) return;
    const delSet = new Set(selectedIds);
    const count = delSet.size;
    removeNodes(delSet);
    setSelectedIds([]);
    onToast(t(lang, 'cvRemoved').replace('{n}', String(count)));
  };

  const duplicateSelected = () => {
    if (!doc || !selectedIds.length) return;
    const idMap = new Map<string, string>();
    const ts = Date.now();
    const toDup = doc.nodes.filter((n) => selectedSet.has(n.id));
    toDup.forEach((n, idx) => idMap.set(n.id, `n_${ts}_${idx}`));
    const copies: CanvasNode[] = toDup.map((n) => {
      const moved = translateNode(n, 28, 28);
      return {
        ...moved,
        id: idMap.get(n.id)!,
        fromId: n.fromId ? idMap.get(n.fromId) : undefined,
        toId: n.toId ? idMap.get(n.toId) : undefined,
      };
    });
    commitNodes([...doc.nodes, ...copies]);
    setSelectedIds(copies.map((c) => c.id));
  };

  /** The selected shapes as text for the clipboard. An arrow keeps its place when its box is not copied. */
  const selectedAsText = () => shapesToText((doc?.nodes || []).filter((n) => selectedSet.has(n.id)).map((n) => {
    if (n.type !== 'arrow' && n.type !== 'line') return n;
    const [x, y, x2, y2] = getEdgeEndpoints(n, nodeMap);
    return { ...n, x, y, x2, y2 };
  }));

  /** Puts the shapes from the clipboard with their middle at a point of the canvas. */
  const pasteShapes = (text: string, [wx, wy]: [number, number]) => {
    if (!doc) return;
    const shapes = shapesFromText(text, `n_${Date.now()}`);
    if (!shapes) {
      onToast(t(lang, 'cvNoShapes'));
      return;
    }
    const map = new Map(shapes.map((n) => [n.id, n]));
    const bounds = shapes.map((n) => getNodeAABB(n, map));
    let dx = Math.round(wx - (Math.min(...bounds.map((b) => b.x1)) + Math.max(...bounds.map((b) => b.x2))) / 2);
    let dy = Math.round(wy - (Math.min(...bounds.map((b) => b.y1)) + Math.max(...bounds.map((b) => b.y2))) / 2);
    // Pasting again at the same point must not hide the shapes pasted before.
    const taken = new Set(doc.nodes.map((n) => `${n.type} ${n.x} ${n.y}`));
    const covers = () => {
      const first = translateNode(shapes[0], dx, dy);
      return taken.has(`${first.type} ${first.x} ${first.y}`);
    };
    while (covers()) {
      dx += 28;
      dy += 28;
    }
    commitNodes((nodes) => [...nodes, ...shapes.map((n) => translateNode(n, dx, dy))]);
    setSelectedIds(shapes.map((n) => n.id));
    setTool('select');
  };

  // Ctrl+C, Ctrl+X and Ctrl+V. The browser's own events need no permission, unlike reading the clipboard.
  const pointerRef = React.useRef<[number, number] | null>(null);
  React.useEffect(() => {
    const elsewhere = (e: Event) => !doc || !!editingId || e.defaultPrevented
      || (e.target instanceof Element && !!e.target.closest('input, textarea, select, [contenteditable], [role="dialog"]'));
    const onCopy = (e: ClipboardEvent) => {
      if (elsewhere(e) || !selectedIds.length || !e.clipboardData) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', selectedAsText());
      if (e.type === 'cut') deleteSelected();
      else onToast(t(lang, 'copied'));
    };
    const onPaste = (e: ClipboardEvent) => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (elsewhere(e) || !rect || !e.clipboardData) return;
      e.preventDefault();
      const [x, y] = pointerRef.current || [rect.left + rect.width / 2, rect.top + rect.height / 2];
      pasteShapes(e.clipboardData.getData('text/plain'), toWorld(x, y));
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('paste', onPaste);
    };
  });

  // Keyboard shortcuts
  React.useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      const letter = keyLetter(e);
      const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
      if (ctrl && letter === 's') {
        e.preventDefault();
        void saves.flush(true);
        return;
      }
      if (editingId || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') setSpaceDown(true);
      if (ctrl && letter === 'a' && doc) {
        e.preventDefault();
        setTool('select');
        setSelectedIds(doc.nodes.map((n) => n.id));
        return;
      }
      if (ctrl && (letter === 'z' || letter === 'y')) {
        e.preventDefault();
        if (letter === 'y' || e.shiftKey) redo();
        else undo();
        return;
      }
      if (e.key === 'Escape') {
        setSelectedIds([]);
        setMarquee(null);
        setPanel(null);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIds.length) {
          e.preventDefault();
          deleteSelected();
        }
        return;
      }
      const map: Record<string, CanvasTool> = {
        v: 'select', h: 'hand', r: 'rect', d: 'diamond', o: 'ellipse', a: 'arrow', l: 'line', p: 'pen', m: 'highlighter', t: 'text', f: 'frame', e: 'eraser',
      };
      const t = map[letter];
      if (t && !e.ctrlKey && !e.metaKey && !e.altKey) setTool(t);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  });

  // Pointer interactions
  const textClickRef = React.useRef(false);
  const editFieldRef = React.useRef<HTMLTextAreaElement>(null);
  // Whether the text got another font, size or spacing since its field was opened.
  const formattedRef = React.useRef(false);
  // The field grows with its text, and formatting shown below it moves down.
  React.useLayoutEffect(() => {
    const field = editFieldRef.current;
    if (!field) return;
    const base = Number(field.dataset.height);
    field.style.height = `${base}px`;
    const more = Math.max(0, field.scrollHeight - field.clientHeight);
    field.style.height = `${base + more}px`;
    field.parentElement?.style.setProperty('--grown', `${more}px`);
  });
  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    textClickRef.current = false;
    if (!doc || editingId || e.button === 2) return; // the right button opens the menu
    setPanel((open) => (open?.id === 'entries' ? open : null)); // several entries can be placed in a row
    const [wx, wy] = toWorld(e.clientX, e.clientY);

    if (e.button === 1 || spaceDown || tool === 'hand') {
      dragRef.current = { mode: 'pan', startClient: [e.clientX, e.clientY], startWorld: [wx, wy], origVp: { ...doc.viewport } };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === 'eraser') {
      dragRef.current = { mode: 'erase', startClient: [e.clientX, e.clientY], startWorld: [wx, wy] };
      const hit = frontFirst(doc.nodes).find((n) => hitTestNode(n, wx, wy, nodeMap));
      if (hit) removeNodes(new Set([hit.id]));
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === 'select') {
      // Check resize handle when a single box is selected
      if (primarySelected && isBox(primarySelected)) {
        const b = getBoxBounds(primarySelected);
        if (Math.abs(wx - (b.x + b.w)) < 12 && Math.abs(wy - (b.y + b.h)) < 12) {
          dragRef.current = {
            mode: 'resize',
            startClient: [e.clientX, e.clientY],
            startWorld: [wx, wy],
            nodeId: primarySelected.id,
            origBox: b,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      }

      const hit = frontFirst(doc.nodes).find((n) => hitTestNode(n, wx, wy, nodeMap));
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

        // Move the entire selection group together
        dragRef.current = {
          mode: 'move',
          startClient: [e.clientX, e.clientY],
          startWorld: [wx, wy],
          origNodes: doc.nodes,
          moveIds: new Set(nextSel),
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      } else {
        // Empty space with Select tool -> box/marquee multi-select!
        if (!e.shiftKey) setSelectedIds([]);
        setMarquee({ x: wx, y: wy, w: 0, h: 0 });
        dragRef.current = {
          mode: 'marquee',
          startClient: [e.clientX, e.clientY],
          startWorld: [wx, wy],
          additive: e.shiftKey,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      return;
    }

    if (tool === 'text') {
      // The box opens on the click that follows. Opened now, the rest of this press would take the focus from it.
      textClickRef.current = true;
      return;
    }

    if (tool === 'pen' || tool === 'highlighter') {
      dragRef.current = { mode: 'draw-free', startClient: [e.clientX, e.clientY], startWorld: [wx, wy] };
      setPreviewNode({
        id: `p_${Date.now()}`,
        type: tool,
        x: wx,
        y: wy,
        pts: [[wx, wy]],
        stroke,
        strokeWidth: tool === 'highlighter' ? 14 : Math.max(2, strokeWidth),
        opacity: tool === 'highlighter' ? 0.35 : 1,
      });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === 'arrow' || tool === 'line') {
      const startBox = findBoxAt(doc.nodes, wx, wy, 10);
      dragRef.current = { mode: 'draw-edge', startClient: [e.clientX, e.clientY], startWorld: [wx, wy] };
      setPreviewNode({
        id: `a_${Date.now()}`,
        type: tool,
        x: wx,
        y: wy,
        x2: wx,
        y2: wy,
        fromId: startBox?.id,
        stroke,
        strokeWidth,
        dashed,
      });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    // Rect, diamond, ellipse, frame
    dragRef.current = { mode: 'draw-shape', startClient: [e.clientX, e.clientY], startWorld: [wx, wy] };
    setPreviewNode({
      id: `s_${Date.now()}`,
      type: tool,
      x: wx,
      y: wy,
      w: 10,
      h: 10,
      text: tool === 'frame' ? t(lang, 'cv_frame') : '',
      stroke,
      fill: tool === 'frame' ? 'rgba(255,255,255,0.02)' : fill,
      strokeWidth,
      dashed: tool === 'frame' ? true : dashed,
      fontSize,
    });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    pointerRef.current = [e.clientX, e.clientY];
    const d = dragRef.current;
    if (!d || !doc) return;
    const [wx, wy] = toWorld(e.clientX, e.clientY);

    if (d.mode === 'pan' && d.origVp) {
      const nx = d.origVp.x + (e.clientX - d.startClient[0]);
      const ny = d.origVp.y + (e.clientY - d.startClient[1]);
      setDoc({ ...doc, viewport: { ...d.origVp, x: nx, y: ny } });
      return;
    }
    if (d.mode === 'marquee') {
      const box = {
        x: Math.min(d.startWorld[0], wx),
        y: Math.min(d.startWorld[1], wy),
        w: Math.abs(wx - d.startWorld[0]),
        h: Math.abs(wy - d.startWorld[1]),
      };
      setMarquee(box);
      return;
    }
    if (d.mode === 'move' && d.origNodes && d.moveIds) {
      const dx = wx - d.startWorld[0];
      const dy = wy - d.startWorld[1];
      if (!d.historyPushed && Math.hypot(dx, dy) > 2) {
        setUndoStack((u) => [...u.slice(-40), d.origNodes!]);
        setRedoStack([]);
        d.historyPushed = true;
      }
      if (!d.historyPushed) return;
      const moveIds = d.moveIds;
      const next = d.origNodes.map((n) => {
        if (!moveIds.has(n.id)) return n;
        // Skip translating endpoints of edges whose connected box is also moving (box anchor handles it!)
        if ((n.type === 'arrow' || n.type === 'line') && ((n.fromId && moveIds.has(n.fromId)) || (n.toId && moveIds.has(n.toId)))) {
          return n;
        }
        return translateNode(n, dx, dy);
      });
      setDoc({ ...doc, nodes: next });
      return;
    }
    if (d.mode === 'resize' && d.nodeId && d.origBox) {
      if (!d.historyPushed) {
        setUndoStack((u) => [...u.slice(-40), doc.nodes]);
        setRedoStack([]);
        d.historyPushed = true;
      }
      const nw = Math.max(48, Math.round(d.origBox.w + (wx - d.startWorld[0])));
      const nh = Math.max(30, Math.round(d.origBox.h + (wy - d.startWorld[1])));
      const next = doc.nodes.map((n) => (n.id === d.nodeId ? { ...n, w: nw, h: nh } : n));
      setDoc({ ...doc, nodes: next });
      return;
    }
    if (d.mode === 'erase') {
      const hit = frontFirst(doc.nodes).find((n) => hitTestNode(n, wx, wy, nodeMap));
      if (hit) removeNodes(new Set([hit.id]));
      return;
    }
    if (d.mode === 'draw-free' && previewNode) {
      setPreviewNode({ ...previewNode, pts: [...(previewNode.pts || []), [wx, wy]] });
      return;
    }
    if (d.mode === 'draw-edge' && previewNode) {
      const endBox = findBoxAt(doc.nodes, wx, wy, 10);
      setPreviewNode({ ...previewNode, x2: wx, y2: wy, toId: endBox && endBox.id !== previewNode.fromId ? endBox.id : undefined });
      return;
    }
    if (d.mode === 'draw-shape' && previewNode) {
      setPreviewNode({
        ...previewNode,
        x: Math.min(d.startWorld[0], wx),
        y: Math.min(d.startWorld[1], wy),
        w: Math.max(24, Math.abs(wx - d.startWorld[0])),
        h: Math.max(24, Math.abs(wy - d.startWorld[1])),
      });
    }
  };

  const handlePointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d || !doc) return;

    if (d.mode === 'marquee') {
      if (marquee && (marquee.w > 4 || marquee.h > 4)) {
        const hitIds = doc.nodes
          .filter((n) => intersectsRect(getNodeAABB(n, nodeMap), marquee))
          .map((n) => n.id);
        setSelectedIds((prev) =>
          d.additive ? Array.from(new Set([...prev, ...hitIds])) : hitIds
        );
      }
      setMarquee(null);
      return;
    }

    if (d.mode === 'move' || d.mode === 'resize' || d.mode === 'pan') {
      if (d.mode !== 'move' || d.historyPushed) scheduleSave(doc);
      return;
    }
    if (previewNode) {
      let finalized = previewNode;
      if (d.mode === 'draw-shape' && ((previewNode.w || 0) < 32 && (previewNode.h || 0) < 32)) {
        finalized = { ...previewNode, w: 145, h: previewNode.type === 'diamond' ? 76 : 58 };
      }
      if (d.mode === 'draw-edge' && Math.hypot((finalized.x2 || 0) - finalized.x, (finalized.y2 || 0) - finalized.y) < 12) {
        setPreviewNode(null);
        return;
      }
      commitNodes([...doc.nodes, finalized]);
      setSelectedIds([finalized.id]);
      setPreviewNode(null);
      if (d.mode === 'draw-shape' && finalized.type !== 'frame') {
        setTool('select');
      }
    }
  };

  // The point under the mouse stays in place; the buttons keep the middle of the view.
  const zoomBy = (factor: number, at?: { clientX: number; clientY: number }) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !doc) return;
    const nextZoom = Math.max(0.25, Math.min(2.6, doc.viewport.zoom * factor));
    const mx = at ? at.clientX - rect.left : rect.width / 2;
    const my = at ? at.clientY - rect.top : rect.height / 2;
    const nx = mx - ((mx - doc.viewport.x) / doc.viewport.zoom) * nextZoom;
    const ny = my - ((my - doc.viewport.y) / doc.viewport.zoom) * nextZoom;
    const updated = { ...doc, viewport: { x: nx, y: ny, zoom: nextZoom } };
    setDoc(updated);
    scheduleSave(updated);
  };

  // Set here and not with onWheel: React's wheel events cannot stop the browser from zooming the whole page.
  React.useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.deltaY) zoomBy(e.deltaY < 0 ? 1.09 : 0.92, e);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  });

  const fitView = () => {
    if (!doc || !doc.nodes.length || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of doc.nodes) {
      const aabb = getNodeAABB(n, nodeMap);
      minX = Math.min(minX, aabb.x1);
      minY = Math.min(minY, aabb.y1);
      maxX = Math.max(maxX, aabb.x2);
      maxY = Math.max(maxY, aabb.y2);
    }
    if (!Number.isFinite(minX)) return;
    const pad = 64;
    const zoom = Math.min(1.2, Math.max(0.3, Math.min((rect.width - pad * 2) / (maxX - minX + 1), (rect.height - pad * 2) / (maxY - minY + 1))));
    const x = (rect.width - (maxX - minX) * zoom) / 2 - minX * zoom;
    const y = (rect.height - (maxY - minY) * zoom) / 2 - minY * zoom;
    const updated = { ...doc, viewport: { x, y, zoom } };
    setDoc(updated);
    scheduleSave(updated);
  };

  const exportPNG = () => {
    if (!svgRef.current || !doc) return;
    const serializer = new XMLSerializer();
    const clone = svgRef.current.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bgRect.setAttribute('width', '100%');
    bgRect.setAttribute('height', '100%');
    bgRect.setAttribute('fill', doc.background === 'white' ? '#f8fafc' : '#090b0f');
    clone.insertBefore(bgRect, clone.firstChild);
    const { clientWidth: width, clientHeight: height } = svgRef.current;
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
    const failed = () => onToast(t(lang, 'exportFailed'));
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = width * 2;
        c.height = height * 2;
        const ctx = c.getContext('2d')!;
        ctx.scale(2, 2);
        ctx.drawImage(img, 0, 0);
        c.toBlob((b) => {
          if (!b) return failed();
          const a = document.createElement('a');
          a.href = URL.createObjectURL(b);
          a.download = `${doc.id}.png`;
          a.click();
          window.setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        });
      } catch { failed(); }
    };
    img.onerror = failed;
    // A data address and not a blob one: the browser does not let a picture with text boxes from a blob be saved.
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(serializer.serializeToString(clone));
  };

  /** Puts dictated words on the board as a new box. */
  const dropVoiceBox = (text: string, language: string): boolean => {
    if (!doc || conflict?.id === doc.id) return false;
    const vp = doc.viewport;
    // On a phone, 360 would be off the screen.
    const left = Math.min(360, Math.max(12, ((svgRef.current?.clientWidth || 1000) - 195 * vp.zoom) / 2));
    const node: CanvasNode = {
      id: `vb_${Date.now()}`,
      type: 'rect',
      x: Math.round((-vp.x + left) / vp.zoom),
      y: Math.round((-vp.y + 220) / vp.zoom),
      w: 195,
      h: 68,
      text: text.trim(),
      stroke: '#e5a94c',
      fill: 'rgba(229,169,76,0.14)',
      strokeWidth: 1.8,
    };
    // The board may have changed while the recording was running.
    commitNodes((nodes) => [...nodes, node]);
    setSelectedIds([node.id]);
    onToast(t(lang, 'cvVoiceAdded').replace('{label}', language.toUpperCase()));
    return true;
  };

  const handleNewCanvas = async () => {
    const title = await appPrompt({
      title: t(lang, 'newBoard'),
      label: t(lang, 'newBoardPrompt'),
      placeholder: t(lang, 'cv_plan'),
      confirmText: t(lang, 'createBtn'),
      cancelText: t(lang, 'cancel'),
    });
    if (!title?.trim()) return;
    try {
      const res = await api.saveCanvas(null, {
        title: title.trim(),
        channel: channels[0]?.id || 'projects',
        background: 'dots',
        viewport: { x: 80, y: 80, zoom: 1 },
        nodes: [],
      });
      onCanvasesChanged(res.list);
      onSelectCanvas(res.canvas.id);
      setDoc(res.canvas);
    } catch (err: any) {
      onToast(err.message);
    }
  };

  const handleDeleteCanvas = async (canvas: CanvasSummary) => {
    const ok = await appConfirm({
      context: <><Frame size={16} aria-hidden />{t(lang, 'canvas')}</>,
      title: t(lang, 'deleteNamed').replace('{name}', () => canvas.title),
      message: t(lang, 'canvasDeleteImpact'),
      confirmText: t(lang, 'delete'),
      cancelText: t(lang, 'cancel'),
      danger: true,
    });
    if (!ok) return;
    try {
      await saves.discard(canvas.id);
      const res = await api.deleteCanvas(canvas.id);
      onCanvasesChanged(res.list);
      if (canvas.id === currentId) onSelectCanvas(res.list[0]?.id || '');
    } catch (err: any) {
      onToast(err.message);
    }
  };

  // The drawing with its unsaved changes. The open one keeps its version, so it is not loaded again.
  const latestDoc = async (id: string) =>
    (docRef.current?.id === id ? docRef.current : saves.open(id, async (cid) => (await api.getCanvas(cid)).canvas));

  // Only the title changes. The file name stays, so entries that point to the canvas still find it.
  const handleRenameCanvas = async (canvas: CanvasSummary) => {
    const answer = await appPrompt({
      title: t(lang, 'rename'),
      label: t(lang, 'docTitle'),
      defaultValue: canvas.title,
      confirmText: t(lang, 'save'),
      cancelText: t(lang, 'cancel'),
    });
    const title = answer?.trim();
    if (!title || title === canvas.title) return;
    try {
      const renamed = { ...(await latestDoc(canvas.id)), title };
      if (docRef.current?.id === canvas.id) setDoc(renamed);
      scheduleSave(renamed);
      await saves.flush();
    } catch (err: any) {
      onToast(err.message);
    }
  };

  const handleDuplicateCanvas = async (canvas: CanvasSummary) => {
    try {
      const source = await latestDoc(canvas.id);
      const res = await api.saveCanvas(null, {
        title: nextTitle(canvas.title, canvases.map((c) => c.title)),
        channel: source.channel,
        description: source.description,
        background: source.background,
        viewport: source.viewport,
        // The texts of a starter canvas are translated by its id, which the copy does not have.
        nodes: source.nodes.map((n) => (n.text ? { ...n, text: starterShape(lang, source.id, n.id, n.text) } : n)),
      });
      onCanvasesChanged(res.list);
      selectCanvas(res.canvas.id);
    } catch (err: any) {
      onToast(err.message);
    }
  };

  const shareCanvas = async (canvas: { id: string; title: string } | null = doc) => {
    if (!canvas) return;
    try {
      await saves.flush(true); // the pack is made from the saved file
      const res = await api.shareExport({ title: canvas.title, canvases: [canvas.id] });
      if (!await downloadSharePack(res, lang)) return;
      onToast(t(lang, 'toastDownloaded').replace('{name}', () => res.filename));
    } catch (err: any) {
      onToast(err.message);
    }
  };

  const editNode = (n: CanvasNode) => {
    if (n.type === 'memo') {
      const m = memos.find((x) => x.id === n.memoId);
      if (m) onOpenMemoChannel(m.channel);
      return;
    }
    formattedRef.current = false;
    setEditingId(n.id);
    setEditingText(starterShape(lang, doc?.id || '', n.id, n.text || ''));
  };

  const addTextAt = ([x, y]: [number, number]) => {
    const id = `t_${Date.now()}`;
    commitNodes((nodes) => [...nodes, { id, type: 'text', x, y, w: 160, h: 36, text: '', stroke, fontSize: Math.max(15, fontSize) }]);
    setSelectedIds([id]);
    formattedRef.current = false;
    setEditingId(id);
    setEditingText('');
    setTool('select');
  };

  // Right-click: the app's own menu for a shape, a canvas in the list, a writing field, or the canvas itself.
  const [menu, setMenu] = React.useState<{ x: number; y: number; field?: HTMLInputElement | HTMLTextAreaElement; nodeId?: string; canvas?: CanvasSummary } | null>(null);
  const closeMenu = React.useCallback(() => setMenu(null), []);
  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented) return;
    const at = menuPoint(e);
    if (!at) return;
    e.preventDefault();
    const target = e.target as HTMLElement;
    const field = textField(target);
    const canvas = canvases.find((c) => c.id === target.closest<HTMLElement>('[data-canvas]')?.dataset.canvas);
    let nodeId: string | undefined;
    if (!field && !canvas && doc && svgRef.current?.contains(target)) {
      const [wx, wy] = toWorld(at.x, at.y);
      nodeId = frontFirst(doc.nodes).find((n) => hitTestNode(n, wx, wy, nodeMap))?.id;
      if (!nodeId) setSelectedIds([]);
      else if (!selectedSet.has(nodeId)) setSelectedIds([nodeId]);
    }
    setPanel(null);
    setMenu({ ...at, field: field || undefined, nodeId, canvas });
  };
  const copySelected = async (cut = false) => {
    if (!await copyToClipboard(selectedAsText())) onToast(t(lang, 'aiCopyFailed'));
    else if (cut) deleteSelected();
    else onToast(t(lang, 'copied'));
  };
  const pasteFromMenu = async (at: [number, number]) => {
    const clip = await readClipboard();
    if (clip) pasteShapes(clip.text, at);
    else onToast(t(lang, 'pasteBlocked'));
  };
  const menuItems = (): MenuEntry[] => {
    if (!menu) return [];
    if (menu.field) return fieldMenuItems(menu.field, lang, onToast);
    const create: MenuEntry = { key: 'new', label: t(lang, 'newBoard'), icon: <Plus size={14} />, run: () => void handleNewCanvas() };
    if (menu.canvas) {
      const c = menu.canvas;
      return [
        { key: 'open', label: t(lang, 'brainOpen'), icon: <ExternalLink size={14} />, run: () => selectCanvas(c.id) },
        { key: 'rename', label: t(lang, 'rename'), icon: <Pencil size={14} />, run: () => void handleRenameCanvas(c) },
        { key: 'duplicate', label: t(lang, 'cvDuplicate'), icon: <CopyPlus size={14} />, run: () => void handleDuplicateCanvas(c) },
        { key: 'share', label: t(lang, 'shareBtn'), icon: <Share2 size={14} />, run: () => void shareCanvas(c) },
        'sep',
        create,
        'sep',
        { key: 'delete', label: t(lang, 'delete'), icon: <Trash2 size={14} />, danger: true, run: () => void handleDeleteCanvas(c) },
      ];
    }
    const listToggle: MenuEntry = { key: 'list', label: t(lang, listCollapsed ? 'showCanvasList' : 'hideCanvasList'), icon: listCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />, run: toggleList };
    if (!doc) return [create, listToggle];
    const node = menu.nodeId ? nodeMap.get(menu.nodeId) : undefined;
    const history: MenuEntry[] = [
      { key: 'undo', label: t(lang, 'cv_undo'), icon: <Undo2 size={14} />, disabled: !undoStack.length, run: undo },
      { key: 'redo', label: t(lang, 'cv_redo'), icon: <Redo2 size={14} />, disabled: !redoStack.length, run: redo },
    ];
    const point = toWorld(menu.x, menu.y);
    if (node) {
      const entry = node.type === 'memo';
      return [
        ...(isBox(node) && selectedIds.length === 1 && (!entry || memos.some((m) => m.id === node.memoId)) ? [{
          key: 'edit', label: t(lang, entry ? 'cvOpenEntry' : 'cvEditText'), icon: entry ? <ExternalLink size={14} /> : <Pencil size={14} />, run: () => editNode(node),
        }] : []),
        { key: 'cut', label: t(lang, 'cutText'), icon: <Scissors size={14} />, run: () => void copySelected(true) },
        { key: 'copy', label: t(lang, 'copySelection'), icon: <Copy size={14} />, run: () => void copySelected() },
        { key: 'paste', label: t(lang, 'pasteText'), icon: <ClipboardPaste size={14} />, run: () => void pasteFromMenu(point) },
        { key: 'duplicate', label: t(lang, 'cvDuplicate'), icon: <CopyPlus size={14} />, run: duplicateSelected },
        'sep',
        ...history,
        'sep',
        { key: 'delete', label: t(lang, 'delete'), icon: <Trash2 size={14} />, danger: true, run: deleteSelected },
      ];
    }
    return [
      { key: 'text', label: t(lang, 'cvAddText'), icon: <Type size={14} />, run: () => addTextAt(point) },
      { key: 'paste', label: t(lang, 'pasteText'), icon: <ClipboardPaste size={14} />, run: () => void pasteFromMenu(point) },
      { key: 'entries', label: t(lang, 'cvAddEntry'), icon: <StickyNote size={14} />, run: () => setPanel({ id: 'entries', top: 66 }) },
      'sep',
      ...history,
      { key: 'all', label: t(lang, 'selectAllText'), icon: <TextSelect size={14} />, disabled: !doc.nodes.length, run: () => { setTool('select'); setSelectedIds(doc.nodes.map((n) => n.id)); } },
      'sep',
      { key: 'fit', label: t(lang, 'cv_fit'), icon: <Maximize2 size={14} />, run: fitView },
      {
        key: 'background', label: t(lang, 'bg'), icon: <Wallpaper size={14} />,
        submenu: BACKGROUNDS.map((b) => ({ key: b, label: t(lang, `cv_${b}`), icon: doc.background === b ? <Check size={14} /> : <span />, run: () => setBackground(b) })),
      },
      { key: 'png', label: t(lang, 'tipPng'), icon: <Download size={14} />, run: exportPNG },
      { key: 'share', label: t(lang, 'shareBtn'), icon: <Share2 size={14} />, run: () => void shareCanvas() },
      'sep',
      listToggle,
    ];
  };

  const setBackground = (background: CanvasDoc['background']) => {
    if (!doc) return;
    const updated = { ...doc, background };
    setDoc(updated);
    scheduleSave(updated);
  };

  const patchSelected = (patch: Partial<CanvasNode> | ((n: CanvasNode) => Partial<CanvasNode>), pushHistory = true) => {
    if (!doc || !selectedIds.length) return;
    commitNodes(doc.nodes.map((n) => (selectedSet.has(n.id) ? { ...n, ...(typeof patch === 'function' ? patch(n) : patch) } : n)), pushHistory);
  };

  // Dragging in the colour picker or the strength slider sends many values. Undo takes them back in one step.
  const pickingRef = React.useRef(false);
  const colourPicker = (shown: string, key: 'stroke' | 'fill', remember: (c: string) => void) => (
    <input
      type="color"
      className="swatch"
      title={t(lang, 'color')}
      aria-label={t(lang, 'color')}
      value={/^#[0-9a-f]{6}/i.test(shown) ? shown.slice(0, 7) : '#ffffff'}
      onFocus={() => { pickingRef.current = false; }}
      onClick={() => { pickingRef.current = false; }}
      onChange={(e) => {
        remember(e.target.value);
        if (anySelected) patchSelected({ [key]: e.target.value }, !pickingRef.current);
        pickingRef.current = true;
      }}
    />
  );

  const renderNode = (n: CanvasNode, isPreview = false) => {
    const display = (text: string) => starterShape(lang, doc?.id || '', n.id, text);
    const isSel = selectedSet.has(n.id) && !isPreview;
    const isSingleSel = isSel && selectedIds.length === 1;
    const isLightBg = doc?.background === 'white';
    const sc = safeColour(n.stroke) || (isLightBg ? '#1e293b' : '#e5e7eb');
    const fl = safeColour(n.fill) || 'transparent';
    const sw = n.strokeWidth || 1.8;
    const dash = n.dashed ? '6 5' : undefined;
    const textColor = textColorOf(n, isLightBg);

    if (n.type === 'arrow' || n.type === 'line') {
      const [x1, y1, x2, y2] = getEdgeEndpoints(n, nodeMap);
      const mx = (x1 + x2) / 2,
        my = (y1 + y2) / 2;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const hl = 10 + sw * 1.4;
      return (
        <g key={n.id} opacity={n.opacity ?? 1}>
          {isSel && (
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#e5a94c" strokeWidth={sw + 6} opacity={0.38} strokeLinecap="round" />
          )}
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={sc} strokeWidth={isSel ? sw + 1.2 : sw} strokeDasharray={dash} strokeLinecap="round" />
          {n.type === 'arrow' && (
            <polygon
              points={`${x2},${y2} ${x2 - hl * Math.cos(angle - 0.38)},${y2 - hl * Math.sin(angle - 0.38)} ${x2 - hl * Math.cos(angle + 0.38)},${y2 - hl * Math.sin(angle + 0.38)}`}
              fill={sc}
            />
          )}
          {n.label && (
            <g transform={`translate(${mx},${my})`}>
              <rect x={-36} y={-10} width={72} height={20} rx={5} fill="#0e1118" stroke={sc} strokeWidth={0.8} />
              <text textAnchor="middle" dominantBaseline="central" fontSize={10.5} fill="#e2e8f0" fontFamily="Inter, Segoe UI, sans-serif">
                {display(n.label)}
              </text>
            </g>
          )}
        </g>
      );
    }

    if ((n.type === 'pen' || n.type === 'highlighter') && n.pts?.length) {
      const dStr = n.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0]} ${p[1]}`).join(' ');
      return (
        <g key={n.id}>
          {isSel && (
            <path d={dStr} fill="none" stroke="#e5a94c" strokeWidth={sw + 6} opacity={0.4} strokeLinecap="round" strokeLinejoin="round" />
          )}
          <path
            d={dStr}
            fill="none"
            stroke={sc}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={n.opacity ?? (n.type === 'highlighter' ? 0.35 : 1)}
          />
        </g>
      );
    }

    const { x, y, w, h } = getBoxBounds(n);
    const fs = n.fontSize || 13.5;

    return (
      <g
        key={n.id}
        transform={`translate(${x},${y})`}
        style={{ cursor: tool === 'select' ? 'move' : 'inherit' }}
      >
        {n.type === 'text' && fl !== 'transparent' && <rect width={w} height={h} rx={9} fill={fl} />}
        {n.type === 'rect' && (
          <rect width={w} height={h} rx={9} fill={fl} stroke={sc} strokeWidth={sw} strokeDasharray={dash} />
        )}
        {n.type === 'frame' && (
          <>
            <rect width={w} height={h} rx={12} fill={fl} stroke={sc} strokeWidth={1.3} strokeDasharray="7 5" opacity={0.75} />
            <text x={12} y={-8} fontSize={12} fontWeight={600} fill={sc} fontFamily="Inter, Segoe UI, sans-serif">
              {display(n.text || t(lang, 'cv_frame'))}
            </text>
          </>
        )}
        {n.type === 'ellipse' && (
          <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} fill={fl} stroke={sc} strokeWidth={sw} strokeDasharray={dash} />
        )}
        {n.type === 'diamond' && (
          <polygon
            points={`${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`}
            fill={fl}
            stroke={sc}
            strokeWidth={sw}
            strokeDasharray={dash}
          />
        )}
        {n.type === 'memo' && (
          <>
            <rect width={w} height={h} rx={10} fill={fl} stroke={sc} strokeWidth={sw} />
            <text x={12} y={18} fontSize={10} fontWeight={600} fill="#e5a94c" fontFamily="JetBrains Mono, monospace">
              {t(lang, 'linkedMemoLabel')}
            </text>
            <foreignObject x={10} y={24} width={w - 20} height={h - 32}>
              <div style={{ fontSize: 12, lineHeight: 1.45, color: '#e2e8f0', overflow: 'hidden', fontFamily: 'Inter, Segoe UI, sans-serif' }}>
                {display(n.text || '')}
              </div>
            </foreignObject>
          </>
        )}

        {n.type !== 'frame' && n.type !== 'memo' && editingId !== n.id && (
          <foreignObject x={6} y={4} width={Math.max(10, w - 12)} height={Math.max(10, h - 8)} style={{ pointerEvents: 'none' }}>
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: textAlignOf(n),
                color: textColor,
                fontSize: fs,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                ...canvasTextStyle(n),
              }}
            >
              {display(n.text || '')}
            </div>
          </foreignObject>
        )}

        {isSel && (
          <>
            <rect
              x={-4}
              y={-4}
              width={w + 8}
              height={h + 8}
              rx={10}
              fill="rgba(229,169,76,0.06)"
              stroke="#e5a94c"
              strokeWidth={1.3}
              strokeDasharray="4 3"
              pointerEvents="none"
            />
            {isSingleSel && (
              <rect x={w - 1} y={h - 1} width={9} height={9} rx={2} fill="#e5a94c" style={{ cursor: 'nwse-resize' }} />
            )}
          </>
        )}
      </g>
    );
  };

  // Panning and zooming keep the same shapes, so React can skip all of them.
  const shapes = React.useMemo(() => {
    const nodes = doc?.nodes || [];
    return (
      <>
        {nodes.filter((n) => n.type === 'frame').map((n) => renderNode(n))}
        {nodes.filter((n) => n.type === 'arrow' || n.type === 'line').map((n) => renderNode(n))}
        {nodes.filter((n) => isBox(n) && n.type !== 'frame').map((n) => renderNode(n))}
        {nodes.filter((n) => n.type === 'pen' || n.type === 'highlighter').map((n) => renderNode(n))}
      </>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.nodes, doc?.id, doc?.background, selectedIds, editingId, tool, lang, memos, onOpenMemoChannel]);

  const low = query.trim().toLowerCase();
  const listed = low ? canvases.filter((c) => c.title.toLowerCase().includes(low)) : canvases;
  const selectCanvas = (id: string) => {
    onSelectCanvas(id);
    if (isPhone()) setListCollapsed(true);
  };

  const list = (
    <>
      <section className="docs-list canvas-list" style={{ width: listResize.size }} aria-label={t(lang, 'canvases')}>
        <header className="docs-list-head">
          <h2>{t(lang, 'canvases')}</h2>
          <button type="button" className="btn btn-primary docs-new" onClick={handleNewCanvas}>
            <Plus size={14} /> {t(lang, 'newBoard')}
          </button>
          <button type="button" className="icon-btn" title={t(lang, 'hideCanvasList')} aria-label={t(lang, 'hideCanvasList')} onClick={toggleList}>
            <PanelLeftClose size={15} />
          </button>
        </header>
        <label className="docs-search">
          <Search size={13} />
          <input value={query} placeholder={t(lang, 'searchCanvases')} aria-label={t(lang, 'searchCanvases')} onChange={(e) => setQuery(e.target.value)} />
          {query && <button type="button" aria-label={t(lang, 'clear')} onClick={() => setQuery('')}><X size={12} /></button>}
        </label>
        <div className="docs-items">
          {low && !listed.length && <div className="docs-empty">{t(lang, 'noMatches')}</div>}
          {listed.map((c) => (
            <div
              key={c.id}
              data-canvas={c.id}
              role="button"
              tabIndex={0}
              aria-current={c.id === currentId || undefined}
              className={`docs-item ${c.id === currentId ? 'active' : ''}`}
              onClick={() => selectCanvas(c.id)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget || !['Enter', ' ', 'F2'].includes(e.key)) return;
                e.preventDefault();
                if (e.key === 'F2') void handleRenameCanvas(c);
                else selectCanvas(c.id);
              }}
            >
              <div className="docs-item-title" title={c.title}>{c.title}</div>
              <div className="docs-item-meta">
                <span>{relativeDate(c.updated, lang)}</span>
                <span className="docs-item-actions">
                  <button
                    type="button"
                    title={t(lang, 'delete')}
                    aria-label={`${t(lang, 'delete')}: ${c.title}`}
                    onClick={(e) => { e.stopPropagation(); void handleDeleteCanvas(c); }}
                  >
                    <Trash2 size={12} />
                  </button>
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>
      <div
        className={`split-handle ${listResize.dragging ? 'dragging' : ''}`}
        title={t(lang, 'tipResize')}
        onPointerDown={listResize.onPointerDown}
        onDoubleClick={listResize.reset}
      />
    </>
  );

  const openListButton = listCollapsed && (
    <button type="button" className="cv-tool-btn" title={t(lang, 'showCanvasList')} aria-label={t(lang, 'showCanvasList')} onClick={toggleList}>
      <PanelLeftOpen size={16} />
    </button>
  );

  const renderBoard = (doc: CanvasDoc) => {
    const vp = doc.viewport;
    const bgStyle: React.CSSProperties =
      doc.background === 'white'
        ? { backgroundColor: '#f8fafc', backgroundImage: 'radial-gradient(rgba(15,23,42,0.14) 1px, transparent 1px)', backgroundSize: `${22 * vp.zoom}px ${22 * vp.zoom}px`, backgroundPosition: `${vp.x}px ${vp.y}px` }
        : doc.background === 'dots'
        ? { backgroundColor: '#090b0f', backgroundImage: 'radial-gradient(rgba(255,255,255,0.11) 1px, transparent 1px)', backgroundSize: `${22 * vp.zoom}px ${22 * vp.zoom}px`, backgroundPosition: `${vp.x}px ${vp.y}px` }
        : doc.background === 'grid'
        ? {
            backgroundColor: '#090b0f',
            backgroundImage: `linear-gradient(rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px)`,
            backgroundSize: `${28 * vp.zoom}px ${28 * vp.zoom}px`,
            backgroundPosition: `${vp.x}px ${vp.y}px`,
          }
        : { backgroundColor: '#090b0f' };

    const editingNode = editingId ? nodeMap.get(editingId) : null;
    const finishTextEdit = (keep = true) => {
      const text = keep ? editingText : editingNode?.text || '';
      const field = editFieldRef.current;
      const changed = !!editingNode && keep && text !== starterShape(lang, doc.id, editingNode.id, editingNode.text || '');
      let h = editingNode?.h || 56;
      if (editingNode && editingNode.type !== 'frame' && field && keep && (changed || formattedRef.current)) {
        // A box too small for its text would cut it off, so it grows. Zoomed out, the field has larger letters than
        // the box, so the text is measured in a copy that is as wide as the box and has its letter size.
        const copy = field.cloneNode() as HTMLTextAreaElement;
        copy.value = text;
        Object.assign(copy.style, {
          visibility: 'hidden', width: `${Math.max(22, editingNode.w || 140)}px`, height: '0', minHeight: '0',
          border: '0', padding: '0 6px', fontSize: `${editingNode.fontSize || 13.5}px`,
        });
        field.after(copy);
        h = Math.max(h, copy.scrollHeight + 8);
        copy.remove();
      }
      if (editingNode?.type === 'text' && !text.trim()) {
        // A text without words cannot be seen or clicked, so it does not stay on the board.
        commitNodes(doc.nodes.filter((n) => n.id !== editingNode.id), Boolean(editingNode.text));
        setSelectedIds([]);
      } else if (editingNode && (changed || h > (editingNode.h || 56))) {
        commitNodes(doc.nodes.map(n => n.id === editingNode.id ? { ...n, text, h } : n));
      }
      setEditingId(null);
    };
    const patchEditing = (patch: Partial<CanvasNode>, pushHistory = true) => {
      if (!('stroke' in patch || 'textColor' in patch)) formattedRef.current = true; // a colour takes no room
      commitNodes((nodes) => nodes.map((n) => (n.id === editingId ? { ...n, ...patch } : n)), pushHistory);
    };

    const shownStroke = safeColour(sampleSelected?.stroke) || stroke;
    const shownFill = safeColour(sampleSelected?.fill) || fill;
    // Labels are often selected together with the shapes, so take the first one that has a fill.
    const strengthOf = anySelected ? doc.nodes.find((n) => selectedSet.has(n.id) && colourParts(n.fill || '')[3])?.fill || '' : fill;
    const isDashed = sampleSelected?.dashed ?? dashed;
    const panelButton = (id: Panel, label: string, icon: React.ReactNode) => (
      <button
        type="button"
        className={`cv-tool-btn ${panel?.id === id ? 'active' : ''}`}
        title={label}
        aria-label={label}
        aria-expanded={panel?.id === id}
        onClick={(e) => {
          const top = e.currentTarget.offsetTop - (e.currentTarget.parentElement?.scrollTop || 0);
          setPanel(panel?.id === id ? null : { id, top });
        }}
      >
        {icon}
      </button>
    );
    const saveLabel = t(lang, saveState === 'saved' ? 'synced' : 'docUnsaved');

    return (
      <>
        {conflict && conflict.id === doc.id && (
          <SaveConflict
            lang={lang}
            message={t(lang, 'canvasConflict')}
            updated={conflict.updated}
            preview={t(lang, 'canvasItems').replace('{n}', String(conflict.nodes.length))}
            onMine={() => saves.keepMine(doc.id)}
            onOther={() => {
              const other = saves.keepOther(doc.id);
              // Undo brings the replaced drawing back.
              if (other) showOther({ ...other, viewport: doc.viewport }, [doc.nodes]);
            }}
          />
        )}

        <div className="canvas-body">
          {/* Side bar: style, then what can be added to or done with the canvas */}
          <div className="canvas-bar" role="toolbar" aria-orientation="vertical" aria-label={t(lang, 'canvas')}>
            {openListButton}
            {openListButton && <div className="cv-divider" />}
            {panelButton('stroke', t(lang, 'stroke'), <span className="cv-chip stroke" style={{ borderColor: shownStroke }} />)}
            {panelButton('fill', t(lang, 'fill'), <span className="cv-chip" style={{ background: shownFill === 'transparent' ? NO_FILL : shownFill }} />)}
            {panelButton('width', t(lang, 'width'), (
              <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeLinecap="round" aria-hidden>
                <path d="M2 3h12" strokeWidth="1" /><path d="M2 7.5h12" strokeWidth="2" /><path d="M2 12.5h12" strokeWidth="3.2" />
              </svg>
            ))}
            {panelButton('font', t(lang, 'font'), <ALargeSmall size={17} />)}
            {panelButton('background', t(lang, 'bg'), <Wallpaper size={16} />)}
            <div className="cv-divider" />
            {hasSpeechToText ? (
              // A new board gets a new button, so the words never land on another board than they were meant for.
              <MicButton key={doc.id} look="cv-tool-btn" iconSize={16} label={t(lang, 'voiceBox')} onText={dropVoiceBox} whole keep />
            ) : (
              <button type="button" className="cv-tool-btn" title={t(lang, 'voiceBox')} aria-label={t(lang, 'voiceBox')}
                onClick={() => onToast(t(lang, 'voiceNoEngine'))}>
                <Mic size={16} />
              </button>
            )}
            {panelButton('entries', t(lang, 'memosDrawer'), <StickyNote size={16} />)}
            <button type="button" className="cv-tool-btn" title={t(lang, 'shareBtn')} aria-label={t(lang, 'shareBtn')} onClick={() => void shareCanvas()}>
              <Share2 size={15} />
            </button>
            <button type="button" className="cv-tool-btn" title={t(lang, 'tipPng')} aria-label={t(lang, 'tipPng')} onClick={exportPNG}>
              <Download size={16} />
            </button>
            {anySelected && (
              <>
                <div className="cv-divider" />
                <span className="cv-count" title={`${selectedIds.length} ${t(lang, 'selected')}`}>{selectedIds.length}</span>
                <button type="button" className="cv-tool-btn" title={t(lang, 'copy')} aria-label={t(lang, 'copy')} onClick={duplicateSelected}>
                  <Copy size={15} />
                </button>
                <button type="button" className="cv-tool-btn danger" title={t(lang, 'del')} aria-label={t(lang, 'del')} onClick={deleteSelected}>
                  <Trash2 size={15} />
                </button>
              </>
            )}
          </div>

          {/* Main Infinite SVG Canvas */}
          <div className="canvas-stage" style={bgStyle}>
            {/* Floating Top Tool Bar */}
            <div className="canvas-floating-tools">
              {(
                [
                  ['select', MousePointer2, '(V) · Ctrl+A'],
                  ['hand', Hand, '(H / Space)'],
                  ['rect', Square, '(R)'],
                  ['diamond', Diamond, '(D)'],
                  ['ellipse', Circle, '(O)'],
                  ['arrow', ArrowUpRight, '(A)'],
                  ['line', Minus, '(L)'],
                  ['pen', Pen, '(P)'],
                  ['highlighter', Highlighter, '(M)'],
                  ['text', Type, '(T)'],
                  ['frame', Frame, '(F)'],
                  ['eraser', Eraser, '(E)'],
                ] as const
              ).map(([id, Icon, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`cv-tool-btn ${tool === id ? 'active' : ''}`}
                  title={t(lang, `cv_${id}`) + ' ' + label}
                  onClick={() => setTool(id)}
                >
                  <Icon size={15} />
                </button>
              ))}
              <div className="cv-divider" />
              <button type="button" className="cv-tool-btn" title={t(lang, 'cv_undo') + ' (Ctrl+Z)'} onClick={undo}>
                <Undo2 size={15} />
              </button>
              <button type="button" className="cv-tool-btn" title={t(lang, 'cv_redo') + ' (Ctrl+Y)'} onClick={redo}>
                <Redo2 size={15} />
              </button>
            </div>

            {/* The options of the button pressed in the side bar */}
            {panel && panel.id !== 'entries' && (
              <div className="canvas-flyout" style={{ top: `clamp(8px, ${panel.top}px, calc(100% - 170px))` }}>
                {panel.id === 'stroke' && (
                  <>
                    <div className="canvas-flyout-title">{t(lang, 'stroke')}</div>
                    <div className="swatch-row">
                      {STROKE_SWATCHES.map((c) => (
                        <button
                          key={c}
                          type="button"
                          aria-label={c}
                          aria-pressed={shownStroke === c}
                          className={`swatch ${shownStroke === c ? 'active' : ''}`}
                          style={{ background: c }}
                          onClick={() => {
                            setStroke(c);
                            if (anySelected) patchSelected({ stroke: c });
                          }}
                        />
                      ))}
                      {colourPicker(shownStroke, 'stroke', setStroke)}
                    </div>
                  </>
                )}
                {panel.id === 'fill' && (
                  <>
                    <div className="canvas-flyout-title">{t(lang, 'fill')}</div>
                    <div className="swatch-row">
                      {FILL_SWATCHES.map((c) => (
                        <button
                          key={c}
                          type="button"
                          title={c === 'transparent' ? t(lang, 'cvNoFill') : undefined}
                          aria-label={c === 'transparent' ? t(lang, 'cvNoFill') : c}
                          aria-pressed={shownFill === c}
                          className={`swatch ${shownFill === c ? 'active' : ''}`}
                          style={{ background: c === 'transparent' ? NO_FILL : c }}
                          onClick={() => {
                            setFill(c);
                            if (anySelected) patchSelected({ fill: c });
                          }}
                        />
                      ))}
                      {colourPicker(shownFill, 'fill', setFill)}
                    </div>
                    <label className="canvas-flyout-title" htmlFor="cv-strength">{t(lang, 'cvStrength')}: {Math.round(colourParts(strengthOf)[3] * 100)}%</label>
                    <input
                      id="cv-strength"
                      type="range"
                      min={5}
                      max={100}
                      step={5}
                      disabled={!colourParts(strengthOf)[3]}
                      value={Math.round(colourParts(strengthOf)[3] * 100)}
                      onPointerDown={() => { pickingRef.current = false; }}
                      onKeyDown={() => { pickingRef.current = false; }}
                      onChange={(e) => {
                        const strength = Number(e.target.value) / 100;
                        // Several shapes keep their own colours.
                        if (anySelected) patchSelected((n) => (n.fill ? { fill: withStrength(n.fill, strength) } : {}), !pickingRef.current);
                        else setFill(withStrength(fill, strength));
                        pickingRef.current = true;
                      }}
                    />
                  </>
                )}
                {panel.id === 'width' && (
                  <>
                    <div className="canvas-flyout-title">{t(lang, 'width')}</div>
                    <input
                      type="range"
                      aria-label={t(lang, 'width')}
                      min={1}
                      max={6}
                      step={0.5}
                      value={sampleSelected?.strokeWidth || strokeWidth}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setStrokeWidth(v);
                        if (anySelected) patchSelected({ strokeWidth: v });
                      }}
                    />
                    <button
                      type="button"
                      className={`pill-tab ${isDashed ? 'active' : ''}`}
                      aria-pressed={isDashed}
                      onClick={() => {
                        setDashed(!isDashed);
                        if (anySelected) patchSelected({ dashed: !isDashed });
                      }}
                    >
                      {t(lang, 'dashed')}
                    </button>
                  </>
                )}
                {panel.id === 'font' && (
                  <>
                    <div className="canvas-flyout-title">{t(lang, 'font')}</div>
                    <input
                      type="range"
                      aria-label={t(lang, 'font')}
                      min={11}
                      max={34}
                      step={1}
                      value={sampleSelected?.fontSize || fontSize}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setFontSize(v);
                        if (anySelected) patchSelected({ fontSize: v });
                      }}
                    />
                  </>
                )}
                {panel.id === 'background' && (
                  <>
                    <div className="canvas-flyout-title">{t(lang, 'bg')}</div>
                    <div className="canvas-bg-options">
                      {BACKGROUNDS.map((b) => (
                        <button
                          key={b}
                          type="button"
                          className={doc.background === b ? 'active' : ''}
                          aria-pressed={doc.background === b}
                          onClick={() => setBackground(b)}
                        >
                          <span className={`canvas-bg-sample ${b}`} />
                          {t(lang, `cv_${b}`)}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Entries to place on the canvas */}
            {panel?.id === 'entries' && (
              <EntryPicker
                memos={memos}
                channels={channels}
                lang={lang}
                onClose={() => setPanel(null)}
                onPick={(m) => {
                  const node: CanvasNode = {
                    id: `mc_${Date.now()}`,
                    type: 'memo',
                    x: Math.round((-vp.x + 380) / vp.zoom),
                    y: Math.round((-vp.y + 200) / vp.zoom),
                    w: 240,
                    h: 108,
                    text: entryText(m).replace(/\s+/g, ' ').trim().slice(0, 140),
                    memoId: m.id,
                    stroke: '#e5a94c',
                    fill: 'rgba(24,28,38,0.95)',
                    strokeWidth: 1.5,
                  };
                  commitNodes([...doc.nodes, node]);
                  setSelectedIds([node.id]);
                }}
              />
            )}

            <svg
              ref={svgRef}
              onClick={(e) => {
                if (!textClickRef.current) return;
                textClickRef.current = false;
                addTextAt(toWorld(e.clientX, e.clientY));
              }}
              // Here and not on the shapes: a press holds the pointer to the whole canvas, so they never get a double-click.
              onDoubleClick={(e) => {
                if (tool !== 'select' || editingId) return;
                const [wx, wy] = toWorld(e.clientX, e.clientY);
                const hit = frontFirst(doc.nodes).find((n) => isBox(n) && hitTestNode(n, wx, wy, nodeMap));
                if (hit) editNode(hit);
              }}
              onPointerEnter={(e) => { pointerRef.current = [e.clientX, e.clientY]; }}
              onPointerLeave={() => { pointerRef.current = null; }}
              width="100%"
              height="100%"
              style={{
                display: 'block',
                cursor: spaceDown || tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair',
                touchAction: 'none',
                userSelect: 'none',
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            >
              <g transform={`translate(${vp.x},${vp.y}) scale(${vp.zoom})`}>
                {shapes}
                {previewNode && renderNode(previewNode, true)}
                {marquee && (
                  <rect
                    x={marquee.x}
                    y={marquee.y}
                    width={marquee.w}
                    height={marquee.h}
                    fill="rgba(229,169,76,0.12)"
                    stroke="#e5a94c"
                    strokeWidth={1.5 / vp.zoom}
                    strokeDasharray={`${5 / vp.zoom} ${4 / vp.zoom}`}
                    rx={3 / vp.zoom}
                    pointerEvents="none"
                  />
                )}
              </g>
            </svg>

            {/* Inline text editor overlay for double-clicked shapes */}
            {editingNode && (() => {
              const left = vp.x + editingNode.x * vp.zoom;
              const top = vp.y + editingNode.y * vp.zoom;
              const height = Math.max(44, (editingNode.h || 56) * vp.zoom);
              const stageHeight = svgRef.current?.clientHeight || 600;
              // Above the text; below it when the tools at the top are in the way; else at the top of the canvas.
              const barPlace: React.CSSProperties = top > 170 ? { bottom: stageHeight - Math.min(top, stageHeight - 60) + 10 }
                : top + height + 110 < stageHeight ? { top: `calc(${Math.max(66, top + height + 10)}px + var(--grown, 0px))` } : { top: 66 };
              const color = textColorOf(editingNode, doc.background === 'white');
              const [r, g, b, a] = colourParts(color);
              const hex = a ? '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('') : '#e5e7eb';
              const darkText = !isLightBehind(hex, false);
              return (
                <div
                  onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) finishTextEdit(); }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') finishTextEdit(false);
                    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
                    if (e.key === 'Enter') finishTextEdit();
                    const letter = keyLetter(e);
                    if (editingNode.type === 'frame' || !['b', 'i', 'u'].includes(letter)) return;
                    e.preventDefault();
                    patchEditing(letter === 'b' ? { bold: !isBold(editingNode) } : letter === 'i' ? { italic: !editingNode.italic } : { underline: !editingNode.underline });
                  }}
                >
                  {editingNode.type !== 'frame' && (
                    <CanvasTextBar
                      node={editingNode}
                      color={hex}
                      lang={lang}
                      style={{ left: `clamp(8px, ${left}px, max(8px, 100% - 470px))`, ...barPlace }}
                      onChange={patchEditing}
                      onDone={() => editFieldRef.current?.focus()}
                    />
                  )}
                  <textarea
                    ref={editFieldRef}
                    data-height={height}
                    autoFocus
                    value={editingText}
                    onChange={(e) => setEditingText(e.target.value)}
                    style={{
                      ...canvasTextStyle(editingNode),
                      position: 'absolute',
                      left,
                      top,
                      width: Math.max(110, (editingNode.w || 140) * vp.zoom),
                      overflow: 'hidden',
                      background: darkText ? '#f8fafc' : 'rgba(13,16,23,0.95)',
                      color: hex,
                      border: '1.5px solid #e5a94c',
                      borderRadius: 8,
                      padding: 6,
                      fontSize: Math.max(12, (editingNode.fontSize || 13.5) * vp.zoom),
                      outline: 'none',
                      resize: 'none',
                      zIndex: 40,
                    }}
                  />
                </div>
              );
            })()}

            {/* Bottom Zoom Bar */}
            <div className="canvas-bottom-bar">
              <button
                type="button"
                className="cv-tool-btn"
                style={{ width: 26, height: 26 }}
                onClick={() => zoomBy(0.88)}
              >
                <ZoomOut size={13} />
              </button>
              <span style={{ minWidth: 44, textAlign: 'center', color: 'var(--text-secondary)' }}>
                {Math.round(vp.zoom * 100)}%
              </span>
              <button
                type="button"
                className="cv-tool-btn"
                style={{ width: 26, height: 26 }}
                onClick={() => zoomBy(1.12)}
              >
                <ZoomIn size={13} />
              </button>
              <button type="button" className="cv-tool-btn" style={{ width: 26, height: 26 }} title={t(lang, 'cv_fit')} onClick={fitView}>
                <Maximize2 size={13} />
              </button>
              <button
                type="button"
                className={`canvas-save-state ${saveState}`}
                title={t(lang, 'canvasSaveHint')}
                onClick={() => void saves.flush(true)}
              >
                {saveLabel}
              </button>
            </div>
          </div>
        </div>
      </>
    );
  };

  return (
    <div className="canvas-view" onContextMenu={openMenu}>
      {!listCollapsed && list}
      <div className="canvas-main">
        {doc ? renderBoard(doc) : (
          <div className="canvas-body">
            <div className="canvas-bar">{openListButton}</div>
            <div className="empty-state" style={{ flex: 1 }}>
              {!canvases.length ? (
                <>
                  <p>{t(lang, 'cv_empty')}</p>
                  <button type="button" className="btn btn-primary" onClick={handleNewCanvas}>
                    <Plus size={14} /> {t(lang, 'newBoard')}
                  </button>
                </>
              ) : loadError ? <p>{loadError}</p> : <Loader2 size={18} className="spin" />}
            </div>
          </div>
        )}
      </div>
      {menu && (
        <EntryContextMenu key={`${menu.x},${menu.y}`} x={menu.x} y={menu.y} items={menuItems()} label={menu.canvas?.title || doc?.title || t(lang, 'canvas')} backLabel={t(lang, 'menuBack')} onClose={closeMenu} />
      )}
    </div>
  );
};

/** Every entry, newest first, with a search box. A click puts the entry on the canvas. */
function EntryPicker({ memos, channels, lang, onPick, onClose }: {
  memos: Memo[]; channels: Channel[]; lang: UILanguage; onPick: (memo: Memo) => void; onClose: () => void;
}) {
  const PAGE = 40;
  const [query, setQuery] = React.useState('');
  const [shown, setShown] = React.useState(PAGE);
  const [at, setAt] = React.useState(0);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const rows = React.useMemo(() => {
    const names = new Map(channels.map((c) => [c.id, c.name]));
    return [...memos].reverse().map((memo) => {
      const text = plainText(entryText(memo)).replace(/\s+/g, ' ').trim();
      const room = names.get(memo.channel) || memo.channel;
      const day = new Date(`${memo.date}T12:00`);
      const date = Number.isNaN(day.getTime()) ? '' : day.toLocaleDateString(localeOf(lang), { day: 'numeric', month: 'short', year: 'numeric' });
      return { memo, text, room, date, find: `${text} #${room} ${memo.date} ${date}`.toLowerCase() };
    });
  }, [memos, channels, lang]);
  const found = React.useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? rows.filter((r) => words.every((w) => r.find.includes(w))) : rows;
  }, [rows, query]);
  const now = Math.min(at, Math.max(0, Math.min(found.length, shown) - 1));
  // Start a little before the first match, so the reason an entry was found is visible.
  const part = (text: string) => {
    const first = query.toLowerCase().split(/\s+/).filter(Boolean).map((w) => text.toLowerCase().indexOf(w)).filter((i) => i >= 0);
    const start = first.length && Math.min(...first) > 60 ? Math.min(...first) - 20 : 0;
    return `${start ? '…' : ''}${text.slice(start, start + 90)}${text.length > start + 90 ? '…' : ''}`;
  };
  const move = (to: number) => {
    setAt(to);
    listRef.current?.children[to]?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <div className="canvas-entries">
      <label className="docs-search">
        <Search size={13} />
        <input
          autoFocus={!isPhone()}
          value={query}
          placeholder={t(lang, 'cvSearchEntries')}
          aria-label={t(lang, 'cvSearchEntries')}
          onChange={(e) => { setQuery(e.target.value); setShown(PAGE); setAt(0); listRef.current?.scrollTo({ top: 0 }); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              move(Math.max(0, Math.min(Math.min(found.length, shown) - 1, now + (e.key === 'ArrowDown' ? 1 : -1))));
            } else if (e.key === 'Enter' && found[now]) {
              e.preventDefault();
              onPick(found[now].memo);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              if (query) setQuery('');
              else onClose();
            }
          }}
        />
        {query && <button type="button" aria-label={t(lang, 'clear')} onClick={() => setQuery('')}><X size={12} /></button>}
      </label>
      <div className="canvas-entries-hint">{t(lang, 'dropMemoHint')}</div>
      <div
        ref={listRef}
        className="canvas-entries-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (shown < found.length && el.scrollTop + el.clientHeight > el.scrollHeight - 200) setShown(shown + PAGE);
        }}
      >
        {found.slice(0, shown).map((r, i) => (
          <button key={r.memo.id} type="button" className={`canvas-entry ${query && i === now ? 'on' : ''}`} onClick={() => onPick(r.memo)}>
            <span className="canvas-entry-meta"><span>#{r.room}</span><span>{r.date}</span></span>
            <span>{part(r.text) || t(lang, 'voiceClipAttached')}</span>
          </button>
        ))}
        {!found.length && <div className="docs-empty">{t(lang, query ? 'noMatches' : 'emptyTitle')}</div>}
      </div>
    </div>
  );
}
