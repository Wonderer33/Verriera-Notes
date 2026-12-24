import React from 'react';
import {
  ArrowLeft, BookOpen, Calendar, Check, Copy, ExternalLink, Eye, FilePlus2, FileText, FolderInput, Hash, HelpCircle, Layers, Link2, Maximize, MessageSquare,
  PanelRightClose, PanelRightOpen, Plus, RefreshCw, Search, SlidersHorizontal, Sparkles, Tag, Workflow, X,
} from 'lucide-react';
import type { CanvasSummary, Category, Channel, Doc, GraphData, GraphNode, Memo, Note, Settings } from '../types';
import { api } from '../api';
import {
  DEFAULT_VIEW, LOOKS, addLink, findTarget, insideOf, linkedTo, readView, removeLink, sectionColors, sectionsOf, visibleGraph,
  type Look, type MapView,
} from '../lib/brain';
import { t, type MessageKey } from '../lib/i18n';
import { openExternalLink } from '../lib/openLink';
import { starterGraphLabel } from '../lib/starter';
import { useColumnResize } from '../lib/useColumnResize';
import { BrainMap, type BrainMapHandle } from './BrainMap';
import { BrainNote } from './BrainNote';
import { EntryContextMenu, copyToClipboard, type MenuEntry } from './EntryContextMenu';
import { MarkdownView } from './MarkdownView';
import { fieldMenuItems, menuPoint, textField } from './textMenu';
import { Modal, entryText } from './SendToDialogs';

interface BrainViewProps {
  notes: Note[];
  rawNotes: Note[];
  memos: Memo[];
  rawMemos: Memo[];
  canvases: CanvasSummary[];
  categories: Category[];
  channels: Channel[];
  activeNoteId: string | null;
  settings: Settings;
  scopeId: string;
  onSelectNote: (id: string | null) => void;
  onNotesChanged: () => Promise<void>;
  onUpdateMemo: (id: string, patch: Partial<Memo>) => Promise<void>;
  onOpenMemo: (channel: string, id: string) => void;
  onOpenChannel: (slug: string) => void;
  onOpenCanvas: (slug: string) => void;
  onOpenDoc: (id: string) => void;
  onOpenDaily: (date: string) => void;
  onWikilink: (target: string) => void;
  onTag: (tag: string) => void;
  onForAi: () => void;
  onToast: (msg: string) => void;
}

const KIND: Record<GraphNode['type'], MessageKey> = {
  section: 'brainSection', channel: 'brainRoom', note: 'brainNote', doc: 'brainDoc', canvas: 'canvas',
  memo: 'brainEntry', daily: 'brainDay', tag: 'brainTag', concept: 'brainNoPage',
};
const ICON: Record<GraphNode['type'], React.ElementType> = {
  section: Layers, channel: Hash, note: BookOpen, doc: FileText, canvas: Workflow, memo: MessageSquare, daily: Calendar, tag: Tag, concept: Link2,
};
const LOOK_NAME: Record<Look, MessageKey> = { glow: 'lookGlow', clean: 'lookClean', stars: 'lookStars' };
const VIEW_KEY = 'verriera.brainView';
const INTRO_KEY = 'verriera.brainIntroSeen';
const NEW = 'new';
/** Items whose text can hold a link. */
const canLink = (n?: GraphNode | null) => !!n && (n.type === 'memo' || n.type === 'note' || n.type === 'doc');

const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* only this time */ } };

