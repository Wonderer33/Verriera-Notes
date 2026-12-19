import { starterRooms, starterMemo, starterNote, starterBoard, originalMemoPatch } from './lib/starter';
import React from 'react';
import {
  Archive,
  Brain,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Home as HomeIcon,
  Inbox,
  Layers,
  Menu,
  MessageSquareText,
  MoreHorizontal,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  PenTool,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ActiveView,
  CanvasSummary,
  Channel,
  ChannelsDoc,
  Memo,
  Note,
  Settings,
  StatsData,
  WhisperStatus,
} from './types';
import { api, ApiError } from './api';
import { toIsoDate } from './lib/tts';
import { useColumnResize } from './lib/useColumnResize';
import { resolveVoiceEngine, voiceEngineBadge } from './lib/voice';
import { t } from './lib/i18n';
import { useAppearance } from './lib/appearance';
import { WHISPER_LANGUAGES } from './lib/languages';
import {
  enqueueOfflineMemo,
  flushSyncQueue,
  recoveryDownload,
  requestPersistence,
  getPendingSyncCount,
  isNetworkError,
  queuedMemosAsOptimistic,
} from './lib/sync';
import { StreamView } from './components/StreamView';
import { BrainView } from './components/BrainView';
import { CanvasView } from './components/CanvasView';
import { CalendarView } from './components/CalendarView';
import { HeatmapCalendar } from './components/HeatmapCalendar';
import { ScreenPenOverlay } from './components/ScreenPenOverlay';
import { CommandPalette } from './components/CommandPalette';
import { SettingsModal } from './components/SettingsModal';
import { ChannelContextMenu } from './components/ChannelContextMenu';
import { SharePackModal, triggerDownload } from './components/SharePackModal';
import { DEFAULT_HOME_CONFIG, HomeView } from './components/HomeView';
import { PairScreen } from './components/PairScreen';
import { AppDialogHost, appConfirm, appPrompt } from './components/AppDialog';
import { VerrieraLogo } from './components/VerrieraLogo';

const CHANNEL_COLORS = ['#e5a94c', '#f59e0b', '#34c98b', '#10b981', '#2dd4bf', '#38bdf8', '#60a5fa', '#818cf8', '#a78bfa', '#c084fc', '#f26878'];

const DEFAULT_STATS: StatsData = {
  heatmap: {},
  tags: [],
  channelCounts: {},
  totals: { memos: 0, today: 0, notes: 0, canvases: 0, openTasks: 0, doneTasks: 0 },
};

const DEFAULT_SETTINGS: Settings = {
  uiLanguage: 'en',
  richLinkPreviews: false,
  startupScreen: 'home',
  homeConfig: DEFAULT_HOME_CONFIG,
  voiceEngine: 'auto',
  whisperModel: 'large-v3',
  whisperLanguage: 'auto',
  whisperMixed: true,
  saveAudioClips: true,
  streamOrder: 'chat',
  accent: 'amber',
  userName: 'Wanderer',
  ttsRate: 1.0,
  screenPenShortcut: 'Alt+P',
};

const DEFAULT_WHISPER: WhisperStatus = {
  available: false,
  cuda: false,
  loaded: false,
  loading: false,
  activeModel: 'large-v3',
  device: '',
  models: [],
  languages: ['auto', ...WHISPER_LANGUAGES],
  error: '',
};

