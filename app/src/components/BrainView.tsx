import { starterGraphLabel, starterLink } from '../lib/starter';
import React from 'react';
import {
  BookOpen,
  Eye,
  FilePlus2,
  FolderInput,
  Link2,
  PanelRightClose,
  PanelRightOpen,
  Printer,
  RefreshCw,
  Save,
  Search,
  Share2,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Channel, GraphData, GraphNode, Note, Settings } from '../types';
import { api } from '../api';
import { appConfirm } from './AppDialog';
import { MarkdownView } from './MarkdownView';
import { useTTS } from '../lib/tts';
import { useColumnResize } from '../lib/useColumnResize';
import { t } from '../lib/i18n';
import { downloadSharePack } from './SharePackModal';

interface BrainViewProps {
  notes: Note[];
  rawNotes: Note[];
  channels: Channel[];
  activeNoteId: string | null;
  settings: Settings;
  onSelectNote: (id: string | null) => void;
  onNotesChanged: () => Promise<void>;
  onOpenChannel: (slug: string) => void;
  onOpenCanvas: (slug: string) => void;
  onOpenDoc: (id: string) => void;
  onOpenDaily: (date: string) => void;
  onWikilink: (target: string) => void;
  onTag: (tag: string) => void;
  onToast: (msg: string) => void;
}