export const BrainView: React.FC<BrainViewProps> = ({
  notes, rawNotes, memos, rawMemos, canvases, categories, channels, activeNoteId, settings, scopeId, onSelectNote, onNotesChanged,
  onUpdateMemo, onOpenMemo, onOpenChannel, onOpenCanvas, onOpenDoc, onOpenDaily, onWikilink, onTag, onForAi, onToast,
}) => {
  const lang = settings.uiLanguage || 'en';
  const [data, setData] = React.useState<GraphData | null>(null);
  const [graphError, setGraphError] = React.useState<string | null>(null);
  const [view, setView] = React.useState<MapView>(() => readView(stored(VIEW_KEY)));
  // An item on the map, a new note, or nothing: then the panel shows the start page.
  const [selected, setSelected] = React.useState<string | null>(activeNoteId ? `note:${activeNoteId}` : null);
  const [paneOpen, setPaneOpen] = React.useState(true);
  const [viewOpen, setViewOpen] = React.useState(false);
  const [intro, setIntro] = React.useState(() => stored(INTRO_KEY) !== '1');
  const [connecting, setConnecting] = React.useState<GraphNode | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [doc, setDoc] = React.useState<Doc | null>(null);
  const mapRef = React.useRef<BrainMapHandle | null>(null);
  const flushRef = React.useRef<(() => Promise<void>) | null>(null);
  const boxRef = React.useRef<HTMLDivElement | null>(null);
  const viewRef = React.useRef<HTMLDivElement | null>(null);
  const paneSize = useColumnResize({
    storageKey: 'atrium.notePaneWidth',
    defaultSize: 400,
    min: 280,
    max: () => Math.max(420, Math.round((boxRef.current?.clientWidth || window.innerWidth) * 0.78)),
    direction: 'right',
  });

  const setMap = (patch: Partial<MapView>) => setView((v) => {
    const next = { ...v, ...patch };
    store(VIEW_KEY, JSON.stringify(next));
    return next;
  });

  const reload = React.useCallback(async () => {
    try {
      const next = await api.getGraph();
      // Keeps the map still when nothing changed.
      setData((old) => old && JSON.stringify(old) === JSON.stringify(next) ? old : next);
      setGraphError(null);
    } catch (err: any) {
      setGraphError(err?.message || t(lang, 'graphErrorTitle'));
    }
  }, [lang]);
  React.useEffect(() => {
    const timer = window.setTimeout(() => void reload(), data ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [notes, rawMemos, channels, reload]);

  // Opened from somewhere else, such as search or a [[link]].
  React.useEffect(() => {
    if (activeNoteId) { setSelected(`note:${activeNoteId}`); setPaneOpen(true); }
  }, [activeNoteId]);
  React.useEffect(() => () => onSelectNote(null), []);

  React.useEffect(() => {
    if (!viewOpen) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !viewRef.current?.contains(e.target as Node)) setViewOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', close); };
  }, [viewOpen]);

  const graph = React.useMemo<GraphData>(() => {
    // Rooms and sections are named as in the sidebar.
    const named = new Map([...channels.map((c) => [`channel:${c.id}`, `#${c.name}`]), ...categories.map((c) => [`section:${c.id}`, c.name]), ['section:docs', t(lang, 'docs')]] as [string, string][]);
    return { nodes: (data?.nodes || []).map((n) => ({ ...n, label: named.get(n.id) || starterGraphLabel(lang, n) })), edges: data?.edges || [] };
  }, [data, lang, channels, categories]);
  const byId = React.useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const sections = React.useMemo(() => sectionsOf(graph), [graph]);
  const colors = React.useMemo(() => sectionColors([...categories, ...(byId.has('section:docs') ? [{ id: 'docs', color: '#7dd3fc' }] : [])]), [categories, byId]);
  const shown = React.useMemo(() => visibleGraph(graph, view, selected), [graph, view.entries, view.tags, view.dates, view.near, view.near ? selected : null]);

  const node = selected ? byId.get(selected) : undefined;
  const note = selected?.startsWith('note:') ? notes.find((n) => `note:${n.id}` === selected) : undefined;
  const memo = node?.type === 'memo' ? memos.find((m) => m.id === node.refId) : undefined;

  const select = (id: string | null, center = false) => {
    setSelected(id);
    onSelectNote(id?.startsWith('note:') ? id.slice(5) : null);
    if (id) setPaneOpen(true);
    // On a phone the list is long and scrolls with the map: go back up to what was picked.
    if (id) boxRef.current?.scrollTo({ top: 0 });
    if (id && center) window.setTimeout(() => mapRef.current?.center(id), 0);
  };

  React.useEffect(() => {
    setDoc(null);
    if (node?.type !== 'doc') return;
    let on = true;
    api.getDoc(node.refId!).then((r) => { if (on) setDoc(r.doc); }).catch((e) => onToast(e.message));
    return () => { on = false; };
  }, [node?.id, data]);

  const sectionName = (n: GraphNode) => byId.get(`section:${sections.get(n.id)}`)?.label || '';
  const roomName = (n: GraphNode) => n.type === 'memo' || n.type === 'note' || n.type === 'canvas'
    ? (byId.get(`channel:${n.group}`)?.label || '').replace(/^#/, '') : '';
  const nameOf = (n: GraphNode) => n.type === 'channel' ? n.label.replace(/^#/, '') : n.label;
  /** Where an item is, such as "Trading · Psychology". */
  const placeOf = (n: GraphNode) => (n.type === 'section' ? [] : [sectionName(n), roomName(n)]).filter(Boolean).join(' · ');
  const colorOf = (n: GraphNode) => colors[sections.get(n.id) || ''] || 'var(--text-muted)';

  // A link in the panel shows its target here. Only an unknown one is handed to the app, which makes a page for it.
  const followLink = (target: string) => {
    const found = findTarget(data || graph, target);
    if (found && found.type !== 'concept') select(found.id, true);
    else onWikilink(target);
  };

  const open = (n: GraphNode) => {
    const id = n.refId!;
    if (n.type === 'memo') onOpenMemo(n.group, id);
    else if (n.type === 'channel') onOpenChannel(id);
    else if (n.type === 'canvas') onOpenCanvas(id);
    else if (n.type === 'doc') onOpenDoc(id);
    else if (n.type === 'daily') onOpenDaily(id);
    else if (n.type === 'tag') onTag(id);
    else if (n.type === 'concept') onWikilink(id);
  };

  /** Changes the text of an entry, note or doc, starting from what is saved now. */
  const changeText = async (n: GraphNode, edit: (body: string) => string) => {
    const id = n.refId!;
    if (n.type === 'memo') {
      const m = rawMemos.find((x) => x.id === id);
      if (m && edit(m.body) !== m.body) await onUpdateMemo(id, { body: edit(m.body) });
    } else if (n.type === 'note') {
      await flushRef.current?.();
      const now = (await api.listNotes()).notes.find((x) => x.id === id);
      if (now && edit(now.body) !== now.body) {
        await api.saveNote(id, { title: now.title, body: edit(now.body), channel: now.channel, expectedUpdated: now.updated });
        await onNotesChanged();
      }
    } else if (n.type === 'doc') {
      const { doc: now } = await api.getDoc(id);
      if (edit(now.body) !== now.body) setDoc((await api.saveDoc(id, { body: edit(now.body), expectedUpdated: now.updated })).doc);
    }
    await reload();
  };

  const connect = async (from: GraphNode, to: GraphNode) => {
    setConnecting(null);
    try {
      await changeText(from, (body) => addLink(body, to.refId!, nameOf(to)));
      onToast(t(lang, 'brainConnected').replace('{name}', () => nameOf(to)));
    } catch (e: any) { onToast(e.message); }
  };

  const textOf = (n: GraphNode) => n.type === 'memo' ? rawMemos.find((m) => m.id === n.refId)?.body
    : n.type === 'note' ? rawNotes.find((x) => x.id === n.refId)?.body
      : n.type === 'doc' && doc?.id === n.refId ? doc?.body : undefined;
  const namesOf = (n: GraphNode) => [n.refId!, (data?.nodes.find((x) => x.id === n.id)?.label || n.label).replace(/^#/, '')];
  /** The item whose text holds a link line between the two, so the link can be taken away again. */
  const linkHolder = (a: GraphNode, b: GraphNode): [GraphNode, GraphNode] | null => {
    for (const [x, y] of [[a, b], [b, a]] as const) {
      const body = textOf(x);
      if (body !== undefined && removeLink(body, namesOf(y)) !== body) return [x, y];
    }
    return null;
  };
  const disconnect = async ([holder, target]: [GraphNode, GraphNode]) => {
    try { await changeText(holder, (body) => removeLink(body, namesOf(target))); } catch (e: any) { onToast(e.message); }
  };

  // Right-click: the app's own menu for a dot or row, a writing field, a link, or the view itself.
  const [menu, setMenu] = React.useState<{ x: number; y: number; id?: string; field?: HTMLInputElement | HTMLTextAreaElement; text?: string; href?: string } | null>(null);
  const closeMenu = React.useCallback(() => setMenu(null), []);
  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented) return;
    const at = menuPoint(e);
    if (!at) return;
    e.preventDefault();
    const target = e.target as HTMLElement;
    setMenu({
      ...at,
      field: textField(target) || undefined,
      id: target.closest<HTMLElement>('[data-node]')?.dataset.node,
      href: target.closest<HTMLAnchorElement>('a[href^="http"]')?.href,
      text: window.getSelection()?.toString().trim(),
    });
  };
  const menuNode = menu?.id ? byId.get(menu.id) : undefined;
  const menuItems = (): MenuEntry[] => {
    if (!menu) return [];
    if (menu.field) return fieldMenuItems(menu.field, lang, onToast);
    const items: MenuEntry[] = [];
    if (menu.href) {
      const href = menu.href;
      items.push(
        { key: 'openLink', label: t(lang, 'openLink'), icon: <ExternalLink size={14} />, run: () => openExternalLink(href) },
        { key: 'copyLink', label: t(lang, 'copyLink'), icon: <Link2 size={14} />, run: () => void copyToClipboard(href) },
      );
    }
    if (menu.text) {
      const text = menu.text;
      items.push({ key: 'copy', label: t(lang, 'copyText'), icon: <Copy size={14} />, run: () => void copyToClipboard(text) });
    }
    if (items.length) items.push('sep');
    if (menuNode) {
      const n = menuNode;
      items.push({ key: 'read', label: t(lang, 'brainRead'), icon: <Eye size={14} />, run: () => select(n.id, true) });
      if (n.type !== 'section') {
        items.push({
          key: 'open', label: t(lang, n.type === 'concept' ? 'brainMakePage' : 'brainOpen'),
          icon: n.type === 'concept' ? <Plus size={14} /> : <ExternalLink size={14} />, run: () => open(n),
        });
      }
      if (canLink(n)) items.push({ key: 'connect', label: t(lang, 'brainConnect'), icon: <Link2 size={14} />, run: () => setConnecting(n) });
      return items;
    }
    const tick = (key: string, label: MessageKey, on: boolean, run: () => void) => ({ key, label: t(lang, label), icon: on ? <Check size={14} /> : <span />, run });
    items.push(
      { key: 'new', label: t(lang, 'newNote'), icon: <FilePlus2 size={14} />, run: () => select(NEW) },
      'sep',
      { key: 'fit', label: t(lang, 'brainFit'), icon: <Maximize size={14} />, run: () => mapRef.current?.fit() },
      {
        key: 'view', label: t(lang, 'brainViewMenu'), icon: <SlidersHorizontal size={14} />, submenu: [
          tick('entries', 'memos', view.entries, () => setMap({ entries: !view.entries })),
          tick('tags', 'tags', view.tags, () => setMap({ tags: !view.tags })),
          tick('dates', 'brainDates', view.dates, () => setMap({ dates: !view.dates })),
          'sep',
          ...LOOKS.map((l) => tick(l, LOOK_NAME[l], view.look === l, () => setMap({ look: l }))),
        ],
      },
      { key: 'panel', label: t(lang, paneOpen ? 'brainHidePanel' : 'brainShowPanel'), icon: paneOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />, run: () => setPaneOpen(!paneOpen) },
      'sep',
      { key: 'refresh', label: t(lang, 'refreshStream'), icon: <RefreshCw size={14} />, run: () => void onNotesChanged().then(reload) },
    );
    return items;
  };

  const row = (n: GraphNode, extra?: React.ReactNode) => (
    <div key={n.id} className="brain-row" data-node={n.id}>
      <button type="button" className="brain-link" onClick={() => select(n.id, true)}>
        <span className="brain-dot" style={{ background: colorOf(n) }} aria-hidden />
        <span className="brain-name">{nameOf(n)}</span>
        <span className="brain-place">{placeOf(n) || t(lang, KIND[n.type])}</span>
      </button>
      {extra}
    </div>
  );

  const connections = (n: GraphNode) => {
    const rows = linkedTo(graph, n.id);
    if (!rows.length && !canLink(n)) return null;
    return (
      <section className="brain-links" aria-label={t(lang, 'brainConnectedTo')}>
        <h3>{t(lang, 'brainConnectedTo')}{rows.length > 0 && <span>{rows.length}</span>}</h3>
        {rows.map((r) => {
          const holder = linkHolder(n, r);
          return row(r, holder && (
            <button type="button" className="icon-btn brain-cut" title={t(lang, 'brainDisconnect')} aria-label={`${t(lang, 'brainDisconnect')}: ${nameOf(r)}`}
              onClick={() => void disconnect(holder)}><X size={13} /></button>
          ));
        })}
        {!rows.length && <p className="brain-empty">{t(lang, 'brainNoLinks')}</p>}
        {canLink(n) && <button type="button" className="btn brain-small" onClick={() => setConnecting(n)}><Link2 size={13} /> {t(lang, 'brainConnect')}</button>}
      </section>
    );
  };

  const closeButton = (
    <button type="button" className="icon-btn brain-close" title={t(lang, 'brainHidePanel')} aria-label={t(lang, 'brainHidePanel')} onClick={() => setPaneOpen(false)}><PanelRightClose size={15} /></button>
  );

  const item = (n: GraphNode) => {
    const Icon = ICON[n.type];
    const inside = insideOf(graph, n.id);
    const text = memo ? entryText(memo) : doc?.id === n.refId ? doc?.body
      : n.type === 'canvas' ? canvases.find((c) => c.id === n.refId)?.description
        : n.type === 'channel' ? channels.find((c) => c.id === n.refId)?.description : '';
    const long = !!text && text.length > 2500;
    return (
      <>
        <div className="brain-head">
          <button type="button" className="icon-btn" title={t(lang, 'brainBack')} aria-label={t(lang, 'brainBack')} onClick={() => select(null)}><ArrowLeft size={15} /></button>
          <span className="brain-kind"><Icon size={13} aria-hidden /> {t(lang, KIND[n.type])}</span>
          <span className="brain-state" />
          {n.type !== 'section' && (
            <button type="button" className="btn brain-small" onClick={() => open(n)}>
              {n.type === 'concept' ? <Plus size={13} /> : <ExternalLink size={13} />} {t(lang, n.type === 'concept' ? 'brainMakePage' : 'brainOpen')}
            </button>
          )}
        </div>
        <div className="brain-scroll">
          <div className="brain-item">
            {(placeOf(n) || memo) && <div className="brain-where">{[placeOf(n), memo?.date].filter(Boolean).join(' · ')}</div>}
            {n.type !== 'memo' && <h2><span className="brain-dot" style={{ background: colorOf(n) }} aria-hidden /> {nameOf(n)}</h2>}
            {n.type === 'concept' && <p className="brain-empty">{t(lang, 'brainNoPageHint')}</p>}
            {text && <MarkdownView text={long ? text.slice(0, 2500) + '…' : text} onWikilink={followLink} onTag={onTag} onChannel={(id) => select(`channel:${id}`, true)} />}
          </div>
          {connections(n)}
          {inside.length > 0 && (
            <section className="brain-links" aria-label={t(lang, 'brainInside')}>
              <h3>{t(lang, 'brainInside')}<span>{inside.length}</span></h3>
              {inside.slice(0, 40).map((r) => row(r))}
            </section>
          )}
        </div>
      </>
    );
  };

  const home = (
    <>
      <div className="brain-head">
        <span className="brain-kind"><BookOpen size={13} aria-hidden /> {t(lang, intro ? 'secondBrain' : 'brainNotes')}</span>
        <span className="brain-state" />
        {!intro && <button type="button" className="icon-btn" title={t(lang, 'brainWhat')} aria-label={t(lang, 'brainWhat')} onClick={() => setIntro(true)}><HelpCircle size={15} /></button>}
        <button type="button" className="btn brain-small" onClick={() => select(NEW)}><FilePlus2 size={13} /> {t(lang, 'newNote')}</button>
      </div>
      <div className="brain-scroll">
        {intro && (
          <section className="brain-intro">
            <h2>{t(lang, 'introTitle')}</h2>
            <p>{t(lang, 'introWhat')}</p>
            <ol>
              <li><strong>{t(lang, 'introLook')}</strong> {t(lang, 'introLookText')}</li>
              <li><strong>{t(lang, 'introConnect')}</strong> {t(lang, 'introConnectText')}</li>
              <li><strong>{t(lang, 'introAi')}</strong> {t(lang, 'introAiText')}</li>
            </ol>
            <div className="ai-actions">
              <button type="button" className="btn btn-primary" onClick={() => { setIntro(false); store(INTRO_KEY, '1'); }}>{t(lang, 'introDone')}</button>
              <button type="button" className="btn" onClick={onForAi}><Sparkles size={13} /> {t(lang, 'forYourAi')}</button>
            </div>
          </section>
        )}
        <section className="brain-links" aria-label={t(lang, 'brainNotes')}>
          {intro && <h3>{t(lang, 'brainNotes')}<span>{notes.length}</span></h3>}
          {notes.map((n) => byId.get(`note:${n.id}`)).filter((n): n is GraphNode => !!n).map((n) => row(n))}
          {!notes.length && <p className="brain-empty">{t(lang, 'brainNoNotes')}</p>}
        </section>
      </div>
    </>
  );

  const toggle = (label: MessageKey, on: boolean, run: () => void) => (
    <label className="ai-check"><input type="checkbox" checked={on} onChange={run} />{t(lang, label)}</label>
  );

  return (
    <div ref={boxRef} className="brain-layout" onContextMenu={openMenu}>
      <div className={`graph-stage look-${view.look}`}>
        <div className="graph-hud">
          <FindBox nodes={graph.nodes} placeholder={t(lang, 'brainFind')} none={t(lang, 'brainFindNone')} render={(n) => (
            <><span className="brain-dot" style={{ background: colorOf(n) }} aria-hidden /><span className="brain-name">{nameOf(n)}</span><span className="brain-place">{placeOf(n) || t(lang, KIND[n.type])}</span></>
          )} onPick={(n) => {
            // Shows an item that the View menu hides.
            if (n.type === 'memo' && !view.entries) setMap({ entries: true });
            if (n.type === 'tag' && !view.tags) setMap({ tags: true });
            if (n.type === 'daily' && !view.dates) setMap({ dates: true });
            select(n.id, true);
          }} />
          <div ref={viewRef} className="brain-view">
            <button type="button" className={`btn brain-hud-btn ${viewOpen ? 'on' : ''}`} aria-expanded={viewOpen} aria-label={t(lang, 'brainViewMenu')} onClick={() => setViewOpen((v) => !v)}>
              <SlidersHorizontal size={13} /> <span>{t(lang, 'brainViewMenu')}</span>
            </button>
            {viewOpen && (
              <div className="brain-pop" role="group" aria-label={t(lang, 'brainViewMenu')}>
                {toggle('memos', view.entries, () => setMap({ entries: !view.entries }))}
                {toggle('tags', view.tags, () => setMap({ tags: !view.tags }))}
                {toggle('brainDates', view.dates, () => setMap({ dates: !view.dates }))}
                <label className="brain-field"><span>{t(lang, 'brainShow')}</span>
                  <select className="field-select" value={view.near} onChange={(e) => setMap({ near: Number(e.target.value) as MapView['near'] })}>
                    <option value={0}>{t(lang, 'brainAll')}</option>
                    <option value={1}>{t(lang, 'brainNear')}</option>
                    <option value={2}>{t(lang, 'brainNearer')}</option>
                  </select>
                </label>
                <label className="brain-field"><span>{t(lang, 'brainLook')}</span>
                  <select className="field-select" value={view.look} onChange={(e) => setMap({ look: e.target.value as Look })}>
                    {LOOKS.map((l) => <option key={l} value={l}>{t(lang, LOOK_NAME[l])}</option>)}
                  </select>
                </label>
                <label className="brain-field"><span>{t(lang, 'spread')}</span>
                  <input type="range" min={60} max={180} step={10} value={view.spacing} onChange={(e) => setMap({ spacing: Number(e.target.value) })} />
                </label>
                <div className="ctx-sep" />
                <button type="button" className="ctx-item" onClick={() => setMap(DEFAULT_VIEW)}><RefreshCw size={13} /> {t(lang, 'brainReset')}</button>
                <button type="button" className="ctx-item" onClick={() => { setViewOpen(false); setImporting(true); }}><FolderInput size={13} /> {t(lang, 'importVault')}</button>
              </div>
            )}
          </div>
          <span className="brain-gap" />
          <button type="button" className="btn brain-hud-btn brain-ai" aria-label={t(lang, 'forYourAi')} onClick={onForAi}><Sparkles size={13} /> <span>{t(lang, 'forYourAi')}</span></button>
          {!paneOpen && (
            <button type="button" className="btn brain-hud-btn" title={t(lang, 'brainShowPanel')} aria-label={t(lang, 'brainShowPanel')} onClick={() => setPaneOpen(true)}><PanelRightOpen size={14} /></button>
          )}
        </div>

        <BrainMap ref={mapRef} graph={shown} sections={sections} colors={colors} selected={selected} look={view.look} spacing={view.spacing} lang={lang} onSelect={(id) => select(id)} onMenu={(id, at) => setMenu({ ...at, id: id || undefined })} />

        {graphError && (
          <div className="brain-error" role="alert">
            <strong>{t(lang, 'graphErrorTitle')}</strong>
            <span>{graphError}</span>
            <button type="button" className="btn btn-primary" onClick={() => void reload()}><RefreshCw size={13} /> {t(lang, 'retry')}</button>
          </div>
        )}
      </div>

      {paneOpen && (
        <div className={`split-handle ${paneSize.dragging ? 'dragging' : ''}`} title={t(lang, 'tipResize')} onPointerDown={paneSize.onPointerDown} onDoubleClick={paneSize.reset} />
      )}
      {paneOpen && (
        <aside className="note-pane" style={{ width: paneSize.size }}>
          {closeButton}
          {selected === NEW || note ? (
            <BrainNote
              key={note?.id || NEW}
              note={note || null}
              raw={note && rawNotes.find((n) => n.id === note.id)}
              channels={channels}
              settings={settings}
              scopeId={scopeId}
              flushRef={flushRef}
              onBack={() => select(null)}
              onChanged={onNotesChanged}
              onCreated={(id) => select(`note:${id}`, true)}
              onWikilink={followLink}
              onTag={onTag}
              onOpenChannel={(id) => select(`channel:${id}`, true)}
              onToast={onToast}
            >
              {node && <div className="brain-under">{connections(node)}</div>}
            </BrainNote>
          ) : node ? item(node) : home}
        </aside>
      )}

      {connecting && (
        <ConnectDialog
          title={t(lang, 'brainConnect')}
          context={<><Link2 size={15} aria-hidden />{nameOf(connecting)}</>}
          lang={lang}
          nodes={graph.nodes.filter((n) => n.id !== connecting.id && ['note', 'memo', 'doc', 'canvas', 'channel'].includes(n.type)
            && !linkedTo(graph, connecting.id).some((x) => x.id === n.id))}
          render={(n) => <><span className="brain-dot" style={{ background: colorOf(n) }} aria-hidden /><span className="brain-name">{nameOf(n)}</span><span className="brain-place">{placeOf(n) || t(lang, KIND[n.type])}</span></>}
          onPick={(n) => void connect(connecting, n)}
          onClose={() => setConnecting(null)}
        />
      )}
      {menu && (
        <EntryContextMenu key={`${menu.x},${menu.y}`} x={menu.x} y={menu.y} items={menuItems()} label={menuNode ? nameOf(menuNode) : t(lang, 'secondBrain')} backLabel={t(lang, 'menuBack')} onClose={closeMenu} />
      )}
      {importing && (
        <ImportDialog lang={lang} channels={channels} onClose={() => setImporting(false)} onToast={onToast}
          onDone={async () => { setImporting(false); await onNotesChanged(); await reload(); }} />
      )}
    </div>
  );
};

/** Matches on every word, best names first. */
function search(nodes: GraphNode[], q: string, max: number): GraphNode[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = nodes.filter((n) => words.every((w) => n.label.toLowerCase().includes(w)));
  const starts = (n: GraphNode) => words.length > 0 && n.label.toLowerCase().replace(/^#/, '').startsWith(words[0]) ? 0 : 1;
  const kind = (n: GraphNode) => n.type === 'note' || n.type === 'doc' ? 0 : n.type === 'memo' ? 1 : 2;
  return hits.map((n, i) => ({ n, i }))
    .sort((a, b) => starts(a.n) - starts(b.n) || kind(a.n) - kind(b.n) || (a.n.type === 'memo' ? b.i - a.i : a.i - b.i))
    .slice(0, max).map((x) => x.n);
}

/** Arrow keys, Enter and Escape for a list under a text field. */
function useList(rows: GraphNode[], pick: (n: GraphNode) => void) {
  const [at, setAt] = React.useState(0);
  const now = Math.min(at, Math.max(0, rows.length - 1));
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setAt(rows.length ? (now + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length : 0);
    } else if (e.key === 'Enter' && rows[now]) {
      e.preventDefault();
      pick(rows[now]);
    }
  };
  return { now, setAt, onKeyDown };
}

function FindBox({ nodes, placeholder, none, render, onPick }: {
  nodes: GraphNode[]; placeholder: string; none: string; render: (n: GraphNode) => React.ReactNode; onPick: (n: GraphNode) => void;
}) {
  const [q, setQ] = React.useState('');
  const rows = q.trim() ? search(nodes, q, 8) : [];
  const pick = (n: GraphNode) => { setQ(''); onPick(n); };
  const list = useList(rows, pick);
  return (
    <div className="brain-find" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setQ(''); }}>
      <Search size={13} aria-hidden />
      <input placeholder={placeholder} aria-label={placeholder} value={q} onChange={(e) => { setQ(e.target.value); list.setAt(0); }}
        onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); else list.onKeyDown(e); }} />
      {q.trim() && (
        <div className="brain-pop brain-hits">
          {rows.map((n, i) => (
            <button key={n.id} type="button" className={`brain-link ${i === list.now ? 'on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(n)}>{render(n)}</button>
          ))}
          {!rows.length && <p className="brain-empty">{none}</p>}
        </div>
      )}
    </div>
  );
}

function ConnectDialog({ title, context, lang, nodes, render, onPick, onClose }: {
  title: string; context: React.ReactNode; lang: Settings['uiLanguage']; nodes: GraphNode[];
  render: (n: GraphNode) => React.ReactNode; onPick: (n: GraphNode) => void; onClose: () => void;
}) {
  const [q, setQ] = React.useState('');
  const rows = search(nodes, q, 40);
  const list = useList(rows, onPick);
  return (
    <Modal title={title} context={context} lang={lang} onClose={onClose}>
      <input className="field-input" autoFocus placeholder={t(lang, 'brainConnectPh')} aria-label={t(lang, 'brainConnectPh')} value={q}
        onChange={(e) => { setQ(e.target.value); list.setAt(0); }} onKeyDown={list.onKeyDown} />
      <div className="brain-choices">
        {rows.map((n, i) => (
          <button key={n.id} type="button" className={`brain-link ${i === list.now ? 'on' : ''}`} onClick={() => onPick(n)}>{render(n)}</button>
        ))}
        {!rows.length && <p className="brain-empty">{t(lang, 'brainFindNone')}</p>}
      </div>
    </Modal>
  );
}

function ImportDialog({ lang, channels: rooms, onClose, onDone, onToast }: {
  lang: Settings['uiLanguage']; channels: Channel[]; onClose: () => void; onDone: () => Promise<void>; onToast: (msg: string) => void;
}) {
  const channels = rooms.filter((c) => !c.archived);
  const [path, setPath] = React.useState('');
  const [channel, setChannel] = React.useState(channels[0]?.id || 'ideas');
  const [busy, setBusy] = React.useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const res = await api.importObsidian({ path, channel, limit: 35 });
      onToast(t(lang, 'brainImported').replace('{n}', String(res.imported)));
      await onDone();
    } catch (err: any) { onToast(err.message); setBusy(false); }
  };
  return (
    <Modal title={t(lang, 'importTitle')} context={<><FolderInput size={15} aria-hidden />{t(lang, 'secondBrain')}</>} lang={lang} onClose={onClose}>
      <p className="ai-text">{t(lang, 'importDesc')}</p>
      <label className="field-label">{t(lang, 'importFolder')}
        <input className="field-input" placeholder="C:\Path\To\Notes" value={path} onChange={(e) => setPath(e.target.value)} />
      </label>
      <label className="field-label">{t(lang, 'assignChannel')}
        <select className="field-select" value={channel} onChange={(e) => setChannel(e.target.value)}>
          {channels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
      </label>
      <div className="ai-actions">
        <button type="button" className="btn btn-primary" disabled={busy || !path.trim()} onClick={() => void run()}>{t(lang, busy ? 'importing' : 'importBtn')}</button>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{t(lang, 'cancel')}</button>
      </div>
    </Modal>
  );
}