export function App() {
  const [loaded, setLoaded] = React.useState(false);
  const [needsPair, setNeedsPair] = React.useState(false);
  const [pairInitialPin, setPairInitialPin] = React.useState<string>('');
  const [syncing, setSyncing] = React.useState(false);
  const [syncVersion, setSyncVersion] = React.useState(0);
  const [pendingSyncCount, setPendingSyncCount] = React.useState<number>(() => getPendingSyncCount());
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const [view, setView] = React.useState<ActiveView>('home');
  const [rawChannelsDoc, setChannelsDoc] = React.useState<ChannelsDoc>({ categories: [], channels: [] });
  const [rawMemos, setMemos] = React.useState<Memo[]>([]);
  const [rawNotes, setNotes] = React.useState<Note[]>([]);
  const [rawCanvases, setCanvases] = React.useState<CanvasSummary[]>([]);
  const [stats, setStats] = React.useState<StatsData>(DEFAULT_STATS);
  const [settings, setSettings] = React.useState<Settings>(DEFAULT_SETTINGS);
  const lang = settings.uiLanguage || 'en';
  const channelsDoc = React.useMemo(() => starterRooms(lang, rawChannelsDoc), [lang, rawChannelsDoc]);
  const memos = React.useMemo(() => rawMemos.map(m => starterMemo(lang, m)), [lang, rawMemos]);
  const notes = React.useMemo(() => rawNotes.map(n => starterNote(lang, n)), [lang, rawNotes]);
  const canvases = React.useMemo(() => rawCanvases.map(c => starterBoard(lang, c)), [lang, rawCanvases]);
  const [whisper, setWhisper] = React.useState<WhisperStatus>(DEFAULT_WHISPER);
  const [vaultPath, setVaultPath] = React.useState('');
  const [screenPenAvailable, setScreenPenAvailable] = React.useState(false);

  const [activeChannelId, setActiveChannelId] = React.useState<string>('inbox');
  const [activeNoteId, setActiveNoteId] = React.useState<string | null>(null);
  const [activeCanvasId, setActiveCanvasId] = React.useState<string | null>(null);
  const [filterByDate, setFilterByDate] = React.useState(() => {
    try { return localStorage.getItem('atrium.streamCalendar') === 'filter'; }
    catch { return false; }
  });
  const [streamDay, setStreamDay] = React.useState<{ date: string } | null>(null);
  React.useEffect(() => { setStreamDay(null); }, [activeChannelId, view]);
  const [calendarKind, setCalendarKind] = React.useState<'task' | 'event'>();
  React.useEffect(() => { if (view !== 'calendar') setCalendarKind(undefined); }, [view]);
  const [calendarDate, setCalendarDate] = React.useState<string>(toIsoDate(new Date()));
  const [selectedTag, setSelectedTag] = React.useState<string | null>(null);

  const [collapsedCats, setCollapsedCats] = React.useState<Record<string, boolean>>({});
  const [railCollapsed, setRailCollapsed] = React.useState(false);
  const [drawerOpen, setDrawerOpen] = React.useState(true);
  const railResize = useColumnResize({
    storageKey: 'atrium.railWidth',
    defaultSize: 248,
    min: 185,
    max: 400,
    direction: 'left',
  });
  const drawerResize = useColumnResize({
    storageKey: 'atrium.drawerWidth',
    defaultSize: 268,
    min: 210,
    max: 440,
    direction: 'right',
  });
  const [penActive, setPenActive] = React.useState(false);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [shareOpen, setShareOpen] = React.useState(false);
  const [droppedPack, setDroppedPack] = React.useState<any | null>(null);
  const [pendingMemoForCanvas, setPendingMemoForCanvas] = React.useState<Memo | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);

  // Add / Edit / Context menu state for channels
  const [addChCat, setAddChCat] = React.useState<string | null>(null);
  const [newChName, setNewChName] = React.useState('');
  const [newChDesc, setNewChDesc] = React.useState('');
  const supportsRefreshMenu = view === 'home' || view === 'stream';
  const [refreshMenu, setRefreshMenu] = React.useState<{ x: number; y: number } | null>(null);
  const refreshButton = React.useRef<HTMLButtonElement>(null);

  React.useLayoutEffect(() => {
    const button = refreshButton.current;
    if (!refreshMenu || !button) return;
    const menu = button.parentElement!;
    menu.style.left = Math.max(4, Math.min(refreshMenu.x, window.innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(refreshMenu.y, window.innerHeight - menu.offsetHeight - 4)) + 'px';
    button.focus({ preventScroll: true });
    const close = () => setRefreshMenu(null);
    const outside = (e: PointerEvent) => { if (!menu.contains(e.target as Node)) close(); };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [refreshMenu]);

  const appearance = useAppearance();
  const [ctxMenu, setCtxMenu] = React.useState<{ topBar?: boolean; channelId: string | null; x: number; y: number } | null>(null);
  const [renameCh, setRenameCh] = React.useState<{ id: string; name: string; description: string; color: string } | null>(null);
  const [deleteCh, setDeleteCh] = React.useState<Channel | null>(null);
  const [archivedOpen, setArchivedOpen] = React.useState(false);

  const showToast = React.useCallback((msg: string) => {
    setToast(msg);
  }, []);

  React.useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(id);
  }, [toast]);

  const applyBootstrapData = React.useCallback((data: any, isInitial: boolean) => {
    setSettings(data.settings);
    setChannelsDoc(data.channelsDoc);
    const count = getPendingSyncCount();
    const queued = count > 0 ? queuedMemosAsOptimistic() : [];
    setMemos(queued.length ? [...data.memos, ...queued] : data.memos);
    setPendingSyncCount(count);
    setNotes(data.notes);
    setCanvases(data.canvases);
    setStats(data.stats);
    setWhisper(data.whisper);
    setVaultPath(data.vaultPath);
    setScreenPenAvailable(data.screenPenAvailable);
    if (isInitial) {
      const qp = new URLSearchParams(window.location.search);
      const wantedCh = qp.get('channel');
      if (wantedCh && (wantedCh === 'all' || data.channelsDoc.channels.some((c: Channel) => c.id === wantedCh))) {
        setActiveChannelId(wantedCh);
        setView('stream');
      } else {
        if (data.channelsDoc.channels.length) {
          setActiveChannelId(data.channelsDoc.channels[0].id);
        }
        setView(data.settings.startupScreen === 'stream' ? 'stream' : 'home');
      }
      if (data.notes.length) setActiveNoteId(data.notes[0].id);
      if (data.canvases.length) setActiveCanvasId(data.canvases[0].id);
    } else {
      setActiveChannelId((cur) =>
        cur === 'all' || data.channelsDoc.channels.some((c: Channel) => c.id === cur)
          ? cur
          : data.channelsDoc.channels[0]?.id || 'all'
      );
      setActiveNoteId((cur) =>
        cur && data.notes.some((n: Note) => n.id === cur) ? cur : data.notes[0]?.id || null
      );
      setActiveCanvasId((cur) =>
        cur && data.canvases.some((c: CanvasSummary) => c.id === cur) ? cur : data.canvases[0]?.id || null
      );
    }
  }, []);

  const loadApp = React.useCallback(async (isInitial: boolean) => {
    try {
      const auth = await api.authStatus();
      if (auth.needsPair) {
        setNeedsPair(true);
        setLoaded(true);
        return;
      }
      setNeedsPair(false);
      // Push any queued offline entries from this device before pulling fresh PC state
      await flushSyncQueue().catch(() => {});
      const data = await api.bootstrap();
      applyBootstrapData(data, isInitial);
    } catch (err: any) {
      if (err instanceof ApiError && err.needsPair) {
        setNeedsPair(true);
      } else {
        showToast(`Backend error: ${err.message}`);
      }
    } finally {
      setLoaded(true);
    }
  }, [applyBootstrapData, showToast]);

  // Initial auth check + bootstrap (supports ?pair=123456 from QR code)
  React.useEffect(() => {
    const qp = new URLSearchParams(window.location.search);
    const pairParam = new URLSearchParams(location.hash.slice(1)).get('pair') || qp.get('pair');
    if (pairParam) {
      setPairInitialPin(pairParam.replace(/\D/g, '').slice(0, 6));
      qp.delete('pair');
      const nextUrl = `${window.location.pathname}${qp.toString() ? `?${qp.toString()}` : ''}${location.hash.startsWith('#pair=') ? '' : location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    }
    loadApp(true);
  }, [loadApp]);

  const handleSync = React.useCallback(
    async (opts?: { silent?: boolean }) => {
      if (syncing || needsPair) return;
      setSyncing(true);
      try {
        const flushed = await flushSyncQueue();
        if (flushed.needsPair) {
          setNeedsPair(true);
          return;
        }
        const data = await api.bootstrap();
        applyBootstrapData(data, false);
        setSyncVersion((v) => v + 1);
        const remaining = getPendingSyncCount();
        if (remaining !== 0) {
          if (!opts?.silent) showToast(t(lang, remaining < 0 ? 'queueError' : 'queueWarning'));
        } else if (!opts?.silent || flushed.pushed > 0) {
          showToast(
            flushed.pushed > 0
              ? `${t(settings.uiLanguage || 'en', 'syncedPushed')} ${flushed.pushed}`
              : t(settings.uiLanguage || 'en', 'syncedNow')
          );
        }
      } catch (err: any) {
        if (err instanceof ApiError && err.needsPair) {
          setNeedsPair(true);
        } else if (isNetworkError(err)) {
          if (!opts?.silent) showToast(t(settings.uiLanguage || 'en', 'offlineNow'));
        } else if (!opts?.silent) {
          showToast(`Sync failed: ${err.message}`);
        }
      } finally {
        setPendingSyncCount(getPendingSyncCount());
        setSyncing(false);
      }
    },
    [syncing, needsPair, applyBootstrapData, showToast, settings.uiLanguage]
  );

  React.useEffect(() => {
    if (getPendingSyncCount() > 0) void requestPersistence();
    const refresh = () => setPendingSyncCount(getPendingSyncCount());
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);

  // Auto-sync gently when returning to the app or regaining connectivity
  React.useEffect(() => {
    if (!loaded || needsPair) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') handleSync({ silent: true });
    };
    const onOnline = () => handleSync({ silent: false });
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [loaded, needsPair, handleSync]);

  // Global hotkeys: Ctrl+K Command Palette, Alt+P Screen Pen
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if (e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setPenActive((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeChannel =
    activeChannelId === 'all'
      ? null
      : channelsDoc.channels.find((c) => c.id === activeChannelId) || null;

  const roomDays = React.useMemo(() => {
    const days: Record<string, { count: number }> = {};
    for (const memo of memos) {
      if (activeChannel && memo.channel !== activeChannel.id) continue;
      (days[memo.date] ??= { count: 0 }).count++;
    }
    return days;
  }, [memos, activeChannel]);

  const refreshNotes = async () => {
    const res = await api.listNotes();
    setNotes(res.notes);
  };

  const handleUpdateSettings = async (patch: Partial<Settings>) => {
    setSettings((s) => ({ ...s, ...patch }));
    try {
      const saved = await api.saveSettings(patch);
      setSettings(saved);
    } catch (err: any) { showToast(err.message); }
  };

  const handleCreateMemo = async (payload: Partial<Memo> & { body: string }) => {
    try {
      const res = await api.createMemo(payload);
      setMemos((prev) => [...prev, res.memo]);
      setStats(res.stats);
      return true;
    } catch (err: any) {
      const pairRequired = err instanceof ApiError && err.needsPair;
      if (pairRequired || isNetworkError(err)) {
        let queued;
        try { queued = enqueueOfflineMemo(payload); }
        catch {
          setPendingSyncCount(getPendingSyncCount());
          throw new Error(t(lang, 'queueError'));
        }
        const { optimistic } = queued;
        if (pairRequired) setNeedsPair(true);
        setMemos((prev) => [...prev, optimistic]);
        setPendingSyncCount(getPendingSyncCount());
        showToast(t(settings.uiLanguage || 'en', 'offlineQueued'));
        return false;
      }
      throw err;
    }
  };

  const handleUpdateMemo = async (id: string, patch: Partial<Memo>) => {
    const raw = rawMemos.find(m => m.id === id);
    const res = await api.updateMemo(id, raw ? originalMemoPatch(lang, raw, patch) : patch);
    setMemos((prev) => prev.map((m) => (m.id === id ? res.memo : m)));
    setStats(res.stats);
  };

  const handleDeleteMemo = async (id: string) => {
    const res = await api.deleteMemo(id);
    setMemos((prev) => prev.filter((m) => m.id !== id));
    setStats(res.stats);
    showToast('Memo deleted');
  };

  const handleOpenChannel = (slug: string) => {
    setActiveChannelId(slug);
    setSelectedTag(null);
    setView('stream');
    setMobileMenuOpen(false);
    // Automatically clear unread indicator when opening a room
    const target = channelsDoc.channels.find((c) => c.id === slug);
    if (target?.unread) {
      api.updateChannel(slug, { unread: false }).then((res) => setChannelsDoc(res.channelsDoc)).catch(() => { });
    }
  };

  // Channel context menu handlers (Pin, Unread, Rename, Move, Fork, Archive, Export, Clear, Delete)
  const handleTogglePinChannel = async (ch: Channel) => {
    const res = await api.updateChannel(ch.id, { pinned: !ch.pinned });
    setChannelsDoc(res.channelsDoc);
    showToast(ch.pinned ? `Unpinned #${ch.name}` : `Pinned #${ch.name}`);
  };

  const handleToggleUnreadChannel = async (ch: Channel) => {
    const res = await api.updateChannel(ch.id, { unread: !ch.unread });
    setChannelsDoc(res.channelsDoc);
  };

  const handleMoveChannel = async (ch: Channel, categoryId: string) => {
    const res = await api.updateChannel(ch.id, { category: categoryId, archived: false });
    setChannelsDoc(res.channelsDoc);
    const catName = channelsDoc.categories.find((c) => c.id === categoryId)?.name || categoryId;
    showToast(`Moved #${ch.name} → ${catName}`);
  };

  const handleForkChannel = async (ch: Channel) => {
    const desired = await appPrompt({
      title: `${t(lang, 'fork')} #${ch.name}`,
      label: t(lang, 'channelName'),
      placeholder: `${ch.name}-fork`,
      defaultValue: `${ch.name}-fork`,
      confirmText: t(lang, 'fork'),
      cancelText: t(lang, 'cancel'),
    });
    if (desired === null) return;
    const res = await api.forkChannel(ch.id, desired.trim() || undefined);
    setChannelsDoc(res.channelsDoc);
    setMemos((prev) => [...prev, ...res.memos]);
    setStats(res.stats);
    setActiveChannelId(res.channel.id);
    setView('stream');
    showToast(`Forked #${ch.name} → #${res.channel.name} (${res.memos.length} entries copied)`);
  };

  const handleToggleArchiveChannel = async (ch: Channel) => {
    const nextArchived = !ch.archived;
    const res = await api.updateChannel(ch.id, { archived: nextArchived, pinned: nextArchived ? false : ch.pinned });
    setChannelsDoc(res.channelsDoc);
    if (nextArchived && activeChannelId === ch.id) {
      const next = res.channelsDoc.channels.find((c) => !c.archived && c.id !== ch.id);
      setActiveChannelId(next ? next.id : 'all');
    }
    showToast(nextArchived ? `Archived #${ch.name}` : `Restored #${ch.name}`);
  };

  const handleClearChannelMemos = async (ch: Channel) => {
    const count = stats.channelCounts[ch.id] || 0;
    const ok = await appConfirm({
      title: `${t(lang, 'clearAllMemos')} — #${ch.name}`,
      message: `Clear all ${count} entries inside #${ch.name}? This permanently deletes those files.`,
      confirmText: t(lang, 'delete'),
      cancelText: t(lang, 'cancel'),
      danger: true,
    });
    if (!ok) return;
    const res = await api.clearChannel(ch.id);
    const delSet = new Set(res.deletedMemoIds);
    setMemos((prev) => prev.filter((m) => !delSet.has(m.id)));
    setStats(res.stats);
    showToast(`Cleared #${ch.name}`);
  };

  const handleCopyChannelMarkdown = async (ch: Channel) => {
    const res = await api.exportChannel(ch.id);
    await navigator.clipboard.writeText(res.markdown);
    showToast(`Copied #${ch.name} as Markdown`);
  };

  const handleDownloadChannelMarkdown = async (ch: Channel) => {
    const res = await api.exportChannel(ch.id);
    const blob = new Blob([res.markdown], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = res.filename;
    a.click();
    showToast(`Exported ${res.filename}`);
  };

  const handleSaveRenameChannel = async () => {
    if (!renameCh || !renameCh.name.trim()) return;
    const raw = rawChannelsDoc.channels.find(c => c.id === renameCh.id);
    const shown = channelsDoc.channels.find(c => c.id === renameCh.id);
    const res = await api.updateChannel(renameCh.id, {
      name: raw && renameCh.name.trim() === shown?.name ? raw.name : renameCh.name.trim(),
      description: raw && renameCh.description.trim() === shown?.description ? raw.description : renameCh.description.trim(),
      color: renameCh.color,
    });
    setChannelsDoc(res.channelsDoc);
    setRenameCh(null);
    showToast(`Updated #${res.channel.name}`);
  };

  const handleConfirmDeleteChannel = async (purge: boolean) => {
    if (!deleteCh) return;
    const res = await api.deleteChannel(deleteCh.id, purge);
    setChannelsDoc(res.channelsDoc);
    if (res.deletedMemoIds?.length) {
      const delSet = new Set(res.deletedMemoIds);
      setMemos((prev) => prev.filter((m) => !delSet.has(m.id)));
    }
    setStats(res.stats);
    if (activeChannelId === deleteCh.id) setActiveChannelId('all');
    showToast(purge ? `Deleted #${deleteCh.name} and its entries` : `Removed #${deleteCh.name} (entries kept in vault)`);
    setDeleteCh(null);
  };

  const handleRenameCategory = async (catId: string, currentName: string) => {
    const next = await appPrompt({
      title: t(lang, 'renameCategory'),
      label: t(lang, 'categoryNameLabel'),
      defaultValue: currentName,
      confirmText: t(lang, 'save'),
      cancelText: t(lang, 'cancel'),
    });
    if (!next?.trim() || next.trim() === currentName) return;
    const res = await api.updateCategory(catId, { name: next.trim() });
    setChannelsDoc(res.channelsDoc);
    showToast(`Renamed category to ${next.trim()}`);
  };

  const renderChannelRow = (ch: Channel, fallbackColor: string) => {
    const count = stats.channelCounts[ch.id] || 0;
    const isActive = view === 'stream' && activeChannelId === ch.id;
    const menuOpen = ctxMenu?.channelId === ch.id;
    return (
      <div
        key={ch.id}
        className={`ch-row ${isActive ? 'active' : ''} ${menuOpen ? 'menu-open' : ''}`}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ channelId: ch.id, x: e.clientX, y: e.clientY });
        }}
      >
        <button
          type="button"
          className={`ch-item ${isActive ? 'active' : ''} ${ch.unread ? 'unread' : ''}`}
          onClick={() => handleOpenChannel(ch.id)}
        >
          <span className="ch-dot" style={{ background: ch.color || fallbackColor }} />
          <span className="ch-name">{ch.name}</span>
          {ch.unread && <span className="ch-unread-dot" title={t(lang, 'tipUnread')} />}
          {!ch.unread && count > 0 && <span className="ch-count">{count}</span>}
        </button>
        <button
          type="button"
          className="ch-more-btn"
          title={t(lang, 'channelOptions')}
          onClick={(e) => {
            e.stopPropagation();
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setCtxMenu({ channelId: ch.id, x: r.left, y: r.bottom + 4 });
          }}
        >
          <MoreHorizontal size={14} />
        </button>
      </div>
    );
  };

  const handleOpenCanvas = (canvasId: string) => {
    setActiveCanvasId(canvasId);
    setView('canvas');
  };

  const handleWikilink = async (target: string) => {
    const low = target.trim().toLowerCase();
    const cv = canvases.find((c) => c.id.toLowerCase() === low || c.title.toLowerCase() === low)
      ?? rawCanvases.find(c => c.title.toLowerCase() === low);
    if (cv) {
      handleOpenCanvas(cv.id);
      return;
    }
    const ch = channelsDoc.channels.find((c) => c.id.toLowerCase() === low || c.name.toLowerCase() === low)
      ?? rawChannelsDoc.channels.find(c => c.name.toLowerCase() === low);
    if (ch) {
      handleOpenChannel(ch.id);
      return;
    }
    const nt = notes.find((n) => n.id.toLowerCase() === low || n.title.toLowerCase() === low)
      ?? rawNotes.find(n => n.title.toLowerCase() === low);
    if (nt) {
      setActiveNoteId(nt.id);
      setView('brain');
      return;
    }
    // Create concept note on demand if it doesn't exist yet!
    const created = await api.saveNote(null, {
      title: target,
      channel: activeChannel?.id || 'ideas',
      body: `# ${target}\n\nLinked from Verriera Notes.\n`,
    });
    await refreshNotes();
    setActiveNoteId(created.note.id);
    setView('brain');
    showToast(`Created [[${target}]]`);
  };

  const handlePromoteToNote = async (memo: Memo) => {
    const firstLine = memo.body.split('\n')[0].replace(/[#*_`\[\]]+/g, '').trim();
    const title = firstLine.slice(0, 48) || `Note ${memo.date}`;
    const res = await api.saveNote(null, {
      title,
      channel: memo.channel,
      body: `# ${title}\n\n${memo.body}\n`,
    });
    await refreshNotes();
    setActiveNoteId(res.note.id);
    setView('brain');
    showToast(`Promoted to [[${res.note.title}]]`);
  };

  const handleSendToCanvas = (memo: Memo) => {
    setPendingMemoForCanvas(memo);
    if (!activeCanvasId && canvases[0]) setActiveCanvasId(canvases[0].id);
    setView('canvas');
  };

  const handleSavePenSnapshot = async (blob: Blob) => {
    try {
      const att = await api.uploadFile(blob, `screenpen_${Date.now()}.png`);
      const ch = activeChannel?.id || channelsDoc.channels[0]?.id || 'inbox';
      const saved = await handleCreateMemo({
        channel: ch,
        body: `Screen Pen capture #sketch`,
        attachments: [att],
        kind: 'sketch',
      });
      setPenActive(false);
      setView('stream');
      if (saved) showToast(`Saved Screen Pen snapshot to #${ch}`);
    } catch (err: any) {
      showToast(err.message || 'Snapshot failed');
    }
  };

  const handleCopyLlmBundle = async () => {
    try {
      const res = await api.llmBundle();
      await navigator.clipboard.writeText(res.markdown);
      showToast(t(lang, 'llmCopied'));
    } catch (err: any) {
      showToast(err.message || 'Copy failed');
    }
  };

  const handleShareRoom = async (ch: Channel) => {
    try {
      const res = await api.shareExport({
        title: `room-${ch.name}`,
        channels: [ch.id],
        includeAttachments: true,
      });
      triggerDownload(res.filename, res.pack);
      showToast(`Downloaded ${res.filename}`);
    } catch (err: any) {
      showToast(err.message || 'Export failed');
    }
  };

  const handleCreateChannel = async () => {
    if (!newChName.trim() || !addChCat) return;
    const res = await api.createChannel({
      name: newChName.trim(),
      category: addChCat,
      description: newChDesc.trim(),
    });
    setChannelsDoc(res.channelsDoc);
    setActiveChannelId(res.channel.id);
    setAddChCat(null);
    setNewChName('');
    setNewChDesc('');
    setView('stream');
    showToast(`Created #${res.channel.name}`);
  };

  const handleCreateCategory = async () => {
    const name = await appPrompt({
      title: t(lang, 'newCategory'),
      label: t(lang, 'categoryNameLabel'),
      placeholder: t(lang, 'categoryNamePh'),
      confirmText: t(lang, 'createBtn'),
      cancelText: t(lang, 'cancel'),
    });
    if (!name?.trim()) return;
    const res = await api.createCategory({ name: name.trim() });
    setChannelsDoc(res.channelsDoc);
    showToast(`Added category ${res.category.name}`);
  };

  const handleClearDates = async (dates: string[], includeEntries: boolean) => {
    let latestStats = stats;
    for (const d of dates) {
      const saved = await api.saveDaily(d, { focus: '', mood: '', body: '' });
      if (saved.stats) latestStats = saved.stats;
    }
    let clearedEntries = 0;
    if (includeEntries) {
      const dateSet = new Set(dates);
      const targets = memos.filter((m) => dateSet.has(m.date) && !m.offline);
      for (const m of targets) {
        const res = await api.deleteMemo(m.id);
        latestStats = res.stats;
        clearedEntries++;
      }
      if (targets.length > 0) {
        const delIds = new Set(targets.map((m) => m.id));
        setMemos((prev) => prev.filter((m) => !delIds.has(m.id)));
      }
    }
    setStats(latestStats);
    return { clearedEntries };
  };



  const topbarTitle =
    view === 'home'
      ? settings.homeConfig?.title || 'Verriera Notes'
      : view === 'stream'
        ? activeChannel
          ? `#${activeChannel.name}`
          : t(lang, 'allRooms')
        : view === 'brain'
          ? t(lang, 'secondBrain')
          : view === 'canvas'
            ? t(lang, 'conceptCanvas')
            : t(lang, 'calendarTitle');

  const topbarDesc =
    view === 'home'
      ? t(lang, 'homeDesc')
      : view === 'stream'
        ? activeChannel?.description || t(lang, 'allRoomsDesc')
        : view === 'brain'
          ? t(lang, 'secondBrainDesc')
          : view === 'canvas'
            ? t(lang, 'conceptCanvasDesc')
            : t(lang, 'calendarDesc');

  if (!loaded) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh', background: 'var(--bg-app)', color: 'var(--text-muted)' }}>
        Opening Verriera Notes…
      </div>
    );
  }

  const recovery = pendingSyncCount !== 0 && (
    <div role="status" className="queue-warning">
      <span>{pendingSyncCount < 0 ? t(lang, 'queueError') : pendingSyncCount + ' · ' + t(lang, 'queueWarning')}</span>
      <button className="btn" type="button" onClick={() => {
        try {
          const { filename, data } = recoveryDownload();
          triggerDownload(filename, data);
        } catch { window.alert(t(lang, 'queueError')); }
      }}>{t(lang, 'queueExport')}</button>
    </div>
  );

  if (needsPair) {
    return (
      <>
      <div style={{ position: 'fixed', inset: '0 0 auto', zIndex: 1100 }}>{recovery}</div>
      <PairScreen
        lang={lang}
        initialPin={pairInitialPin}
        onPaired={() => {
          setNeedsPair(false);
          setLoaded(false);
          loadApp(true);
        }}
      />
      </>
    );
  }

  return (
    <div
      className={`app-shell ${railCollapsed ? 'rail-collapsed' : ''}`}
      onContextMenu={e => {
        if (!supportsRefreshMenu || e.defaultPrevented || !(e.target instanceof Element)) return;
        // Leave room menus, message content, links and editing controls alone.
        const background = view === 'home'
          ? '.hm-wrap, .hm-inner, .hm-hero, .hm-grid, .hm-card, .hm-search-row, .hm-icons, .hm-nav-strip'
          : '.stream-scroll, .stream-inner, .stream-wrap, .composer-dock, .stream-inner > .empty-state';
        if (!e.target.matches(background) && !e.target.matches('.split-handle, .channels-scroll')) return;
        e.preventDefault();
        setCtxMenu(null);
        setRefreshMenu({ x: e.clientX, y: e.clientY });
      }}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const file = e.dataTransfer.files?.[0];
        if (file && /\.(verriera-notes|atrium)\.json$/i.test(file.name)) {
          e.preventDefault();
          file.text().then((txt) => {
            try {
              const parsed = JSON.parse(txt);
              if (['verriera-notes-share', 'atrium-share'].includes(parsed?.format)) {
                setDroppedPack(parsed);
                setShareOpen(true);
              }
            } catch {
              showToast('Could not parse .verriera-notes.json file');
            }
          });
        }
      }}
    >
      {/* Mobile drawer backdrop */}
      {mobileMenuOpen && (
        <div
          className="mobile-drawer-backdrop"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* LEFT RAIL */}
      <aside
        className={`left-rail ${mobileMenuOpen ? 'mobile-open' : ''}`}
        style={railCollapsed ? undefined : { width: railResize.size }}
      >
        <div className="brand-row">
          {!railCollapsed && (
            <div className="brand-mark">
              <VerrieraLogo size={25} />
              <span>Verriera Notes</span>
            </div>
          )}
          <button
            type="button"
            className="icon-btn desktop-only-btn"
            title={t(lang, railCollapsed ? 'expandSidebar' : 'collapseSidebar')}
            onClick={() => setRailCollapsed((c) => !c)}
          >
            {railCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
          <button
            type="button"
            className="icon-btn mobile-only-btn"
            title={t(lang, 'tipCloseMenu')}
            onClick={() => setMobileMenuOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        {!railCollapsed && (
          <button type="button" className="search-trigger" onClick={() => setPaletteOpen(true)}>
            <Search size={13.5} />
            <span>{t(lang, 'searchJump')}</span>
            <span className="kbd">Ctrl+K</span>
          </button>
        )}

        {/* Primary View Modes */}
        <nav className="mode-nav" aria-label={t(lang, 'tipViews')}>
          <button
            type="button"
            className={`mode-btn ${view === 'home' ? 'active' : ''}`}
            style={railCollapsed ? undefined : { gridColumn: 'span 2' }}
            title={t(lang, 'home')}
            onClick={() => { setView('home'); setMobileMenuOpen(false); }}
          >
            <HomeIcon size={14} /> {!railCollapsed && t(lang, 'home')}
          </button>
          <button
            type="button"
            className={`mode-btn ${view === 'stream' ? 'active' : ''}`}
            title={t(lang, 'stream')}
            onClick={() => { setView('stream'); setMobileMenuOpen(false); }}
          >
            <MessageSquareText size={14} /> {!railCollapsed && t(lang, 'stream')}
          </button>
          <button
            type="button"
            className={`mode-btn ${view === 'brain' ? 'active' : ''}`}
            title={t(lang, 'secondBrain')}
            onClick={() => { setView('brain'); setMobileMenuOpen(false); }}
          >
            <Brain size={14} /> {!railCollapsed && t(lang, 'brain')}
          </button>
          <button
            type="button"
            className={`mode-btn ${view === 'canvas' ? 'active' : ''}`}
            title={t(lang, 'conceptCanvas')}
            onClick={() => { setView('canvas'); setMobileMenuOpen(false); }}
          >
            <Network size={14} /> {!railCollapsed && t(lang, 'canvas')}
          </button>
          <button
            type="button"
            className={`mode-btn ${view === 'calendar' ? 'active' : ''}`}
            title={t(lang, 'calendar')}
            onClick={() => { setView('calendar'); setMobileMenuOpen(false); }}
          >
            <CalendarDays size={14} /> {!railCollapsed && t(lang, 'calendar')}
          </button>
        </nav>

        {/* Themed rooms sidebar */}
        {!railCollapsed ? (
          <div className="channels-scroll">
            <button
              type="button"
              className={`ch-item ${view === 'stream' && activeChannelId === 'all' ? 'active' : ''}`}
              onClick={() => handleOpenChannel('all')}
            >
              <Inbox size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span className="ch-name">{t(lang, 'allRooms')}</span>
              <span className="ch-count">{stats.totals.memos}</span>
            </button>

            {/* Pinned Channels Section */}
            {channelsDoc.channels.some((c) => c.pinned && !c.archived) && (
              <div>
                <div className="cat-header">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Pin size={10} /> {t(lang, 'pinned')}
                  </span>
                </div>
                {channelsDoc.channels
                  .filter((c) => c.pinned && !c.archived)
                  .map((ch) => renderChannelRow(ch, '#e5a94c'))}
              </div>
            )}

            {channelsDoc.categories.map((cat) => {
              const collapsed = !!collapsedCats[cat.id];
              const catChannels = channelsDoc.channels.filter((c) => c.category === cat.id && !c.archived);
              return (
                <div key={cat.id}>
                  <div className="cat-header">
                    <button
                      type="button"
                      className="cat-toggle"
                      onClick={() => setCollapsedCats((p) => ({ ...p, [cat.id]: !p[cat.id] }))}
                    >
                      {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                      <span>{cat.name}</span>
                    </button>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 20, height: 20 }}
                        title={`${t(lang, 'renameCategory')} · ${cat.name}`}
                        onClick={() => handleRenameCategory(cat.id, cat.name)}
                      >
                        <Pencil size={10.5} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 20, height: 20 }}
                        title={`${t(lang, 'newChannel')} · ${cat.name}`}
                        onClick={() => {
                          setAddChCat(cat.id);
                          setNewChName('');
                          setNewChDesc('');
                        }}
                      >
                        <Plus size={12} />
                      </button>
                    </div>
                  </div>
                  {!collapsed && catChannels.map((ch) => renderChannelRow(ch, cat.color))}
                </div>
              );
            })}

            {/* Archived Section */}
            {channelsDoc.channels.some((c) => c.archived) && (
              <div style={{ marginTop: 8 }}>
                <div className="cat-header">
                  <button
                    type="button"
                    className="cat-toggle"
                    onClick={() => setArchivedOpen((v) => !v)}
                  >
                    {archivedOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <Archive size={11} />
                    <span>{t(lang, 'archived')} ({channelsDoc.channels.filter((c) => c.archived).length})</span>
                  </button>
                </div>
                {archivedOpen &&
                  channelsDoc.channels
                    .filter((c) => c.archived)
                    .map((ch) => renderChannelRow(ch, '#64748b'))}
              </div>
            )}

            <button
              type="button"
              className="ch-item"
              style={{ marginTop: 10, color: 'var(--text-muted)', fontSize: 12 }}
              onClick={handleCreateCategory}
            >
              <Plus size={13} />
              <span>{t(lang, 'newCategory')}</span>
            </button>
          </div>
        ) : (
          <div style={{ flex: 1 }} />
        )}

        {/* Footer quick controls */}
        <div className="rail-footer">
          <button
            type="button"
            className={`rail-pill-btn ${penActive ? 'active' : ''}`}
            title={t(lang, 'drawOverScreen')}
            onClick={() => setPenActive((p) => !p)}
            style={railCollapsed ? { justifyContent: 'center', padding: 0 } : undefined}
          >
            <PenTool size={14} />
            {!railCollapsed && (
              <>
                <span>{t(lang, 'screenPen')}</span>
                <span className="kbd" style={{ marginLeft: 'auto' }}>Alt+P</span>
              </>
            )}
          </button>

          <button
            type="button"
            className="rail-pill-btn"
            title={`${t(lang, 'settingsTitle')} (${voiceEngineBadge(resolveVoiceEngine(settings, whisper), whisper, lang)})`}
            onClick={() => setSettingsOpen(true)}
            style={railCollapsed ? { justifyContent: 'center', padding: 0 } : undefined}
          >
            <SettingsIcon size={14} />
            {!railCollapsed && <span>{t(lang, 'settings')}</span>}
          </button>
        </div>
      </aside>

      {/* Draggable Split Handle: Left Rail <-> Main Stage */}
      {!railCollapsed && (
        <div
          className={`split-handle ${railResize.dragging ? 'dragging' : ''}`}
          title={t(lang, 'tipResize')}
          onPointerDown={railResize.onPointerDown}
          onDoubleClick={railResize.reset}
        />
      )}

      {/* MAIN STAGE */}
      <main className="main-stage">
        {recovery}
        {/* Minimal mobile header bar on Home so phone users can open the drawer & hit Sync */}
        {view === 'home' && (
          <div className="mobile-home-bar">
            <button
              type="button"
              className="icon-btn"
              title={t(lang, 'menu')}
              onClick={() => setMobileMenuOpen(true)}
            >
              <Menu size={17} />
            </button>
            <span className="mobile-home-title">{settings.homeConfig?.title || 'Verriera Notes'}</span>
            <button
              type="button"
              className={`pill-tab sync-btn ${pendingSyncCount ? 'pending' : ''}`}
              disabled={syncing}
              onClick={() => handleSync()}
            >
              <RefreshCw size={13} className={syncing ? 'spin' : ''} />
              {pendingSyncCount > 0 ? pendingSyncCount : t(lang, 'sync')}
            </button>
          </div>
        )}

        {view !== 'home' && (
          <header className="topbar">
            <div className="topbar-title">
              <button
                type="button"
                className="icon-btn mobile-only-btn"
                title={t(lang, 'menu')}
                onClick={() => setMobileMenuOpen(true)}
              >
                <Menu size={17} />
              </button>
              {view === 'stream' && activeChannel && (
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: activeChannel.color,
                    flexShrink: 0,
                  }}
                />
              )}
              <h1>{topbarTitle}</h1>
              <span className="topbar-desc">{topbarDesc}</span>
            </div>

            <div className="topbar-actions">
              <button
                type="button"
                className={`pill-tab sync-btn ${pendingSyncCount ? 'pending' : ''}`}
                title={t(lang, 'sync')}
                disabled={syncing}
                onClick={() => handleSync()}
              >
                <RefreshCw size={13} className={syncing ? 'spin' : ''} />
                <span className="hide-on-mobile">{syncing ? t(lang, 'syncing') : t(lang, 'sync')}</span>
                {pendingSyncCount > 0 && <span className="sync-count">{pendingSyncCount}</span>}
              </button>
              <button
                type="button"
                className="icon-btn"
                title={view === 'stream' && activeChannel ? t(lang, 'channelOptions') : t(lang, 'more')}
                aria-haspopup="menu"
                aria-expanded={!!ctxMenu?.topBar}
                onMouseDown={e => { if (ctxMenu?.topBar) e.stopPropagation(); }}
                onClick={e => {
                  if (ctxMenu?.topBar) {
                    setCtxMenu(null);
                    return;
                  }
                  const r = e.currentTarget.getBoundingClientRect();
                  setCtxMenu({ topBar: true, channelId: view === 'stream' && activeChannel ? activeChannel.id : null,
                    x: r.right - 220, y: r.bottom + 6 });
                }}
              >
                <MoreHorizontal size={16} />
              </button>
              <button
                type="button"
                className={`icon-btn desktop-only-btn ${penActive ? 'active' : ''}`}
                title={t(lang, 'drawOverScreen')}
                onClick={() => setPenActive((p) => !p)}
              >
                <PenTool size={15} />
              </button>
              {view === 'stream' && (
                <button
                  type="button"
                  className="icon-btn desktop-only-btn"
                  title={drawerOpen ? t(lang, 'hideInspector') : t(lang, 'showInspector')}
                  onClick={() => setDrawerOpen((d) => !d)}
                >
                  {drawerOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
                </button>
              )}
            </div>
          </header>
        )}

        {view === 'home' && (
          <HomeView
            syncVersion={syncVersion}
            onStatsChange={setStats}
            settings={settings}
            channels={channelsDoc.channels}
            memos={memos}
            notes={notes}
            canvases={canvases}
            stats={stats}
            onUpdateSettings={handleUpdateSettings}
            onOpenPalette={() => setPaletteOpen(true)}
            onOpenStream={(chId) => handleOpenChannel(chId || activeChannelId || 'all')}
            onOpenBrain={(noteId) => {
              if (noteId) setActiveNoteId(noteId);
              setView('brain');
            }}
            onOpenCanvas={(cvId) => {
              if (cvId) setActiveCanvasId(cvId);
              setView('canvas');
            }}
            onOpenCalendar={(d, kind) => {
              setCalendarKind(kind);
              if (d) setCalendarDate(d);
              setView('calendar');
            }}
            onOpenShare={() => {
              setDroppedPack(null);
              setShareOpen(true);
            }}
            onSync={() => handleSync()}
            syncing={syncing}
            pendingSyncCount={pendingSyncCount}
            onCreateMemo={handleCreateMemo}
            onUpdateMemo={handleUpdateMemo}
            onToast={showToast}
          />
        )}

        {view === 'stream' && (
          <StreamView
            channel={activeChannel}
            channels={channelsDoc.channels}
            memos={memos}
            notes={notes}
            canvases={canvases}
            selectedDate={filterByDate ? streamDay?.date ?? null : null}
            jumpTarget={filterByDate ? null : streamDay}
            onClearDate={() => setStreamDay(null)}
            onClearTag={() => setSelectedTag(null)}
            selectedTag={selectedTag}
            settings={settings}
            whisper={whisper}
            onClearFilters={() => {
              setStreamDay(null);
              setSelectedTag(null);
            }}
            onCreateMemo={handleCreateMemo}
            onUpdateMemo={handleUpdateMemo}
            onDeleteMemo={handleDeleteMemo}
            onWikilink={handleWikilink}
            onTag={(tag) => {
              setSelectedTag((cur) => (cur === tag ? null : tag));
              setView('stream');
            }}
            onOpenChannel={handleOpenChannel}
            onOpenCanvas={handleOpenCanvas}
            onPromoteToNote={handlePromoteToNote}
            onSendToCanvas={handleSendToCanvas}
            onUpdateSettings={handleUpdateSettings}
            onToast={showToast}
          />
        )}

        {view === 'brain' && (
          <BrainView
            notes={notes}
            rawNotes={rawNotes}
            channels={channelsDoc.channels}
            activeNoteId={activeNoteId}
            settings={settings}
            onSelectNote={setActiveNoteId}
            onNotesChanged={refreshNotes}
            onOpenChannel={handleOpenChannel}
            onOpenCanvas={handleOpenCanvas}
            onOpenDaily={(d) => {
              setCalendarDate(d);
              setView('calendar');
            }}
            onWikilink={handleWikilink}
            onTag={(tag) => {
              setSelectedTag(tag);
              setView('stream');
            }}
            onToast={showToast}
          />
        )}

        {view === 'canvas' && (
          <CanvasView
            canvases={canvases}
            activeCanvasId={activeCanvasId}
            channels={channelsDoc.channels}
            memos={memos}
            settings={settings}
            whisper={whisper}
            pendingMemoForCanvas={pendingMemoForCanvas}
            onClearPendingMemo={() => setPendingMemoForCanvas(null)}
            onSelectCanvas={setActiveCanvasId}
            onCanvasesChanged={setCanvases}
            onOpenMemoChannel={handleOpenChannel}
            onToast={showToast}
          />
        )}

        {view === 'calendar' && (
          <CalendarView
            initialKind={calendarKind}
            lang={lang}
            heatmap={stats.heatmap}
            memos={memos}
            channels={channelsDoc.channels}
            selectedDate={calendarDate}
            onSelectDate={setCalendarDate}
            onOpenChannel={handleOpenChannel}
            onUpdateMemo={handleUpdateMemo}
            onStatsChange={setStats}
            onClearDates={handleClearDates}
            onWikilink={handleWikilink}
            onTag={(tag) => {
              setSelectedTag(tag);
              setView('stream');
            }}
            onToast={showToast}
          />
        )}
      </main>

      {/* Draggable Split Handle: Stream <-> Right Inspector */}
      {view === 'stream' && drawerOpen && (
        <div
          className={`split-handle ${drawerResize.dragging ? 'dragging' : ''}`}
          title={t(lang, 'tipResize')}
          onPointerDown={drawerResize.onPointerDown}
          onDoubleClick={drawerResize.reset}
        />
      )}

      {/* RIGHT INSPECTOR (Stream view only, collapsible for Zen mode) */}
      {view === 'stream' && drawerOpen && (
        <aside className="right-drawer" style={{ width: drawerResize.size }}>
          <div className="drawer-section">
            <HeatmapCalendar
              lang={lang}
              heatmap={roomDays}
              streamMode={filterByDate ? 'filter' : 'jump'}
              selectedDate={streamDay?.date ?? null}
              onSelectDate={(d) => {
                setStreamDay(d ? { date: d } : null);
                if (d) setCalendarDate(d);
              }}
            />
          </div>

          <div className="drawer-section">
            <h3>{t(lang, 'overview')}</h3>
            <div className="stat-grid">
              <div className="stat-card">
                <div className="stat-val">{stats.totals.today}</div>
                <div className="stat-lbl">{t(lang, 'today')}</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{stats.totals.openTasks}</div>
                <div className="stat-lbl">{t(lang, 'openTasks')}</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{stats.totals.notes}</div>
                <div className="stat-lbl">{t(lang, 'brainNotes')}</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{stats.totals.canvases}</div>
                <div className="stat-lbl">{t(lang, 'canvases')}</div>
              </div>
            </div>
          </div>

          <div className="drawer-section">
            <h3>
              <span>{t(lang, 'tags')}</span>
              {selectedTag && (
                <button
                  type="button"
                  style={{ border: 0, background: 'transparent', color: 'var(--accent)', fontSize: 10.5, padding: 0 }}
                  onClick={() => setSelectedTag(null)}
                >
                  {t(lang, 'clear')}
                </button>
              )}
            </h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {stats.tags.slice(0, 22).map((tItem) => (
                <button
                  key={tItem.tag}
                  type="button"
                  className={`tag-chip ${selectedTag?.toLowerCase() === tItem.tag.toLowerCase() ? 'active' : ''}`}
                  onClick={() => setSelectedTag((cur) => (cur === tItem.tag ? null : tItem.tag))}
                >
                  #{tItem.tag} <span style={{ opacity: 0.65, marginLeft: 4 }}>{tItem.count}</span>
                </button>
              ))}
              {stats.tags.length === 0 && (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t(lang, 'addTagsHint')}</span>
              )}
            </div>
          </div>

          <div className="drawer-section">
            <h3>{t(lang, 'quickCanvases')}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {canvases.slice(0, 5).map((cv) => (
                <button
                  key={cv.id}
                  type="button"
                  className="ch-item"
                  style={{ fontSize: 12.5, padding: '5px 8px' }}
                  onClick={() => handleOpenCanvas(cv.id)}
                >
                  <Layers size={13} style={{ color: 'var(--sky)', flexShrink: 0 }} />
                  <span className="ch-name">{cv.title}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="drawer-section" style={{ marginTop: 'auto' }}>
            <h3>{t(lang, 'llmVault')}</h3>
            <button
              type="button"
              className="rail-pill-btn"
              onClick={() => api.openVault().catch((e) => showToast(e.message))}
            >
              <FolderOpen size={13} /> {t(lang, 'openVaultFolder')}
            </button>
          </div>
        </aside>
      )}

      {/* New Channel Modal */}
      {addChCat && (
        <div className="modal-backdrop" onClick={() => setAddChCat(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: 'min(420px, 100%)' }}>
            <div className="modal-header">
              <span>{t(lang, 'newChannel')}</span>
              <button type="button" className="icon-btn" onClick={() => setAddChCat(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <label className="field-label">
                {t(lang, 'channelName')}
                <input
                  autoFocus
                  className="field-input"
                  placeholder={t(lang, 'channelNamePh')}
                  value={newChName}
                  onChange={(e) => setNewChName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreateChannel();
                  }}
                />
              </label>
              <label className="field-label">
                {t(lang, 'description')}
                <input
                  className="field-input"
                  placeholder={t(lang, 'descriptionPh')}
                  value={newChDesc}
                  onChange={(e) => setNewChDesc(e.target.value)}
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-ghost" onClick={() => setAddChCat(null)}>
                  {t(lang, 'cancel')}
                </button>
                <button type="button" className="btn btn-primary" onClick={handleCreateChannel}>
                  {t(lang, 'createChannel')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Channel Context Menu */}
      {refreshMenu && supportsRefreshMenu && (
        <div className="ctx-menu" role="menu" style={{ minWidth: 148 }} onContextMenu={e => e.preventDefault()}>
          <button
            ref={refreshButton}
            type="button"
            role="menuitem"
            className="ctx-item"
            onBlur={() => setRefreshMenu(null)}
            onKeyDown={e => { if (e.key === 'Escape') setRefreshMenu(null); }}
            onClick={() => {
              setRefreshMenu(null);
              handleSync();
            }}
          >
            <RefreshCw size={14} className="ctx-ico" />
            {t(lang, 'refreshStream')}
          </button>
        </div>
      )}

      {ctxMenu && (() => {
        const ch = channelsDoc.channels.find((c) => c.id === ctxMenu.channelId);
        if (ctxMenu.channelId && !ch) return null;
        return (
          <ChannelContextMenu
            lang={lang}
            channel={ch}
            categories={channelsDoc.categories}
            x={ctxMenu.x}
            y={ctxMenu.y}
            onClose={() => setCtxMenu(null)}
            onOpenNewWindow={(c) => window.open(`${window.location.origin}/?channel=${encodeURIComponent(c.id)}`, '_blank', 'width=1180,height=820')}
            onOpenInExplorer={(c) => api.openVault(c.id).catch((e) => showToast(e.message))}
            onCopyMarkdown={handleCopyChannelMarkdown}
            onDownloadMarkdown={handleDownloadChannelMarkdown}
            onShare={() => {
              setDroppedPack(null);
              setShareOpen(true);
            }}
            onCopyLlm={handleCopyLlmBundle}
            onShareRoom={handleShareRoom}
            onTogglePin={handleTogglePinChannel}
            onToggleUnread={handleToggleUnreadChannel}
            onRename={(c) => setRenameCh({ id: c.id, name: c.name, description: c.description || '', color: c.color || '#e5a94c' })}
            onMove={handleMoveChannel}
            onFork={handleForkChannel}
            onClearMemos={handleClearChannelMemos}
            onToggleArchive={handleToggleArchiveChannel}
            onDelete={(c) => setDeleteCh(c)}
          />
        );
      })()}

      {/* Rename / Edit Channel Modal */}
      {renameCh && (
        <div className="modal-backdrop" onClick={() => setRenameCh(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: 'min(430px, 100%)' }}>
            <div className="modal-header">
              <span>{t(lang, 'renameEditTopic')}</span>
              <button type="button" className="icon-btn" onClick={() => setRenameCh(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <label className="field-label">
                {t(lang, 'channelName')}
                <input
                  autoFocus
                  className="field-input"
                  value={renameCh.name}
                  onChange={(e) => setRenameCh({ ...renameCh, name: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSaveRenameChannel(); }}
                />
              </label>
              <label className="field-label">
                {t(lang, 'description')}
                <input
                  className="field-input"
                  value={renameCh.description}
                  onChange={(e) => setRenameCh({ ...renameCh, description: e.target.value })}
                />
              </label>
              <div className="field-label">
                <span>{t(lang, 'color')}</span>
                <div className="swatch-row">
                  {CHANNEL_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`swatch ${renameCh.color === c ? 'active' : ''}`}
                      style={{ background: c }}
                      onClick={() => setRenameCh({ ...renameCh, color: c })}
                    />
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-ghost" onClick={() => setRenameCh(null)}>
                  {t(lang, 'cancel')}
                </button>
                <button type="button" className="btn btn-primary" onClick={handleSaveRenameChannel}>
                  {t(lang, 'save')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Channel Confirm Modal */}
      {deleteCh && (
        <div className="modal-backdrop" onClick={() => setDeleteCh(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: 'min(440px, 100%)' }}>
            <div className="modal-header">
              <span>Delete #{deleteCh.name}?</span>
              <button type="button" className="icon-btn" onClick={() => setDeleteCh(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                This room currently has <strong>{stats.channelCounts[deleteCh.id] || 0}</strong> entries.
                You can remove it from the sidebar while keeping the Markdown files safe in{' '}
                <code>vault/memos/</code>, or permanently delete the room and all its entries.
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setDeleteCh(null)}>
                  {t(lang, 'cancel')}
                </button>
                <button type="button" className="btn" onClick={() => handleConfirmDeleteChannel(false)}>
                  {t(lang, 'removeRoomOnly')}
                </button>
                <button type="button" className="btn btn-danger" onClick={() => handleConfirmDeleteChannel(true)}>
                  <Trash2 size={13} /> {t(lang, 'deletePlusMemos')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Global Screen Pen Overlay */}
      <ScreenPenOverlay
        lang={lang}
        active={penActive}
        syncVersion={syncVersion}
        screenPenAvailable={screenPenAvailable}
        onClose={() => setPenActive(false)}
        onSaveSnapshot={handleSavePenSnapshot}
        onLaunchDesktopPen={() =>
          api.launchScreenPen().then(() => showToast('Launched desktop ScreenPen.exe')).catch((e) => showToast(e.message))
        }
      />

      {/* Command Palette */}
      <CommandPalette
        lang={lang}
        open={paletteOpen}
        channels={channelsDoc.channels}
        notes={notes}
        canvases={canvases}
        onClose={() => setPaletteOpen(false)}
        onOpenChannel={handleOpenChannel}
        onOpenNote={(id) => {
          setActiveNoteId(id);
          setView('brain');
        }}
        onOpenCanvas={handleOpenCanvas}
        onTogglePen={() => setPenActive((p) => !p)}
        onOpenCalendar={() => setView('calendar')}
        onCopyLlmBundle={handleCopyLlmBundle}
        onOpenShare={() => {
          setDroppedPack(null);
          setShareOpen(true);
        }}
      />

      {/* Share & Import Pack Modal (.verriera-notes.json) */}
      <SharePackModal
        lang={lang}
        open={shareOpen}
        droppedPack={droppedPack}
        channels={channelsDoc.channels}
        notes={notes}
        canvases={canvases}
        currentDailyDate={calendarDate}
        onClose={() => {
          setShareOpen(false);
          setDroppedPack(null);
        }}
        onImported={(data) => {
          setChannelsDoc(data.channelsDoc);
          setMemos(data.memos);
          setNotes(data.notes);
          setCanvases(data.canvases);
          setStats(data.stats);
        }}
        onToast={showToast}
      />

      {/* Settings Modal */}
      <SettingsModal
        appearance={appearance}
        open={settingsOpen}
        filterByDate={filterByDate}
        onDateModeChange={filter => {
          setStreamDay(null);
          setFilterByDate(filter);
          try { localStorage.setItem('atrium.streamCalendar', filter ? 'filter' : 'jump'); }
          catch { showToast(t(lang, 'storageUnavailable')); }
        }}
        settings={settings}
        whisper={whisper}
        vaultPath={vaultPath}
        screenPenAvailable={screenPenAvailable}
        onClose={() => setSettingsOpen(false)}
        onSave={handleUpdateSettings}
        onWhisperStatusChange={setWhisper}
        onCopyLlmBundle={handleCopyLlmBundle}
        onToast={showToast}
      />

      {toast && <div className="pen-toast">{toast}</div>}
      <AppDialogHost />
    </div>
  );
}

export default App;
