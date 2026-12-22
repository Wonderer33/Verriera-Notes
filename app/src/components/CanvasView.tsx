import { starterShape } from '../lib/starter';
import React from 'react';
import {
  ArrowUpRight,
  Circle,
  Copy,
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
  Pen,
  Plus,
  Redo2,
  Share2,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { CanvasDoc, CanvasNode, CanvasSummary, Channel, Memo, Settings, WhisperStatus } from '../types';
import { api } from '../api';
import { appConfirm, appPrompt } from './AppDialog';
import { limitLocalRecording, resolveVoiceEngine, startBrowserDictation, type BrowserDictationController } from '../lib/voice';
import { t } from '../lib/i18n';
import { englishOnlyConflict, englishOnlyConflictMessage, liveDictationLanguage } from '../lib/languages';
import { downloadSharePack } from './SharePackModal';
import { createCanvasSaves } from '../lib/canvasSaves';
import { SaveConflict } from './SaveConflict';

const saves = createCanvasSaves((id, doc) => api.saveCanvas(id, doc));
window.addEventListener('beforeunload', (event) => {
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

const STROKE_SWATCHES = ['#e5e7eb', '#3b82f6', '#34c98b', '#e5a94c', '#f87171', '#a78bfa', '#38bdf8', '#ff0b88', '#fef200'];
const FILL_SWATCHES = [
  'transparent',
  'rgba(255,255,255,0.05)',
  'rgba(59,130,246,0.16)',
  'rgba(52,201,139,0.16)',
  'rgba(229,169,76,0.16)',
  'rgba(248,113,113,0.16)',
  'rgba(167,139,250,0.16)',
];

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
  whisper: WhisperStatus;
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
  whisper,
  pendingMemoForCanvas,
  onClearPendingMemo,
  onSelectCanvas,
  onCanvasesChanged,
  onOpenMemoChannel,
  onToast,
}) => {
  const [doc, setDoc] = React.useState<CanvasDoc | null>(null);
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
  const [showMemoPicker, setShowMemoPicker] = React.useState(false);
  const [spaceDown, setSpaceDown] = React.useState(false);
  const [recording, setRecording] = React.useState(false);
  const [transcribing, setTranscribing] = React.useState(false);
  const streamRef = React.useRef<MediaStream | null>(null);
  const recRef = React.useRef<MediaRecorder | null>(null);
  const browserRecRef = React.useRef<BrowserDictationController | null>(null);
  const recChunks = React.useRef<BlobPart[]>([]);
  const micSession = React.useRef(0);
  React.useEffect(() => () => {
    micSession.current++;
    browserRecRef.current?.stop();
    const recorder = recRef.current;
    if (recorder) {
      recorder.onstop = null;
      if (recorder.state !== 'inactive') recorder.stop();
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  const activeVoiceEngine = resolveVoiceEngine(settings, whisper);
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
    load().catch((err) => { if (current) onToast(err.message); });
    return () => { current = false; };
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
      onError: (failedDoc, err) => onToast('Could not save ' + failedDoc.title + ': ' + err.message),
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
      text: pendingMemoForCanvas.body.replace(/\s+/g, ' ').slice(0, 140),
      memoId: pendingMemoForCanvas.id,
      stroke: '#e5a94c',
      fill: 'rgba(24,28,38,0.95)',
      strokeWidth: 1.5,
    };
    commitNodes([...doc.nodes, newNode]);
    setSelectedIds([newNode.id]);
    onClearPendingMemo();
    onToast('Memo placed on canvas');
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

  const deleteSelected = () => {
    if (!doc || !selectedIds.length) return;
    const delSet = new Set(selectedIds);
    const count = delSet.size;
    commitNodes(
      doc.nodes.filter(
        (n) => !delSet.has(n.id) && !(n.fromId && delSet.has(n.fromId)) && !(n.toId && delSet.has(n.toId))
      )
    );
    setSelectedIds([]);
    onToast(`Removed ${count} item${count === 1 ? '' : 's'}`);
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

  // Keyboard shortcuts
  React.useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (editingId || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') setSpaceDown(true);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && doc) {
        e.preventDefault();
        setTool('select');
        setSelectedIds(doc.nodes.map((n) => n.id));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === 'Escape') {
        setSelectedIds([]);
        setMarquee(null);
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
      const t = map[e.key.toLowerCase()];
      if (t && !e.ctrlKey && !e.metaKey) setTool(t);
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
  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!doc || editingId) return;
    const [wx, wy] = toWorld(e.clientX, e.clientY);

    if (e.button === 1 || spaceDown || tool === 'hand') {
      dragRef.current = { mode: 'pan', startClient: [e.clientX, e.clientY], startWorld: [wx, wy], origVp: { ...doc.viewport } };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === 'eraser') {
      dragRef.current = { mode: 'erase', startClient: [e.clientX, e.clientY], startWorld: [wx, wy] };
      const hit = [...doc.nodes].reverse().find((n) => hitTestNode(n, wx, wy, nodeMap));
      if (hit) commitNodes(doc.nodes.filter((n) => n.id !== hit.id));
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

      const hit = [...doc.nodes].reverse().find((n) => hitTestNode(n, wx, wy, nodeMap));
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
      const id = `t_${Date.now()}`;
      const newText: CanvasNode = {
        id,
        type: 'text',
        x: wx,
        y: wy,
        w: 160,
        h: 36,
        text: '',
        stroke,
        fontSize: Math.max(15, fontSize),
      };
      commitNodes([...doc.nodes, newText]);
      setSelectedIds([id]);
      setEditingId(id);
      setEditingText('');
      setTool('select');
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
      const hit = [...doc.nodes].reverse().find((n) => hitTestNode(n, wx, wy, nodeMap));
      if (hit) commitNodes(doc.nodes.filter((n) => n.id !== hit.id));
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

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    if (!doc) return;
    e.preventDefault();
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const factor = e.deltaY < 0 ? 1.09 : 0.92;
    const nextZoom = Math.max(0.25, Math.min(2.6, doc.viewport.zoom * factor));
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const nx = mx - ((mx - doc.viewport.x) / doc.viewport.zoom) * nextZoom;
    const ny = my - ((my - doc.viewport.y) / doc.viewport.zoom) * nextZoom;
    const updated = { ...doc, viewport: { x: nx, y: ny, zoom: nextZoom } };
    setDoc(updated);
    scheduleSave(updated);
  };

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
    const svgBlob = new Blob([serializer.serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = svgRef.current!.clientWidth * 2;
      c.height = svgRef.current!.clientHeight * 2;
      const ctx = c.getContext('2d')!;
      ctx.scale(2, 2);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      c.toBlob((b) => {
        if (!b) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(b);
        a.download = `${doc.id}.png`;
        a.click();
      });
    };
    img.src = url;
  };

  // Adaptive Voice -> drop concept box right onto the canvas!
  const toggleVoiceBox = async () => {
    if (recording) {
      browserRecRef.current?.stop();
      browserRecRef.current = null;
      recRef.current?.stop();
      setRecording(false);
      return;
    }
    if (!doc) return;
    if (activeVoiceEngine === 'record') {
      onToast('No STT engine active — enable Browser Live Dictation or Cloud Whisper API in Settings.');
      return;
    }
    const dropVoiceBox = (text: string, label: string) => {
      const vp = doc.viewport;
      const node: CanvasNode = {
        id: `vb_${Date.now()}`,
        type: 'rect',
        x: Math.round((-vp.x + 360) / vp.zoom),
        y: Math.round((-vp.y + 220) / vp.zoom),
        w: 195,
        h: 68,
        text,
        stroke: '#e5a94c',
        fill: 'rgba(229,169,76,0.14)',
        strokeWidth: 1.8,
      };
      // The board may have changed while the recording was running.
      commitNodes((nodes) => [...nodes, node]);
      setSelectedIds([node.id]);
      onToast(`Added voice concept (${label})`);
    };

    if (activeVoiceEngine === 'browser') {
      setRecording(true);
      let collected = '';
      browserRecRef.current = startBrowserDictation(settings.whisperLanguage, {
        onText: (chunk) => {
          collected = collected ? `${collected} ${chunk}` : chunk;
        },
        onError: (msg) => onToast(msg),
        onEnd: () => {
          setRecording(false);
          browserRecRef.current = null;
          if (collected.trim()) dropVoiceBox(collected.trim(), `${liveDictationLanguage(settings.whisperLanguage).toUpperCase()} live`);
        },
      });
      onToast('Speak now — click Stop to drop the concept box');
      return;
    }

    if (activeVoiceEngine === 'local' && englishOnlyConflict(settings.whisperModel, settings.whisperLanguage)) {
      onToast(englishOnlyConflictMessage(settings.whisperModel, lang));
      return;
    }
    try {
      if (activeVoiceEngine === 'local') api.whisperWarm(settings.whisperModel).catch(() => {});
      const session = ++micSession.current;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session !== micSession.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const rec = new MediaRecorder(stream);
      recChunks.current = [];
      rec.ondataavailable = (ev) => { if (ev.data.size > 0) recChunks.current.push(ev.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recChunks.current, { type: 'audio/webm' });
        setTranscribing(true);
        try {
          const res =
            activeVoiceEngine === 'cloud'
              ? await api.cloudTranscribe(blob, { language: settings.whisperLanguage, save: false })
              : await api.whisperTranscribe(blob, {
                  language: settings.whisperLanguage,
                  model: settings.whisperModel,
                  mixed: settings.whisperMixed,
                  save: false,
                });
          if (res.text) dropVoiceBox(res.text, res.language.toUpperCase());
          if (res.truncated) onToast(t(lang, 'localTruncated'));
        } catch (err: any) {
          onToast(err.message);
        } finally {
          setTranscribing(false);
        }
      };
      recRef.current = rec;
      rec.start();
      if (activeVoiceEngine === 'local') {
        limitLocalRecording(rec, () => {
          rec.stop();
          setRecording(false);
          onToast(t(lang, 'localStopped'));
        });
      }
      setRecording(true);
    } catch (err: any) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      onToast(err.message || 'Microphone denied');
    }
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
  };

  const handleDeleteCanvas = async () => {
    if (!doc) return;
    const ok = await appConfirm({
      context: <><Frame size={16} aria-hidden />{t(lang, 'canvas')}</>,
      title: t(lang, 'deleteNamed').replace('{name}', () => doc.title),
      message: t(lang, 'canvasDeleteImpact'),
      confirmText: t(lang, 'delete'),
      cancelText: t(lang, 'cancel'),
      danger: true,
    });
    if (!ok) return;
    await saves.discard(doc.id);
    const res = await api.deleteCanvas(doc.id);
    onCanvasesChanged(res.list);
    onSelectCanvas(res.list[0]?.id || '');
  };

  const patchSelected = (patch: Partial<CanvasNode>) => {
    if (!doc || !selectedIds.length) return;
    commitNodes(doc.nodes.map((n) => (selectedSet.has(n.id) ? { ...n, ...patch } : n)));
  };

  const renderNode = (n: CanvasNode, isPreview = false) => {
    const display = (text: string) => starterShape(lang, doc?.id || '', n.id, text);
    const isSel = selectedSet.has(n.id) && !isPreview;
    const isSingleSel = isSel && selectedIds.length === 1;
    const isLightBg = doc?.background === 'white';
    const sc = n.stroke || (isLightBg ? '#1e293b' : '#e5e7eb');
    const fl = n.fill || 'transparent';
    const sw = n.strokeWidth || 1.8;
    const dash = n.dashed ? '6 5' : undefined;
    const textColor = isLightBg && (!n.stroke || n.stroke === '#e5e7eb') ? '#0f172a' : '#f1f5f9';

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
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (n.type === 'memo' && n.memoId) {
            const m = memos.find((x) => x.id === n.memoId);
            if (m) onOpenMemoChannel(m.channel);
            return;
          }
          setEditingId(n.id);
          setEditingText(display(n.text || ''));
        }}
        style={{ cursor: tool === 'select' ? 'move' : 'inherit' }}
      >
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
                justifyContent: 'center',
                textAlign: 'center',
                color: n.type === 'text' ? sc : textColor,
                fontSize: fs,
                fontWeight: n.type === 'text' ? 650 : 500,
                lineHeight: 1.3,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontFamily: 'Inter, "Segoe UI", sans-serif',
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

  if (!doc) {
    return (
      <div className="empty-state" style={{ flex: 1 }}>
        <p>{t(lang, 'cv_empty')}</p>
        <button type="button" className="btn btn-primary" onClick={handleNewCanvas}>
          <Plus size={14} /> {t(lang, 'newBoard')}
        </button>
      </div>
    );
  }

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
  const finishTextEdit = () => {
    if (editingNode && editingText !== starterShape(lang, doc.id, editingNode.id, editingNode.text || '')) {
      commitNodes(doc.nodes.map(n => n.id === editingNode.id ? { ...n, text: editingText } : n));
    }
    setEditingId(null);
  };

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
      {/* Board Selector Strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '7px 14px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--theme-rail, rgba(17,20,28,0.6))',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, overflowX: 'auto' }}>
          {canvases.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`pill-tab ${doc.id === c.id ? 'active' : ''}`}
              onClick={() => onSelectCanvas(c.id)}
            >
              {c.title}
            </button>
          ))}
          <button type="button" className="pill-tab" onClick={handleNewCanvas} title={t(lang, 'newBoard')}>
            <Plus size={13} /> {t(lang, 'newBoard')}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            {t(lang, saveState === 'unsaved' ? 'docUnsaved' : saveState === 'saving' ? 'saving' : 'synced')}
          </span>
          <button
            type="button"
            className={`pill-tab ${recording ? 'active' : ''}`}
            style={recording ? { color: '#ff8e9b', borderColor: 'rgba(242,104,120,0.4)' } : undefined}
            title={t(lang, 'voiceBox')}
            disabled={transcribing}
            onClick={toggleVoiceBox}
          >
            {transcribing ? <Loader2 size={13} /> : <Mic size={13} />}
            {recording ? t(lang, 'stop') : t(lang, 'voiceBox')}
          </button>
          <button
            type="button"
            className={`pill-tab ${showMemoPicker ? 'active' : ''}`}
            title={t(lang, 'dropMemoHint')}
            onClick={() => setShowMemoPicker((v) => !v)}
          >
            <StickyNote size={13} /> {t(lang, 'memosDrawer')}
          </button>
          <button type="button" className="pill-tab" title={t(lang, 'shareBtn')} onClick={async () => {
            try {
              const res = await api.shareExport({ title: doc.title, canvases: [doc.id] });
              if (!await downloadSharePack(res, lang)) return;
              onToast(`Downloaded ${res.filename}`);
            } catch (err: any) {
              onToast(err.message);
            }
          }}>
            <Share2 size={13} />
          </button>
          <button type="button" className="pill-tab" title={t(lang, 'tipPng')} onClick={exportPNG}>
            <Download size={13} />
          </button>
          <button type="button" className="pill-tab" title={t(lang, 'delete')} onClick={handleDeleteCanvas}>
            <Trash2 size={13} />
          </button>
        </div>
      </div>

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

        {/* Style Inspector Panel */}
        <div className="canvas-style-panel">
          <div>
            <div style={{ color: 'var(--text-muted)', marginBottom: 5, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              {t(lang, 'stroke')}
            </div>
            <div className="swatch-row">
              {STROKE_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`swatch ${(sampleSelected?.stroke || stroke) === c ? 'active' : ''}`}
                  style={{ background: c }}
                  onClick={() => {
                    setStroke(c);
                    if (anySelected) patchSelected({ stroke: c });
                  }}
                />
              ))}
            </div>
          </div>

          <div>
            <div style={{ color: 'var(--text-muted)', marginBottom: 5, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              {t(lang, 'fill')}
            </div>
            <div className="swatch-row">
              {FILL_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`swatch ${(sampleSelected?.fill || fill) === c ? 'active' : ''}`}
                  style={{ background: c === 'transparent' ? 'repeating-linear-gradient(45deg,#222 0 4px,#111 4px 8px)' : c }}
                  onClick={() => {
                    setFill(c);
                    if (anySelected) patchSelected({ fill: c });
                  }}
                />
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ color: 'var(--text-muted)' }}>{t(lang, 'width')}</span>
            <input
              type="range"
              min={1}
              max={6}
              step={0.5}
              value={sampleSelected?.strokeWidth || strokeWidth}
              onChange={(e) => {
                const v = Number(e.target.value);
                setStrokeWidth(v);
                if (anySelected) patchSelected({ strokeWidth: v });
              }}
              style={{ width: 110, accentColor: 'var(--accent)' }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ color: 'var(--text-muted)' }}>{t(lang, 'font')}</span>
            <input
              type="range"
              min={11}
              max={34}
              step={1}
              value={sampleSelected?.fontSize || fontSize}
              onChange={(e) => {
                const v = Number(e.target.value);
                setFontSize(v);
                if (anySelected) patchSelected({ fontSize: v });
              }}
              style={{ width: 110, accentColor: 'var(--accent)' }}
            />
          </div>

          <div style={{ display: 'flex', gap: 5 }}>
            <button
              type="button"
              className={`pill-tab ${(sampleSelected?.dashed ?? dashed) ? 'active' : ''}`}
              style={{ flex: 1, justifyContent: 'center' }}
              onClick={() => {
                const next = !(sampleSelected?.dashed ?? dashed);
                setDashed(next);
                if (anySelected) patchSelected({ dashed: next });
              }}
            >
              {t(lang, 'dashed')}
            </button>
            <button
              type="button"
              className="pill-tab"
              style={{ flex: 1, justifyContent: 'center' }}
              onClick={() => {
                const order: CanvasDoc['background'][] = ['dots', 'grid', 'blank', 'white'];
                const next = order[(order.indexOf(doc.background) + 1) % order.length];
                const updated = { ...doc, background: next };
                setDoc(updated);
                scheduleSave(updated);
              }}
            >
              {t(lang, 'bg')}: {t(lang, `cv_${doc.background}`)}
            </button>
          </div>

          {anySelected && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 7, borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--accent)' }}>
                <span>{selectedIds.length} {t(lang, 'selected')}</span>
                <button
                  type="button"
                  style={{ border: 0, background: 'transparent', color: 'var(--text-muted)', fontSize: 11, padding: 0 }}
                  onClick={() => setSelectedIds([])}
                >
                  {t(lang, 'clear')}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 5 }}>
                <button type="button" className="btn" style={{ flex: 1, justifyContent: 'center', height: 28, fontSize: 11.5 }} onClick={duplicateSelected}>
                  <Copy size={12} /> {t(lang, 'copy')}
                </button>
                <button type="button" className="btn btn-danger" style={{ flex: 1, justifyContent: 'center', height: 28, fontSize: 11.5 }} onClick={deleteSelected}>
                  <Trash2 size={12} /> {t(lang, 'del')}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Optional Memo Picker Drawer */}
        {showMemoPicker && (
          <div
            style={{
              position: 'absolute',
              right: 14,
              top: 66,
              width: 260,
              maxHeight: 'calc(100% - 96px)',
              overflowY: 'auto',
              background: 'var(--theme-rail, rgba(19,23,31,0.96))',
              border: '1px solid var(--border-strong)',
              borderRadius: 12,
              padding: 10,
              boxShadow: 'var(--shadow-lg)',
              zIndex: 25,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2 }}>
              {t(lang, 'dropMemoHint')}
            </div>
            {memos.slice(-18).reverse().map((m) => (
              <button
                key={m.id}
                type="button"
                className="ac-item"
                style={{ flexDirection: 'column', alignItems: 'flex-start', border: '1px solid var(--border)', background: 'rgba(255,255,255,0.02)', padding: 8 }}
                onClick={() => {
                  const node: CanvasNode = {
                    id: `mc_${Date.now()}`,
                    type: 'memo',
                    x: Math.round((-vp.x + 380) / vp.zoom),
                    y: Math.round((-vp.y + 200) / vp.zoom),
                    w: 240,
                    h: 108,
                    text: m.body.replace(/\s+/g, ' ').slice(0, 140),
                    memoId: m.id,
                    stroke: '#e5a94c',
                    fill: 'rgba(24,28,38,0.95)',
                    strokeWidth: 1.5,
                  };
                  commitNodes([...doc.nodes, node]);
                  setSelectedIds([node.id]);
                }}
              >
                <span style={{ fontSize: 10, color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>#{channels.find(c => c.id === m.channel)?.name || m.channel}</span>
                <span style={{ fontSize: 11.5, color: 'var(--text-primary)', lineHeight: 1.35 }}>
                  {m.body.slice(0, 75)}{m.body.length > 75 ? '…' : ''}
                </span>
              </button>
            ))}
          </div>
        )}

        <svg
          ref={svgRef}
          width="100%"
          height="100%"
          style={{
            display: 'block',
            cursor: spaceDown || tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair',
            touchAction: 'none',
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onWheel={handleWheel}
        >
          <g transform={`translate(${vp.x},${vp.y}) scale(${vp.zoom})`}>
            {doc.nodes.filter((n) => n.type === 'frame').map((n) => renderNode(n))}
            {doc.nodes.filter((n) => n.type === 'arrow' || n.type === 'line').map((n) => renderNode(n))}
            {doc.nodes.filter((n) => isBox(n) && n.type !== 'frame').map((n) => renderNode(n))}
            {doc.nodes.filter((n) => n.type === 'pen' || n.type === 'highlighter').map((n) => renderNode(n))}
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
        {editingNode && (
          <textarea
            autoFocus
            value={editingText}
            onChange={(e) => setEditingText(e.target.value)}
            onBlur={finishTextEdit}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setEditingId(null);
              }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                finishTextEdit();
              }
            }}
            style={{
              position: 'absolute',
              left: vp.x + editingNode.x * vp.zoom,
              top: vp.y + editingNode.y * vp.zoom,
              width: Math.max(110, (editingNode.w || 140) * vp.zoom),
              height: Math.max(44, (editingNode.h || 56) * vp.zoom),
              background: 'rgba(13,16,23,0.95)',
              color: '#fff',
              border: '1.5px solid #e5a94c',
              borderRadius: 8,
              padding: 6,
              textAlign: 'center',
              fontSize: Math.max(12, (editingNode.fontSize || 13.5) * vp.zoom),
              outline: 'none',
              resize: 'none',
              zIndex: 40,
            }}
          />
        )}

        {/* Bottom Zoom Bar */}
        <div className="canvas-bottom-bar">
          <button
            type="button"
            className="cv-tool-btn"
            style={{ width: 26, height: 26 }}
            onClick={() => setDoc({ ...doc, viewport: { ...vp, zoom: Math.max(0.25, vp.zoom * 0.88) } })}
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
            onClick={() => setDoc({ ...doc, viewport: { ...vp, zoom: Math.min(2.6, vp.zoom * 1.12) } })}
          >
            <ZoomIn size={13} />
          </button>
          <button type="button" className="cv-tool-btn" style={{ width: 26, height: 26 }} title={t(lang, 'cv_fit')} onClick={fitView}>
            <Maximize2 size={13} />
          </button>
        </div>
      </div>
    </div>
  );
};