export const BrainView: React.FC<BrainViewProps> = ({
  notes,
  channels,
  rawNotes,
  activeNoteId,
  settings,
  onSelectNote,
  onNotesChanged,
  onOpenChannel,
  onOpenCanvas,
  onOpenDoc,
  onOpenDaily,
  onWikilink,
  onTag,
  onToast,
}) => {
  const [graph, setGraph] = React.useState<GraphData>({ nodes: [], edges: [] });
  const [graphError, setGraphError] = React.useState<string | null>(null);
  const [notePaneOpen, setNotePaneOpen] = React.useState(true);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const noteResize = useColumnResize({
    storageKey: 'atrium.notePaneWidth',
    defaultSize: 440,
    min: 280,
    max: () => Math.max(420, Math.round((containerRef.current?.clientWidth || window.innerWidth) * 0.78)),
    direction: 'right',
  });
  const [searchQ, setSearchQ] = React.useState('');
  const [showMemos, setShowMemos] = React.useState(true);
  const [showTags, setShowTags] = React.useState(true);
  const [showDaily, setShowDaily] = React.useState(true);
  const [localDepth, setLocalDepth] = React.useState<'global' | '1' | '2'>('global');
  const [repulsion, setRepulsion] = React.useState(320);

  const [hoveredId, setHoveredId] = React.useState<string | null>(null);
  const [focusedNodeId, setFocusedNodeId] = React.useState<string | null>(null);

  // Note Studio state
  const activeNote = React.useMemo(
    () => notes.find((n) => n.id === activeNoteId) || null,
    [notes, activeNoteId]
  );
  const [title, setTitle] = React.useState('');
  const [body, setBody] = React.useState('');
  const [noteChannel, setNoteChannel] = React.useState('ideas');
  const [previewMode, setPreviewMode] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const [showImport, setShowImport] = React.useState(false);
  const [importPath, setImportPath] = React.useState('');
  const [importing, setImporting] = React.useState(false);
  const { speakingId, speak } = useTTS();
  const lang = settings.uiLanguage || 'en';

  React.useEffect(() => {
    if (activeNote) {
      setTitle(activeNote.title);
      setBody(activeNote.body);
      setNoteChannel(activeNote.channel);
      setDirty(false);
      setFocusedNodeId(`note:${activeNote.id}`);
    }
  }, [activeNote?.id]);

  // A language switch must not discard an in-progress edit.
  React.useEffect(() => {
    if (activeNote && !dirty) {
      setTitle(activeNote.title);
      setBody(activeNote.body);
    }
  }, [lang, activeNote, dirty]);

  const reloadGraph = React.useCallback(() => {
    setGraphError(null);
    api
      .getGraph()
      .then((data) => {
        setGraph(data);
        setGraphError(null);
      })
      .catch((err) => {
        setGraphError(err?.message || 'Could not load graph');
      });
  }, []);

  React.useEffect(() => {
    reloadGraph();
  }, [notes.length, reloadGraph]);

  // Physics simulation canvas
  const cvRef = React.useRef<HTMLCanvasElement | null>(null);
  const simRef = React.useRef<{
    nodes: (GraphNode & { x: number; y: number; vx: number; vy: number })[];
    edges: { source: any; target: any; kind: string }[];
    cam: { x: number; y: number; z: number };
    dragNode: any;
    panning: boolean;
    lastMouse: [number, number];
    moved: boolean;
  }>({
    nodes: [],
    edges: [],
    cam: { x: 0, y: 0, z: 1 },
    dragNode: null,
    panning: false,
    lastMouse: [0, 0],
    moved: false,
  });

  // Compute filtered subgraph
  const filteredGraph = React.useMemo(() => {
    let allowed = graph.nodes.filter((n) => {
      if (!showMemos && n.type === 'memo') return false;
      if (!showTags && n.type === 'tag') return false;
      if (!showDaily && n.type === 'daily') return false;
      return true;
    });

    if (localDepth !== 'global' && focusedNodeId) {
      const hops = localDepth === '1' ? 1 : 2;
      const keep = new Set<string>([focusedNodeId]);
      for (let h = 0; h < hops; h++) {
        for (const e of graph.edges) {
          if (keep.has(e.source)) keep.add(e.target);
          if (keep.has(e.target)) keep.add(e.source);
        }
      }
      allowed = allowed.filter((n) => keep.has(n.id));
    }

    const idSet = new Set(allowed.map((n) => n.id));
    const edges = graph.edges.filter((e) => idSet.has(e.source) && idSet.has(e.target));
    return { nodes: allowed.map(n => ({ ...n, label: starterGraphLabel(lang, n) })), edges };
  }, [graph, lang, showMemos, showTags, showDaily, localDepth, focusedNodeId]);

  React.useEffect(() => {
    const prevMap = new Map(simRef.current.nodes.map((n) => [n.id, n]));
    const simNodes = filteredGraph.nodes.map((n, i) => {
      const old = prevMap.get(n.id);
      if (old) return { ...n, x: old.x, y: old.y, vx: old.vx, vy: old.vy };
      const angle = (i / Math.max(1, filteredGraph.nodes.length)) * Math.PI * 2;
      const radius = n.type === 'hub' ? 0 : n.type === 'channel' ? 130 : n.type === 'note' || n.type === 'doc' || n.type === 'canvas' ? 210 : 280;
      return {
        ...n,
        x: Math.cos(angle) * radius + (Math.random() - 0.5) * 35,
        y: Math.sin(angle) * radius + (Math.random() - 0.5) * 35,
        vx: 0,
        vy: 0,
      };
    });
    const byId = new Map(simNodes.map((n) => [n.id, n]));
    const simEdges = filteredGraph.edges
      .map((e) => ({ source: byId.get(e.source), target: byId.get(e.target), kind: e.kind }))
      .filter((e) => e.source && e.target);
    simRef.current.nodes = simNodes;
    simRef.current.edges = simEdges;
  }, [filteredGraph]);

  // Animation loop
  React.useEffect(() => {
    let raf = 0;
    const step = () => {
      const cv = cvRef.current;
      if (cv) {
        const dpr = window.devicePixelRatio || 1;
        const W = cv.clientWidth,
          H = cv.clientHeight;
        if (cv.width !== Math.floor(W * dpr) || cv.height !== Math.floor(H * dpr)) {
          cv.width = Math.floor(W * dpr);
          cv.height = Math.floor(H * dpr);
        }
        const ctx = cv.getContext('2d')!;
        const s = simRef.current;
        const nodes = s.nodes;
        const edges = s.edges;

        // Physics
        const kRep = repulsion * 12;
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          if (a === s.dragNode) continue;
          // Gentle centering force
          a.vx += -a.x * 0.008;
          a.vy += -a.y * 0.008;
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            let dx = a.x - b.x;
            let dy = a.y - b.y;
            let d2 = dx * dx + dy * dy + 16;
            if (d2 > 220000) continue;
            const f = kRep / d2;
            const d = Math.sqrt(d2);
            dx = (dx / d) * f;
            dy = (dy / d) * f;
            a.vx += dx;
            a.vy += dy;
            if (b !== s.dragNode) {
              b.vx -= dx;
              b.vy -= dy;
            }
          }
        }
        for (const e of edges) {
          const a = e.source,
            b = e.target;
          const targetLen = e.kind === 'hierarchy' ? 115 : e.kind === 'memo' ? 75 : 95;
          const dx = b.x - a.x,
            dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 1;
          const force = (d - targetLen) * 0.032;
          const fx = (dx / d) * force,
            fy = (dy / d) * force;
          if (a !== s.dragNode) {
            a.vx += fx;
            a.vy += fy;
          }
          if (b !== s.dragNode) {
            b.vx -= fx;
            b.vy -= fy;
          }
        }
        for (const n of nodes) {
          if (n === s.dragNode) continue;
          n.vx *= 0.84;
          n.vy *= 0.84;
          n.x += Math.max(-18, Math.min(18, n.vx));
          n.y += Math.max(-18, Math.min(18, n.vy));
        }

        // Render
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        ctx.save();
        ctx.translate(W / 2 + s.cam.x, H / 2 + s.cam.y);
        ctx.scale(s.cam.z, s.cam.z);

        const q = searchQ.trim().toLowerCase();
        const activeId = hoveredId || focusedNodeId;
        const neighbors = new Set<string>();
        if (activeId) {
          neighbors.add(activeId);
          for (const e of edges) {
            if (e.source.id === activeId) neighbors.add(e.target.id);
            if (e.target.id === activeId) neighbors.add(e.source.id);
          }
        }

        // Draw edges
        for (const e of edges) {
          const hot = activeId && (e.source.id === activeId || e.target.id === activeId);
          ctx.beginPath();
          ctx.moveTo(e.source.x, e.source.y);
          ctx.lineTo(e.target.x, e.target.y);
          ctx.strokeStyle = hot
            ? 'rgba(229,169,76,0.75)'
            : e.kind === 'wikilink'
            ? 'rgba(167,139,250,0.38)'
            : 'rgba(148,163,184,0.16)';
          ctx.globalAlpha = activeId ? (hot ? 1 : 0.16) : 1;
          ctx.lineWidth = hot ? 1.7 : e.kind === 'wikilink' ? 1.2 : 0.85;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Draw nodes
        for (const n of nodes) {
          const radius =
            n.type === 'hub' ? 13 : n.type === 'channel' ? 8.5 : n.type === 'note' || n.type === 'doc' || n.type === 'canvas' ? 7.5 : n.type === 'daily' ? 6.5 : 4.6;
          const matchQ = !q || n.label.toLowerCase().includes(q);
          const dim = (activeId && !neighbors.has(n.id)) || (q && !matchQ);

          ctx.globalAlpha = dim ? 0.18 : 1;
          ctx.beginPath();
          ctx.arc(n.x, n.y, radius + Math.min(4, (n.degree || 0) * 0.28), 0, Math.PI * 2);
          ctx.fillStyle = n.ghost ? '#334155' : n.color;
          ctx.fill();
          if (n.id === activeId || (q && matchQ)) {
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#ffffff';
            ctx.stroke();
          }

          if (n.type !== 'memo' || s.cam.z > 1.05 || n.id === activeId || (q && matchQ)) {
            ctx.font = `${n.type === 'hub' || n.type === 'channel' ? '600 11.5px' : '500 10.5px'} Inter, "Segoe UI", sans-serif`;
            ctx.fillStyle = dim ? 'rgba(203,213,225,0.35)' : '#e2e8f0';
            ctx.textAlign = 'center';
            ctx.fillText(n.label, n.x, n.y + radius + 14);
          }
        }
        ctx.restore();
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [repulsion, hoveredId, focusedNodeId, searchQ]);

  const screenToSim = (clientX: number, clientY: number) => {
    const rect = cvRef.current!.getBoundingClientRect();
    const s = simRef.current;
    return [
      (clientX - rect.left - rect.width / 2 - s.cam.x) / s.cam.z,
      (clientY - rect.top - rect.height / 2 - s.cam.y) / s.cam.z,
    ];
  };

  const findSimNode = (wx: number, wy: number) => {
    for (let i = simRef.current.nodes.length - 1; i >= 0; i--) {
      const n = simRef.current.nodes[i];
      if (Math.hypot(n.x - wx, n.y - wy) < 16) return n;
    }
    return null;
  };

  const handleGraphDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [wx, wy] = screenToSim(e.clientX, e.clientY);
    const hit = findSimNode(wx, wy);
    simRef.current.lastMouse = [e.clientX, e.clientY];
    simRef.current.moved = false;
    if (hit) simRef.current.dragNode = hit;
    else simRef.current.panning = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleGraphMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = simRef.current;
    const [wx, wy] = screenToSim(e.clientX, e.clientY);
    const dx = e.clientX - s.lastMouse[0];
    const dy = e.clientY - s.lastMouse[1];
    if (Math.hypot(dx, dy) > 3) s.moved = true;
    s.lastMouse = [e.clientX, e.clientY];

    if (s.dragNode) {
      s.dragNode.x = wx;
      s.dragNode.y = wy;
      s.dragNode.vx = 0;
      s.dragNode.vy = 0;
      return;
    }
    if (s.panning) {
      s.cam.x += dx;
      s.cam.y += dy;
      return;
    }
    const hit = findSimNode(wx, wy);
    setHoveredId(hit?.id || null);
  };

  const handleGraphUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = simRef.current;
    const clicked = !s.moved && s.dragNode ? s.dragNode : null;
    s.dragNode = null;
    s.panning = false;
    if (clicked) {
      setFocusedNodeId(clicked.id);
      if (clicked.type === 'note' && clicked.refId) onSelectNote(clicked.refId);
      else if (clicked.type === 'channel' && clicked.refId) onOpenChannel(clicked.refId);
      else if (clicked.type === 'canvas' && clicked.refId) onOpenCanvas(clicked.refId);
      else if (clicked.type === 'doc' && clicked.refId) onOpenDoc(clicked.refId);
      else if (clicked.type === 'daily' && clicked.refId) onOpenDaily(clicked.refId);
      else if (clicked.type === 'tag' && clicked.refId) onTag(clicked.refId);
      else if (clicked.type === 'concept' && clicked.refId) onWikilink(clicked.refId);
    }
  };

  const handleSaveNote = async () => {
    try {
      await saveCurrentNote();
    } catch (err: any) {
      onToast(err.message || 'Could not save this note.');
    }
  };

  const saveCurrentNote = async () => {
    const raw = rawNotes.find(n => n.id === activeNote?.id);
    const res = await api.saveNote(activeNote?.id || null, {
      title: raw && title === activeNote?.title ? raw.title : title.trim() || t(lang, 'newConcept'),
      body: raw && body === activeNote?.body ? raw.body : body,
      channel: noteChannel,
    });
    setDirty(false);
    await onNotesChanged();
    onSelectNote(res.note.id);
    reloadGraph();
    onToast(`Saved [[${res.note.title}]]`);
  };

  const handleNewNote = () => {
    onSelectNote(null);
    setTitle('');
    setBody('# ' + t(lang, 'newConcept') + '\n\n' + t(lang, 'noteBodyPh') + '\n');
    setNoteChannel(channels[0]?.id || 'ideas');
    setDirty(true);
    setPreviewMode(false);
  };

  const backlinks = React.useMemo(() => {
    if (!activeNote) return [];
    const lowTitle = activeNote.title.toLowerCase();
    const rawTitle = rawNotes.find(n => n.id === activeNote.id)?.title.toLowerCase();
    const lowId = activeNote.id.toLowerCase();
    return notes.filter(
      (n) =>
        n.id !== activeNote.id &&
        n.links.some((l) => l.toLowerCase() === lowTitle || l.toLowerCase() === rawTitle || l.toLowerCase() === lowId)
    );
  }, [notes, rawNotes, activeNote]);

  const handleImport = async () => {
    setImporting(true);
    try {
      const res = await api.importObsidian({ path: importPath, channel: noteChannel, limit: 35 });
      await onNotesChanged();
      reloadGraph();
      setShowImport(false);
      onToast(`Imported ${res.imported} notes (read-only copy)`);
    } catch (err: any) {
      onToast(err.message);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div ref={containerRef} className="brain-layout">
      {/* Interactive Force-Directed Knowledge Graph */}
      <div className="graph-stage">
        <div className="graph-hud">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '0 10px',
              height: 30,
              borderRadius: 8,
              background: 'var(--theme-rail, rgba(17,20,28,0.9))',
              border: '1px solid var(--border-strong)',
            }}
          >
            <Search size={13} style={{ color: 'var(--text-muted)' }} />
            <input
              placeholder={t(lang, 'findNode')}
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              style={{ border: 0, outline: 0, background: 'transparent', width: 135, fontSize: 12 }}
            />
          </div>
          <button type="button" className={`pill-tab ${showMemos ? 'active' : ''}`} onClick={() => setShowMemos((v) => !v)}>
            {t(lang, 'memos')}
          </button>
          <button type="button" className={`pill-tab ${showTags ? 'active' : ''}`} onClick={() => setShowTags((v) => !v)}>
            {t(lang, 'tags')}
          </button>
          <button type="button" className={`pill-tab ${showDaily ? 'active' : ''}`} onClick={() => setShowDaily((v) => !v)}>
            {t(lang, 'daily')}
          </button>
          <select
            className="lang-chip"
            value={localDepth}
            onChange={(e) => setLocalDepth(e.target.value as any)}
          >
            <option value="global">{t(lang, 'globalGraph')}</option>
            <option value="1">{t(lang, 'local1')}</option>
            <option value="2">{t(lang, 'local2')}</option>
          </select>
          <button type="button" className="pill-tab" onClick={reloadGraph} title={t(lang, 'refresh')}>
            <RefreshCw size={12.5} />
          </button>
          <button type="button" className="pill-tab" onClick={() => setShowImport(true)} title={t(lang, 'importTitle')}>
            <FolderInput size={13} /> {t(lang, 'importVault')}
          </button>
          {!notePaneOpen && (
            <button type="button" className="pill-tab active" onClick={() => setNotePaneOpen(true)} title={t(lang, 'noteStudio')}>
              <PanelRightOpen size={13} /> {t(lang, 'noteStudio')}
            </button>
          )}
        </div>

        {graphError && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'grid',
              placeItems: 'center',
              pointerEvents: 'none',
              zIndex: 8,
            }}
          >
            <div style={{ pointerEvents: 'auto', textAlign: 'center', padding: 18, borderRadius: 12, background: 'var(--theme-rail, rgba(17,20,28,0.94))', border: '1px solid var(--border-strong)' }}>
              <div style={{ color: 'var(--rose)', fontWeight: 600, marginBottom: 6 }}>{t(lang, 'graphErrorTitle')}</div>
              <div style={{ color: 'var(--text-muted)', fontSize: 12, marginBottom: 10 }}>{graphError}</div>
              <button type="button" className="btn btn-primary" onClick={reloadGraph}>
                <RefreshCw size={13} /> {t(lang, 'retry')}
              </button>
            </div>
          </div>
        )}

        <canvas
          ref={cvRef}
          style={{ width: '100%', height: '100%', display: 'block', cursor: hoveredId ? 'pointer' : 'grab' }}
          onPointerDown={handleGraphDown}
          onPointerMove={handleGraphMove}
          onPointerUp={handleGraphUp}
          onWheel={(e) => {
            e.preventDefault();
            simRef.current.cam.z = Math.max(0.35, Math.min(2.8, simRef.current.cam.z * (e.deltaY < 0 ? 1.1 : 0.91)));
          }}
        />

        <div className="graph-controls">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>{t(lang, 'nodes')}</span>
            <strong style={{ fontFamily: 'var(--font-mono)' }}>{filteredGraph.nodes.length}</strong>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>{t(lang, 'spread')}</span>
            <input
              type="range"
              min={120}
              max={680}
              value={repulsion}
              onChange={(e) => setRepulsion(Number(e.target.value))}
              style={{ width: 96, accentColor: 'var(--accent)' }}
            />
          </label>
        </div>
      </div>

      {/* Draggable Split Handle between Second Brain Graph & Note Studio */}
      {notePaneOpen && (
        <div
          className={`split-handle ${noteResize.dragging ? 'dragging' : ''}`}
          title={t(lang, 'tipResize')}
          onPointerDown={noteResize.onPointerDown}
          onDoubleClick={noteResize.reset}
        />
      )}

      {/* Right Slide-Over Note Studio */}
      {notePaneOpen && (
      <aside className="note-pane" style={{ width: noteResize.size }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 14px',
            borderBottom: '1px solid var(--border)',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <BookOpen size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>{t(lang, 'noteStudio')}</span>
          </div>
          <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
            <button type="button" className="icon-btn" title={t(lang, 'newNote')} onClick={handleNewNote}>
              <FilePlus2 size={14} />
            </button>
            <button
              type="button"
              className={`icon-btn ${previewMode ? 'active' : ''}`}
              title={t(lang, 'livePreview')}
              onClick={() => setPreviewMode((p) => !p)}
            >
              <Eye size={14} />
            </button>
            {previewMode && (
              <button type="button" className="icon-btn" title={t(lang, 'printNote')} onClick={() => window.print()}>
                <Printer size={14} />
              </button>
            )}
            <button
              type="button"
              className={`icon-btn ${speakingId === 'note_studio' ? 'active' : ''}`}
              title={t(lang, 'readAloud')}
              onClick={() => speak('note_studio', body, { rate: settings.ttsRate, voiceName: settings.ttsVoice })}
            >
              {speakingId === 'note_studio' ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>
            {activeNote && (
              <button
                type="button"
                className="icon-btn"
                title={t(lang, 'shareBtn')}
                onClick={async () => {
                  try {
                    const res = await api.shareExport({ title: activeNote.title, notes: [activeNote.id] });
                    if (!await downloadSharePack(res, lang)) return;
                    onToast(`Downloaded ${res.filename}`);
                  } catch (err: any) {
                    onToast(err.message);
                  }
                }}
              >
                <Share2 size={13.5} />
              </button>
            )}
            {activeNote && (
              <button
                type="button"
                className="icon-btn"
                title={t(lang, 'delete')}
                onClick={async () => {
                  const ok = await appConfirm({
                    context: <><BookOpen size={16} aria-hidden />{t(lang, 'brain')}</>,
                    title: t(lang, 'deleteNamed').replace('{name}', () => activeNote.title),
                    message: t(lang, 'brainDeleteImpact'),
                    confirmText: t(lang, 'delete'),
                    cancelText: t(lang, 'cancel'),
                    danger: true,
                  });
                  if (!ok) return;
                  await api.deleteNote(activeNote.id);
                  await onNotesChanged();
                  onSelectNote(null);
                  reloadGraph();
                }}
              >
                <Trash2 size={14} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              title={t(lang, 'collapseNoteStudio')}
              onClick={() => setNotePaneOpen(false)}
            >
              <PanelRightClose size={14} />
            </button>
          </div>
        </div>

        {/* Concept Note List Strip */}
        <div
          style={{
            display: 'flex',
            gap: 4,
            padding: '8px 12px',
            overflowX: 'auto',
            borderBottom: '1px solid var(--border)',
          }}
        >
          {notes.map((n) => (
            <button
              key={n.id}
              type="button"
              className={`pill-tab ${activeNote?.id === n.id ? 'active' : ''}`}
              style={{ flexShrink: 0, fontSize: 11.5 }}
              onClick={() => onSelectNote(n.id)}
            >
              {n.title}
            </button>
          ))}
        </div>

        {/* Title + Channel + Save */}
        <div style={{ padding: '12px 14px 8px', display: 'flex', flexDirection: 'column', gap: 8, borderBottom: '1px solid var(--border)' }}>
          <input
            className="field-input"
            placeholder={t(lang, 'noteTitlePh')}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setDirty(true);
            }}
            style={{ fontWeight: 600, fontSize: 14 }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <select
              className="field-select"
              style={{ flex: 1, padding: '5px 8px', fontSize: 12 }}
              value={noteChannel}
              onChange={(e) => {
                setNoteChannel(e.target.value);
                setDirty(true);
              }}
            >
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-primary" style={{ height: 30 }} onClick={handleSaveNote}>
              <Save size={13} /> {dirty ? `${t(lang, 'save')}*` : t(lang, 'saved')}
            </button>
          </div>
        </div>

        {/* Editor or Markdown Preview */}
        {previewMode ? (
          <div className="note-preview">
            <MarkdownView
              text={body}
              onWikilink={onWikilink}
              onTag={onTag}
              onChannel={onOpenChannel}
            />
          </div>
        ) : (
          <textarea
            className="note-editor-area"
            placeholder={t(lang, 'noteBodyPh')}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              setDirty(true);
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                handleSaveNote();
              }
            }}
          />
        )}

        {/* Backlinks Footer */}
        {(backlinks.length > 0 || (activeNote?.links?.length || 0) > 0) && (
          <div style={{ padding: '9px 14px', borderTop: '1px solid var(--border)', fontSize: 11.5, background: 'var(--theme-rail, rgba(12,14,19,0.5))' }}>
            {activeNote && activeNote.links.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginBottom: backlinks.length ? 6 : 0 }}>
                <span style={{ color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Link2 size={11} /> Out:
                </span>
                {activeNote.links.map((lk) => (
                  <button key={lk} type="button" className="wikilink-chip" style={{ fontSize: 11 }} onClick={() => onWikilink(lk)}>
                    {starterLink(lang, lk)}
                  </button>
                ))}
              </div>
            )}
            {backlinks.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                <span style={{ color: 'var(--text-muted)' }}>Backlinks:</span>
                {backlinks.map((b) => (
                  <button key={b.id} type="button" className="wikilink-chip" style={{ fontSize: 11 }} onClick={() => onSelectNote(b.id)}>
                    {b.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </aside>
      )}

      {showImport && (
        <div className="modal-backdrop" onClick={() => setShowImport(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>{t(lang, 'importTitle')}</span>
              <button type="button" className="icon-btn" onClick={() => setShowImport(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                {t(lang, 'importDesc')}
              </div>
              <label className="field-label">
                {t(lang, 'importFolder')}
                <input className="field-input" placeholder="C:\Path\To\Notes" value={importPath} onChange={(e) => setImportPath(e.target.value)} />
              </label>
              <label className="field-label">
                {t(lang, 'assignChannel')}
                <select className="field-select" value={noteChannel} onChange={(e) => setNoteChannel(e.target.value)}>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-ghost" onClick={() => setShowImport(false)}>
                  {t(lang, 'cancel')}
                </button>
                <button type="button" className="btn btn-primary" disabled={importing} onClick={handleImport}>
                  {importing ? t(lang, 'importing') : t(lang, 'importBtn')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
