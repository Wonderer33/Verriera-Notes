import { flushHabits, overlayHabits } from './lib/habits';
import { overlayRooms } from './lib/rooms';
import { closeUpdate, findUpdate, RELEASE_PAGE } from './lib/updates';
import { starterRooms, starterMemo, starterNote, starterBoard, originalMemoPatch } from './lib/starter';
import React from 'react';
import {
  Archive,
  Brain,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  FileText,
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
  MonitorDown,
} from 'lucide-react';
import type {
  ActiveView,
  BootstrapData,
  CanvasSummary,
  Category,
  Channel,
  ChannelsDoc,
  DocSummary,
  DocsLibrary,
  Memo,
  Note,
  Settings,
  StatsData,
  WhisperStatus,
} from './types';
import { startupView } from './types';
import { api, ApiError } from './api';
import { toIsoDate } from './lib/tts';
import { todoRoomOf } from './lib/tasks';
import { useColumnResize } from './lib/useColumnResize';
import { clockOf, setClockFormat } from './lib/clock';
import { resolveVoiceEngine, voiceEngineBadge } from './lib/voice';
import { localeOf, t, UI_LANGUAGES } from './lib/i18n';
import { useAppearance } from './lib/appearance';
import { WHISPER_LANGUAGES, type DictationLanguage } from './lib/languages';
import {
  recoveryDownload,
  requestPersistence,
  isNetworkError,
} from './lib/sync';
import {
  commitOfflineEntry,
  exportPendingRecovery,
  extractTagsLocal,
  extractWikilinksLocal,
  getActiveScope,
  getOfflineAudioBlob,
  listOfflineEntries,
  listPendingEdits,
  loadSnapshot,
  patchSnapshot,
  localIsoNow,
  localTimeZone,
  migrateLegacySyncQueue,
  memoKeyLocal,
  listHabitChecks, type PendingHabit,
  listPendingRooms, newRoomId, putPendingRoom, setMeta, type PendingRoom,
  newLocalId,
  putPendingEdit,
  rebindScopeEntries,
  recoverInterruptedRecordings,
  removeOfflineEntry,
  removePendingEdit,
  saveSnapshot,
  setActiveScope as persistActiveScope,
  updateOfflineEntry,
  type OfflineEntry,
  type PendingEdit,
  type ScopeIdentity,
  type StoredSnapshot,
} from './lib/offlineStore';
import {
  flushOfflineQueue,
  isScopeTrusted,
  unreachable,
  mergeServerAndLocalMemos,
  queueStreamDeletes,
  notifySyncTabs,
  subscribeSyncTabs,
} from './lib/syncEngine';
import { StreamView, type VoiceMemoDraftMeta } from './components/StreamView';
import { AiContextModal } from './components/AiContextModal';
import { BrainView } from './components/BrainView';
import { CanvasView } from './components/CanvasView';
import { byFirstTitle } from './lib/canvasShapes';
import { CalendarView } from './components/CalendarView';
import { HeatmapCalendar } from './components/HeatmapCalendar';
import { ScreenPenOverlay } from './components/ScreenPenOverlay';
import { CommandPalette } from './components/CommandPalette';
import { DOCS_ALL, DocsSidebar, DocsView } from './components/DocsView';
import { SettingsModal } from './components/SettingsModal';
import { ChannelContextMenu } from './components/ChannelContextMenu';
import { CategoryContextMenu } from './components/CategoryContextMenu';
import { SharePackModal, downloadSharePack, triggerDownload } from './components/SharePackModal';
import { DEFAULT_HOME_CONFIG, HomeView } from './components/HomeView';
import { PairScreen } from './components/PairScreen';
import { AppDialogHost, DialogHeading, appConfirm, appPrompt } from './components/AppDialog';
import { entryText } from './components/SendToDialogs';
import { keyLetter, selectBoxText } from './lib/keys';
import { canStep, dropCategory, dropRoom, placeRoom, roomSteps, stepCategory, stepRoom } from './lib/roomOrder';
import { installVideoLinkHandler } from './lib/openLink';

import { VoiceContext } from './components/MicButton';
import { RoomEditor, RoomMark, type RoomFields, type RoomTarget } from './components/RoomEditor';

const DEFAULT_STATS: StatsData = {
  heatmap: {},
  tags: [],
  channelCounts: {},
  totals: { memos: 0, today: 0, notes: 0, canvases: 0, openTasks: 0, doneTasks: 0 },
};

// Before pairing, the PC's language is unknown, so use the browser's.
function deviceLanguage() {
  const code = navigator.language.slice(0, 2).toLowerCase();
  return UI_LANGUAGES.find((l) => l.code === code)?.code || 'en';
}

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

function pickInitialRoom(channels: Channel[], lastRoom: string | null): string {
  if (lastRoom && (lastRoom === 'all' || channels.some((c) => c.id === lastRoom && !c.archived))) return lastRoom;
  if (channels.some((c) => c.id === 'inbox' && !c.archived)) return 'inbox';
  return channels.find((c) => !c.archived)?.id || channels[0]?.id || 'all';
}

/** The room open in this window. A reload keeps it, and a new start shows all rooms. */
const WINDOW_ROOM = 'verriera_window_room';
const windowRoom = () => { try { return sessionStorage.getItem(WINDOW_ROOM) || 'all'; } catch { return 'all'; } };

export function App() {
  const revision = React.useRef<string>();
  const rawServerMemosRef = React.useRef<Memo[]>([]);
  const activeScopeRef = React.useRef<ScopeIdentity | null>(null);
  const audioUrlMapRef = React.useRef<Map<string, string>>(new Map());
  const syncingRef = React.useRef(false);

  const [loaded, setLoaded] = React.useState(false);
  const [needsPair, setNeedsPair] = React.useState(false);
  const [pairInitialPin, setPairInitialPin] = React.useState<string>('');
  const [activeScope, setActiveScopeState] = React.useState<ScopeIdentity | null>(null);
  const [isOffline, setIsOffline] = React.useState(false);
  const [snapshotAt, setSnapshotAt] = React.useState<string | null>(null);
  const [storageAlert, setStorageAlert] = React.useState<string | null>(null);
  const [localEntries, setLocalEntries] = React.useState<OfflineEntry[]>([]);
  const [pendingEdits, setPendingEdits] = React.useState<PendingEdit[]>([]);
  const [installPrompt, setInstallPrompt] = React.useState<any>(null);
  const [waitingSw, setWaitingSw] = React.useState<ServiceWorker | null>(null);
  const [isStandalone, setIsStandalone] = React.useState(() =>
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches || Boolean((window.navigator as any).standalone))
  );
  const [syncing, setSyncing] = React.useState(false);
  const [syncVersion, setSyncVersion] = React.useState(0);
  const [pendingSyncCount, setPendingSyncCount] = React.useState<number>(0);
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const [view, setView] = React.useState<ActiveView>('home');
  const [pcChannelsDoc, setChannelsDoc] = React.useState<ChannelsDoc>({ categories: [], channels: [] });
  const [pendingRooms, setPendingRooms] = React.useState<PendingRoom[]>([]);
  const [rawMemos, setMemos] = React.useState<Memo[]>([]);
  const [rawNotes, setNotes] = React.useState<Note[]>([]);
  const [rawCanvases, setCanvases] = React.useState<CanvasSummary[]>([]);
  const [habitQueue, setHabitQueue] = React.useState<PendingHabit[]>([]);
  const [stats, setStats] = React.useState<StatsData>(DEFAULT_STATS);
  const [settings, setSettings] = React.useState<Settings>(DEFAULT_SETTINGS);
  const lang = settings.uiLanguage || 'en';
  setClockFormat(settings, localeOf(lang));
  const rawChannelsDoc = React.useMemo(() => overlayRooms(pcChannelsDoc, pendingRooms, activeScope?.scopeId),
    [pcChannelsDoc, pendingRooms, activeScope?.scopeId]);
  const channelsDoc = React.useMemo(() => starterRooms(lang, rawChannelsDoc), [lang, rawChannelsDoc]);

  const [confirmStreamDelete, setConfirmStreamDelete] = React.useState(() => {
    try { return localStorage.getItem('verriera.confirmStreamDelete') !== 'false'; }
    catch { return true; }
  });
  const [undoBatch, setUndoBatch] = React.useState<{ scopeId: string; ids: string[] } | null>(null);
  const [deleting, setDeleting] = React.useState<string[]>([]);
  const memos = React.useMemo(() => {
    const hidden = new Set(deleting);
    if (undoBatch?.scopeId === activeScope?.scopeId) {
      for (const id of undoBatch?.ids || []) hidden.add(id);
    }
    for (const id of hidden) if (id.startsWith('offline-')) hidden.add(memoKeyLocal(id));
    return rawMemos.filter(m => !hidden.has(m.id)).map(m => starterMemo(lang, m));
  }, [lang, rawMemos, undoBatch, deleting, activeScope?.scopeId]);
  const notes = React.useMemo(() => rawNotes.map(n => starterNote(lang, n)), [lang, rawNotes]);
  const canvases = React.useMemo(() => rawCanvases.map(c => starterBoard(lang, c)), [lang, rawCanvases]);
  const [whisper, setWhisper] = React.useState<WhisperStatus>(DEFAULT_WHISPER);
  const [vaultPath, setVaultPath] = React.useState('');
  const [otherWriter, setOtherWriter] = React.useState<{ device: string; lastSeen: string } | null>(null);
  const [updates, setUpdates] = React.useState<BootstrapData['updates']>(null);
  const [newVersion, setNewVersion] = React.useState('');
  const [newVault, setNewVault] = React.useState<{ edition: 'standalone' | 'setup'; otherVault: string } | null>(null);
  const [screenPenAvailable, setScreenPenAvailable] = React.useState(false);

  const [activeChannelId, setActiveChannelId] = React.useState<string>('inbox');
  const [aiOpen, setAiOpen] = React.useState(false);
  const [activeNoteId, setActiveNoteId] = React.useState<string | null>(null);
  // Docs: the library (summaries, folders, Trash), the folder or Trash shown, and the open doc.
  const [docsLib, setDocsLib] = React.useState<DocsLibrary | null>(null);
  const [docsLoading, setDocsLoading] = React.useState(false);
  const [docsSelection, setDocsSelection] = React.useState<string>(DOCS_ALL);
  const [activeDocId, setActiveDocId] = React.useState<string | null>(null);
  const [activeCanvasId, setActiveCanvasId] = React.useState<string | null>(null);
  const [filterByDate, setFilterByDate] = React.useState(() => {
    try { return localStorage.getItem('atrium.streamCalendar') === 'filter'; }
    catch { return false; }
  });
  const [searchTarget, setSearchTarget] = React.useState<{ id: string } | null>(null);
  const [streamDay, setStreamDay] = React.useState<{ date: string } | null>(null);
  React.useEffect(() => { setStreamDay(null); }, [activeChannelId, view]);
  const [calendarKind, setCalendarKind] = React.useState<'task' | 'event'>();
  React.useEffect(() => { if (view !== 'calendar') setCalendarKind(undefined); }, [view]);
  const [calendarDate, setCalendarDate] = React.useState<string>(toIsoDate(new Date()));
  const [selectedTag, setSelectedTag] = React.useState<string | null>(null);

  const [openCats, setOpenCats] = React.useState<Record<string, boolean>>({});
  React.useEffect(() => {
    if (loaded) try { sessionStorage.setItem(WINDOW_ROOM, activeChannelId); } catch {}
  }, [loaded, activeChannelId]);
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
  const [settingsOpen, setSettingsOpen] = React.useState<boolean | 'phone'>(false);
  const [deviceConnected, setDeviceConnected] = React.useState<BootstrapData['deviceConnected']>(null);
  const [shareOpen, setShareOpen] = React.useState(false);
  const [droppedPack, setDroppedPack] = React.useState<any | null>(null);
  const [pendingMemoForCanvas, setPendingMemoForCanvas] = React.useState<Memo | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);

  // Add / Edit / Context menu state for channels
  const [roomTarget, setRoomTarget] = React.useState<RoomTarget | null>(null);

  // The Stream shows its filters in the top bar, so both share one line.
  const [streamBar, setStreamBar] = React.useState<HTMLDivElement | null>(null);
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
  const [ctxMenu, setCtxMenu] = React.useState<{ railMenu?: boolean; channelId: string | null; x: number; y: number } | null>(null);
  const [catCtxMenu, setCatCtxMenu] = React.useState<{ categoryId: string | null; x: number; y: number } | null>(null);

  const [deleteCh, setDeleteCh] = React.useState<Channel | null>(null);
  const [archivedOpen, setArchivedOpen] = React.useState(false);

  const showToast = React.useCallback((msg: string) => {
    setToast(msg);
  }, []);

  // Video links open in Brave on this PC when it is installed.
  React.useEffect(() => installVideoLinkHandler(), []);

  React.useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(id);
  }, [toast]);
  const keepRecording = React.useRef<(file: File) => Promise<unknown>>(async () => {});
  const voice = React.useMemo(() => ({
    settings, whisper, isRemote: Boolean(activeScope?.isRemote), onToast: showToast,
    onKeepRecording: (file: File) => keepRecording.current(file),
  }), [settings, whisper, activeScope?.isRemote, showToast]);

  const updateScope = React.useCallback((scope: ScopeIdentity | null) => {
    activeScopeRef.current = scope;
    setActiveScopeState(scope);
  }, []);

  const refreshLocalState = React.useCallback(async (scopeOverride?: ScopeIdentity | null) => {
    const scope = scopeOverride !== undefined ? scopeOverride : activeScopeRef.current;
    try {
      const [entries, edits] = await Promise.all([listOfflineEntries(), listPendingEdits()]);
      const activeAudioIds = new Set(entries.filter((e) => e.hasAudio && !e.audioUploaded).map((e) => e.localId));
      // Revoke object URLs for entries that finished syncing or were removed.
      for (const [id, url] of Array.from(audioUrlMapRef.current.entries())) {
        if (!activeAudioIds.has(id)) {
          URL.revokeObjectURL(url);
          audioUrlMapRef.current.delete(id);
        }
      }
      // Ensure local audio blobs have playable object URLs.
      for (const entry of entries) {
        if (entry.hasAudio && !entry.audioUploaded && !audioUrlMapRef.current.has(entry.localId)) {
          const blob = await getOfflineAudioBlob(entry.localId).catch(() => null);
          if (blob) audioUrlMapRef.current.set(entry.localId, URL.createObjectURL(blob));
        }
      }
      setLocalEntries(entries);
      setPendingEdits(edits);
      const activeCount = scope
        ? entries.filter((e) => e.scopeId === scope.scopeId).length + edits.filter((e) => e.scopeId === scope.scopeId).length
        : entries.length + edits.length;
      const checks = scope ? await listHabitChecks(scope.scopeId) : [];
      setHabitQueue(checks);
      const rooms = await listPendingRooms();
      setPendingRooms(rooms);
      const waitingRooms = rooms.filter((r) => !r.sentAt && r.scopeId === scope?.scopeId).length;
      setPendingSyncCount(activeCount + checks.length + waitingRooms);
      setMemos(mergeServerAndLocalMemos(
        rawServerMemosRef.current,
        entries,
        edits,
        scope?.scopeId || null,
        audioUrlMapRef.current
      ));
      setStorageAlert(null);
      return { entries, edits, activeCount };
    } catch (err: any) {
      setStorageAlert(err?.message || t(lang, 'queueError'));
      return { entries: [] as OfflineEntry[], edits: [] as PendingEdit[], activeCount: -1 };
    }
  }, []);

  React.useEffect(() => {
    return () => {
      for (const url of audioUrlMapRef.current.values()) URL.revokeObjectURL(url);
      audioUrlMapRef.current.clear();
    };
  }, []);

  React.useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setIsStandalone(true);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  React.useEffect(() => {
    const onSwReady = (e: Event) => {
      const worker = (e as CustomEvent<{ worker?: ServiceWorker }>).detail?.worker;
      if (worker) setWaitingSw(worker);
    };
    window.addEventListener('verriera:sw-update-ready', onSwReady);
    return () => window.removeEventListener('verriera:sw-update-ready', onSwReady);
  }, []);

  // Track visualViewport height so Android 10 Brave's bottom bar + soft keyboard never clip the composer.
  React.useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const syncHeight = () => {
      document.documentElement.style.setProperty('--mobile-vh', `${Math.round(vv.height)}px`);
    };
    syncHeight();
    vv.addEventListener('resize', syncHeight);
    vv.addEventListener('scroll', syncHeight);
    return () => {
      vv.removeEventListener('resize', syncHeight);
      vv.removeEventListener('scroll', syncHeight);
      document.documentElement.style.removeProperty('--mobile-vh');
    };
  }, []);

  const handleApplySwUpdate = React.useCallback(() => {
    if (!waitingSw) return;
    (window as any).__verrieraApplyUpdate = true;
    waitingSw.postMessage({ type: 'VERRIERA_SKIP_WAITING' });
    setWaitingSw(null);
  }, [waitingSw]);

  const handleInstallPwa = React.useCallback(async () => {
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        setInstallPrompt(null);
        setIsStandalone(true);
      }
    } catch { /* ignore */ }
  }, [installPrompt]);

  const handleExportRecovery = React.useCallback(async () => {
    try {
      const { filename, data } = await exportPendingRecovery();
      triggerDownload(filename, { ...data, pendingHabitChecks: habitQueue, pendingRooms });
      return;
    } catch {
      try {
        const { filename, data } = recoveryDownload();
        triggerDownload(filename, data);
      } catch {
        showToast(t(lang, 'queueError'));
      }
    }
  }, [lang, habitQueue, pendingRooms, showToast]);

  const applySnapshotToUi = React.useCallback(
    async (snap: StoredSnapshot, isInitial: boolean, scope: ScopeIdentity) => {
      revision.current = snap.revision;
      setSnapshotAt(snap.syncedAt);
      setSettings(snap.settings);
      setChannelsDoc(snap.channelsDoc);
      rawServerMemosRef.current = snap.memos || [];
      setNotes(snap.notes || []);
      setCanvases(snap.canvases || []);
      setStats(snap.stats || DEFAULT_STATS);
      setWhisper(snap.whisper || DEFAULT_WHISPER);
      setScreenPenAvailable(Boolean(snap.screenPenAvailable));
      await refreshLocalState(scope);
      if (isInitial) {
        const qp = new URLSearchParams(window.location.search);
        const wantedCh = qp.get('channel');
        if (wantedCh && (wantedCh === 'all' || snap.channelsDoc.channels.some((c: Channel) => c.id === wantedCh))) {
          setActiveChannelId(wantedCh);
          setView('stream');
        } else {
          setActiveChannelId(pickInitialRoom(snap.channelsDoc.channels, windowRoom()));
          setView(startupView(snap.settings));
        }
        if (snap.canvases?.length) setActiveCanvasId(snap.canvases[0].id);
      }
    },
    [refreshLocalState]
  );

  const applyBootstrapData = React.useCallback(async (data: any, isInitial: boolean) => {
    const scope: ScopeIdentity = {
      scopeId: data.scopeId || (data.vaultPath ? `local:${data.vaultId || 'default'}` : `remote:${data.vaultId || 'default'}:${data.pairingId || ''}`),
      vaultId: data.vaultId || 'default',
      pairingId: data.pairingId || '',
      isRemote: !data.vaultPath,
      updatedAt: localIsoNow(),
    };
    const prevScope = activeScopeRef.current;
    updateScope(scope);
    await persistActiveScope(scope).catch(() => {});
    if (!prevScope || prevScope.vaultId === scope.vaultId) {
      await migrateLegacySyncQueue(scope).catch(() => {});
    }
    const syncedAt = localIsoNow();
    revision.current = data.revision;
    setSnapshotAt(syncedAt);
    setIsOffline(false);
    setSettings(data.settings);
    setChannelsDoc(data.channelsDoc);
    const madeHere = await listPendingRooms(scope.scopeId).catch(() => [] as PendingRoom[]);
    const rooms = overlayRooms(data.channelsDoc, madeHere, scope.scopeId);
    for (const room of madeHere) {
      // This list may have been read just before the PC got the room, so a missing one is given a minute.
      const listed = [...data.channelsDoc.categories, ...data.channelsDoc.channels].some((c: { id: string }) => c.id === room.id);
      if (room.sentAt && (listed || Date.now() - room.sentAt > 60_000)) await setMeta(room.key, null).catch(() => {});
    }
    rawServerMemosRef.current = data.memos;
    setNotes(data.notes);
    setCanvases(data.canvases);
    setStats(data.stats);
    setWhisper(data.whisper);
    setVaultPath(data.vaultPath);
    setOtherWriter(data.otherWriter || null);
    setNewVault(data.newVault || null);
    setUpdates(data.updates || null);
    setDeviceConnected(data.deviceConnected ?? null);
    setScreenPenAvailable(data.screenPenAvailable);
    await saveSnapshot({
      scopeId: scope.scopeId,
      vaultId: scope.vaultId,
      pairingId: scope.pairingId,
      revision: data.revision,
      syncedAt,
      settings: data.settings,
      channelsDoc: data.channelsDoc,
      memos: data.memos,
      notes: data.notes,
      canvases: data.canvases,
      stats: data.stats,
      whisper: data.whisper,
      screenPenAvailable: Boolean(data.screenPenAvailable),
    }).catch(() => {});
    await refreshLocalState(scope);
    notifySyncTabs('SNAPSHOT_UPDATED');

    if (isInitial) {
      const qp = new URLSearchParams(window.location.search);
      const wantedCh = qp.get('channel');
      if (wantedCh && (wantedCh === 'all' || data.channelsDoc.channels.some((c: Channel) => c.id === wantedCh))) {
        setActiveChannelId(wantedCh);
        setView('stream');
      } else {
        setActiveChannelId(pickInitialRoom(data.channelsDoc.channels, windowRoom()));
        setView(startupView(data.settings));
      }
      if (data.canvases.length) setActiveCanvasId(data.canvases[0].id);
    } else {
      setActiveChannelId((cur) =>
        cur === 'all' || rooms.channels.some((c: Channel) => c.id === cur)
          ? cur
          : pickInitialRoom(rooms.channels, null)
      );
      setActiveNoteId((cur) =>
        cur && data.notes.some((n: Note) => n.id === cur) ? cur : null
      );
      setActiveCanvasId((cur) =>
        cur && data.canvases.some((c: CanvasSummary) => c.id === cur) ? cur : data.canvases[0]?.id || null
      );
    }
  }, [refreshLocalState, updateScope]);

  const loadApp = React.useCallback(async (isInitial: boolean, hasExplicitPair = false) => {
    let showedSnapshot = false;
    let cachedScope: ScopeIdentity | null = null;
    if (isInitial && !hasExplicitPair) {
      try {
        cachedScope = await getActiveScope();
        if (cachedScope) {
          updateScope(cachedScope);
          await migrateLegacySyncQueue(cachedScope).catch(() => {});
          const recovered = await recoverInterruptedRecordings().catch(() => []);
          if (recovered.length) {
            showToast(t(settings.uiLanguage || 'en', 'recoveredRecording'));
          }
          const snap = await loadSnapshot(cachedScope.scopeId);
          if (snap) {
            await applySnapshotToUi(snap, true, cachedScope);
            setLoaded(true);
            showedSnapshot = true;
          }
        }
      } catch (err: any) {
        setStorageAlert(err?.message || t(lang, 'queueError'));
      }
    }

    try {
      const auth = await api.authStatus();
      if (auth.needsPair) {
        setNeedsPair(true);
        await refreshLocalState(cachedScope);
        setLoaded(true);
        return;
      }
      setNeedsPair(false);
      setIsOffline(false);
      const serverScope: ScopeIdentity | null = auth.scopeId && auth.vaultId ? {
        scopeId: auth.scopeId,
        vaultId: auth.vaultId,
        pairingId: auth.pairingId || '',
        isRemote: auth.remote,
        updatedAt: localIsoNow(),
      } : null;

      if (serverScope) {
        // Never auto-send entries saved under a different vault or revoked pairing.
        if (!cachedScope || (cachedScope.vaultId === serverScope.vaultId && cachedScope.pairingId === serverScope.pairingId)) {
          updateScope(serverScope);
          await persistActiveScope(serverScope).catch(() => {});
          await migrateLegacySyncQueue(serverScope).catch(() => {});
          await flushHabits(serverScope.scopeId).catch(() => {});
          await flushOfflineQueue({
            scope: serverScope,
            force: false,
            onEntryChange: () => { void refreshLocalState(serverScope); },
          }).catch(() => {});
        } else {
          // Vault changed or pairing rotated: keep old entries strictly isolated/quarantined.
          updateScope(serverScope);
          await persistActiveScope(serverScope).catch(() => {});
        }
      }

      const data = await api.bootstrap();
      await applyBootstrapData(data, isInitial && !showedSnapshot);
    } catch (err: any) {
      if (err instanceof ApiError && err.needsPair) {
        setNeedsPair(true);
        await refreshLocalState(cachedScope);
      } else if (isNetworkError(err)) {
        setIsOffline(true);
        if (!showedSnapshot) showToast(t(settings.uiLanguage || 'en', 'noSnapshotYet'));
      } else if (!showedSnapshot) {
        showToast(t(lang, 'toastBackend').replace('{error}', err.message));
      }
    } finally {
      setLoaded(true);
    }
  }, [applyBootstrapData, applySnapshotToUi, refreshLocalState, settings.uiLanguage, showToast, updateScope]);

  // Initial auth check + bootstrap (supports ?pair=123456 from QR code)
  const startedRef = React.useRef(false);
  React.useEffect(() => {
    const qp = new URLSearchParams(window.location.search);
    const pairParam = new URLSearchParams(location.hash.slice(1)).get('pair') || qp.get('pair');
    if (pairParam) {
      setPairInitialPin(pairParam.replace(/\D/g, '').slice(0, 6));
      qp.delete('pair');
      const nextUrl = `${window.location.pathname}${qp.toString() ? `?${qp.toString()}` : ''}${location.hash.startsWith('#pair=') ? '' : location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    }
    // Once per start. A changed language makes a new loadApp, and running that would jump back to the first screen.
    if (startedRef.current) return;
    startedRef.current = true;
    void loadApp(true, Boolean(pairParam));
  }, [loadApp]);

  const handleSync = React.useCallback(
    async (opts?: { silent?: boolean; force?: boolean }) => {
      if (syncingRef.current || needsPair) return;
      syncingRef.current = true;
      setSyncing(true);
      try {
        const auth = await api.authStatus();
        if (auth.needsPair) {
          setNeedsPair(true);
          await refreshLocalState();
          return;
        }
        const scope: ScopeIdentity | null = auth.scopeId && auth.vaultId ? {
          scopeId: auth.scopeId,
          vaultId: auth.vaultId,
          pairingId: auth.pairingId || '',
          isRemote: auth.remote,
          updatedAt: localIsoNow(),
        } : activeScopeRef.current;

        let pushed = 0;
        let remaining = 0;
        if (scope) {
          const prev = activeScopeRef.current;
          updateScope(scope);
          await persistActiveScope(scope).catch(() => {});
          if (!prev || prev.vaultId === scope.vaultId) {
            await migrateLegacySyncQueue(scope).catch(() => {});
          }
          const flushed = await flushOfflineQueue({
            scope,
            force: Boolean(opts?.force),
            onEntryChange: () => { void refreshLocalState(scope); },
          });
          if (flushed.needsPair) {
            setNeedsPair(true);
            return;
          }
          pushed = flushed.pushed + await flushHabits(scope.scopeId);
          remaining = flushed.remaining;
        }
        const data = await api.bootstrap();
        await applyBootstrapData(data, false);
        setSyncVersion((v) => v + 1);
        setIsOffline(false);
        if (remaining > 0) {
          if (!opts?.silent) showToast(t(lang, 'queueWarning'));
        } else if (!opts?.silent || pushed > 0) {
          showToast(
            pushed > 0
              ? `${t(settings.uiLanguage || 'en', 'syncedPushed')} ${pushed}`
              : t(settings.uiLanguage || 'en', 'syncedNow')
          );
        }
      } catch (err: any) {
        if (err instanceof ApiError && err.needsPair) {
          setNeedsPair(true);
        } else if (isNetworkError(err)) {
          setIsOffline(true);
          if (!opts?.silent) showToast(t(settings.uiLanguage || 'en', 'offlineNow'));
        } else if (!opts?.silent) {
          showToast(t(lang, 'toastSyncFailed').replace('{error}', err.message));
        }
      } finally {
        await refreshLocalState().catch(() => {});
        syncingRef.current = false;
        setSyncing(false);
      }
    },
    [needsPair, applyBootstrapData, refreshLocalState, showToast, settings.uiLanguage, lang, updateScope]
  );

  React.useEffect(() => {
    const unsub = subscribeSyncTabs((type) => {
      if (type === 'QUEUE_CHANGED' || type === 'SYNC_DONE') {
        void refreshLocalState();
      } else if (type === 'SNAPSHOT_UPDATED' && activeScopeRef.current) {
        void loadSnapshot(activeScopeRef.current.scopeId).then((snap) => {
          if (snap && activeScopeRef.current) void applySnapshotToUi(snap, false, activeScopeRef.current);
        }).catch(() => {});
      }
    });
    return unsub;
  }, [refreshLocalState, applySnapshotToUi]);

  const hasPendingTranscripts = React.useMemo(
    () => rawMemos.some((m) => !m.offline && (m.transcriptStatus === 'queued' || m.transcriptStatus === 'transcribing')),
    [rawMemos]
  );

  // Check a small change token while reading (also live-updates when Whisper finishes on desktop or phone).
  React.useEffect(() => {
    if (!loaded || needsPair || syncing || (!settings.lanAccess && !hasPendingTranscripts)) return;
    if (view !== 'home' && view !== 'stream' && !isOffline) return;
    let active = true;
    let checking = false;
    const idle = () => document.visibilityState === 'visible' &&
      !document.querySelector('.modal-backdrop, article textarea, .comp-btn.recording, .comp-btn.busy') &&
      !document.activeElement?.matches('input, textarea, [contenteditable=true]');
    const timer = window.setInterval(async () => {
      if (!idle() || checking || !navigator.onLine) return;
      checking = true;
      try {
        const latest = await api.revision();
        if (active && idle() && latest.revision && (isOffline || revision.current !== latest.revision)) {
          // The PC is back: send what is waiting now instead of at its next retry time.
          await handleSync({ silent: true, force: isOffline });
        }
      } catch (err) {
        if (active && err instanceof ApiError && err.needsPair) setNeedsPair(true);
        else if (active && isNetworkError(err)) setIsOffline(true);
      } finally { checking = false; }
    }, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [loaded, needsPair, syncing, isOffline, settings.lanAccess, hasPendingTranscripts, view, handleSync]);

  const homeStats = React.useMemo(() => overlayHabits(stats, habitQueue, activeScope?.scopeId),
    [stats, habitQueue, activeScope?.scopeId]);
  React.useEffect(() => {
    if (!habitQueue.length || !navigator.onLine || !loaded || needsPair) return;
    const timer = window.setTimeout(() => void handleSync({ silent: true }), 380);
    return () => window.clearTimeout(timer);
  }, [habitQueue.at(-1)?.key, loaded, needsPair, handleSync]);

  // Short-lived writes already have the sync indicator. Only surface recovery
  // actions when a queue persists, independently of changes in its size.
  const [delayedWarning, setDelayedWarning] = React.useState(false);
  const hasPending = pendingSyncCount > 0;
  React.useEffect(() => {
    if (!hasPending) { setDelayedWarning(false); return; }
    const timer = window.setTimeout(() => setDelayedWarning(true), 1800);
    return () => window.clearTimeout(timer);
  }, [hasPending, activeScope?.scopeId]);

  // Periodically retry due queued entries while open (backoff respected inside flushOfflineQueue).
  React.useEffect(() => {
    if (!loaded || needsPair || pendingSyncCount <= 0 || syncing) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) void handleSync({ silent: true });
    }, 15000);
    return () => window.clearInterval(timer);
  }, [loaded, needsPair, pendingSyncCount, syncing, handleSync]);

  // Auto-sync gently when returning to the app or regaining connectivity
  React.useEffect(() => {
    if (!loaded || needsPair) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void handleSync({ silent: true, force: true });
    };
    const onOnline = () => void handleSync({ silent: false, force: true });
    const onOffline = () => setIsOffline(true);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('pageshow', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('pageshow', onVisible);
    };
  }, [loaded, needsPair, handleSync]);

  // Global hotkeys: Ctrl+K Command Palette, Alt+P Screen Pen
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const letter = keyLetter(e);
      if ((e.ctrlKey || e.metaKey) && !e.altKey && letter === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if (e.altKey && !e.ctrlKey && letter === 'p') {
        e.preventDefault();
        setPenActive((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The Screen Pen has its own Ctrl+A.
  React.useEffect(() => {
    if (penActive) return;
    window.addEventListener('keydown', selectBoxText);
    return () => window.removeEventListener('keydown', selectBoxText);
  }, [penActive]);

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

  const settingsTurn = React.useRef(0);
  const settingsSave = React.useRef<Promise<unknown>>(Promise.resolve());
  React.useEffect(() => {
    if (updates !== 'github' || !settings.updateCheck) return;
    // The app can stay open for days. A failed check is tried again an hour later.
    const check = () => { findUpdate(api.latestVersion).then(setNewVersion, () => {}); };
    check();
    const timer = window.setInterval(check, 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [updates, settings.updateCheck]);

  const handleCheckUpdates = async () => {
    try {
      const found = await findUpdate(api.latestVersion, true);
      setNewVersion(found);
      showToast(found ? t(lang, 'updateAvailable').replace('{version}', found) : t(lang, 'updateNone'));
    } catch {
      showToast(t(lang, 'updateFailed'));
    }
  };

  const handleUpdateSettings = async (patch: Partial<Settings>) => {
    const scopeId = activeScopeRef.current?.scopeId;
    setSettings((s) => ({ ...s, ...patch }));
    // One after the other, and only the last answer is shown: an older one would undo newer typing in a Home box.
    const turn = ++settingsTurn.current;
    const save = settingsSave.current.then(() => api.saveSettings(patch));
    settingsSave.current = save.catch(() => {});
    try {
      const saved = await save;
      if (scopeId !== activeScopeRef.current?.scopeId) return;
      if (turn === settingsTurn.current) setSettings(saved);
      if (scopeId && patch.startupScreen) {
        await patchSnapshot(scopeId, { settings: saved }).catch(() => showToast(t(lang, 'storageUnavailable')));
      }
    } catch (err: any) {
      if (patch.startupScreen) setSettings(s => ({ ...s, startupScreen: settings.startupScreen }));
      showToast(err.message);
    }
  };

  const handleCreateMemo = async (payload: Partial<Memo> & { body: string }, draftKey?: string) => {
    const scope = activeScopeRef.current;
    if (!scope) {
      throw new Error(t(lang, 'noSnapshotYet'));
    }
    const created = payload.created || localIsoNow();
    const localId = newLocalId('offline');
    const entry: OfflineEntry = {
      localId,
      scopeId: scope.scopeId,
      vaultId: scope.vaultId,
      pairingId: scope.pairingId,
      channel: payload.channel || 'inbox',
      created,
      timezone: localTimeZone(),
      body: payload.body,
      tags: Array.isArray(payload.tags) ? payload.tags : extractTagsLocal(payload.body),
      links: extractWikilinksLocal(payload.body),
      attachments: payload.attachments || [],
      highlights: payload.highlights || [],
      kind: payload.kind || (payload.audio ? 'voice' : 'text'),
      language: payload.language || null,
      canvasRef: payload.canvasRef || null,
      replyTo: payload.replyTo || null,
      pinned: Boolean(payload.pinned),
      audioUrl: payload.audio || null,
      hasAudio: Boolean(payload.audio),
      audioMime: '',
      audioFilename: '',
      audioSize: 0,
      audioDurationSec: null,
      audioUploaded: Boolean(payload.audio),
      whisperLanguage: payload.language || 'auto',
      whisperModel: '',
      whisperMixed: true,
      syncState: 'saved_local',
      retryCount: 0,
      nextRetryAt: 0,
      lastError: null,
      serverMemoId: null,
      queuedAt: localIsoNow(),
      updatedAt: localIsoNow(),
    };
    // Strictly commit to IndexedDB BEFORE clearing draft or showing as saved!
    try {
      await commitOfflineEntry(entry);
    } catch (err: any) {
      setStorageAlert(err?.message || t(lang, 'storageFullAlert'));
      throw new Error(err?.message || t(lang, 'storageFullAlert'));
    }
    if (draftKey) {
      try { localStorage.removeItem(draftKey); } catch {}
    }
    void requestPersistence();
    await refreshLocalState(scope);
    notifySyncTabs('QUEUE_CHANGED');

    if (typeof navigator !== 'undefined' && navigator.onLine && !needsPair) {
      const sending = flushOfflineQueue({
        scope,
        force: true,
        onEntryChange: () => { void refreshLocalState(scope); },
      }).then(async (flushed) => {
        if (flushed.needsPair) {
          setNeedsPair(true);
          return false;
        }
        if (flushed.syncedMemos.length) {
          const byId = new Map(rawServerMemosRef.current.map((m) => [m.id, m]));
          for (const m of flushed.syncedMemos) byId.set(m.id, m);
          rawServerMemosRef.current = Array.from(byId.values());
          if (flushed.latestStats) setStats(flushed.latestStats);
          await refreshLocalState(scope);
          setIsOffline(false);
          return true;
        }
        await refreshLocalState(scope);
        return false;
      }).catch(() => false);
      // The entry is already safe on this device. When the PC does not answer quickly, keep sending
      // in the background instead of locking the composer until the request times out.
      const sent = await Promise.race([
        sending,
        new Promise<false>((resolve) => window.setTimeout(() => resolve(false), 2500)),
      ]);
      if (!sent) showToast(scope.isRemote ? t(lang, 'savedOnPhone') : t(lang, 'savedLocally'));
      return sent;
    }
    setIsOffline(true);
    showToast(scope.isRemote ? t(lang, 'savedOnPhone') : t(lang, 'savedLocally'));
    return false;
  };

  const handleCreateVoiceMemo = async (audioBlob: Blob, meta: VoiceMemoDraftMeta, draftKey?: string) => {
    const scope = activeScopeRef.current;
    if (!scope) {
      throw new Error(t(lang, 'noSnapshotYet'));
    }
    const now = localIsoNow();
    const localId = newLocalId('offline');
    const entry: OfflineEntry = {
      localId,
      scopeId: scope.scopeId,
      vaultId: scope.vaultId,
      pairingId: scope.pairingId,
      channel: meta.channel || 'inbox',
      created: meta.created || now,
      timezone: localTimeZone(),
      body: meta.body.trim(),
      tags: extractTagsLocal(meta.body),
      links: extractWikilinksLocal(meta.body),
      attachments: meta.attachments || [],
      highlights: [],
      kind: 'voice',
      language: meta.language === 'auto' ? null : meta.language,
      canvasRef: null,
      replyTo: null,
      pinned: false,
      audioUrl: null,
      hasAudio: true,
      audioMime: meta.mime || audioBlob.type || 'audio/webm',
      audioFilename: meta.filename || `voice_${Date.now()}.webm`,
      audioSize: audioBlob.size,
      audioDurationSec: null,
      audioUploaded: false,
      whisperLanguage: meta.language || 'auto',
      whisperModel: meta.model || '',
      whisperMixed: meta.mixed,
      syncState: 'saved_local',
      retryCount: 0,
      nextRetryAt: 0,
      lastError: null,
      serverMemoId: null,
      queuedAt: now,
      updatedAt: now,
    };
    // Atomic single-transaction commit: entry + audio blob + clear recording chunks!
    try {
      await commitOfflineEntry(entry, audioBlob, meta.sessionId);
    } catch (err: any) {
      setStorageAlert(err?.message || t(lang, 'storageFullAlert'));
      throw new Error(err?.message || t(lang, 'storageFullAlert'));
    }
    if (draftKey) {
      try { localStorage.removeItem(draftKey); } catch {}
    }
    void requestPersistence();
    await refreshLocalState(scope);
    notifySyncTabs('QUEUE_CHANGED');

    // Fire-and-forget upload so Stop never blocks waiting for network or Whisper inference.
    if (typeof navigator !== 'undefined' && navigator.onLine && !needsPair) {
      void flushOfflineQueue({
        scope,
        force: true,
        onEntryChange: () => { void refreshLocalState(scope); },
      }).then(async (flushed) => {
        if (flushed.needsPair) {
          setNeedsPair(true);
          return;
        }
        if (flushed.syncedMemos.length) {
          const byId = new Map(rawServerMemosRef.current.map((m) => [m.id, m]));
          for (const m of flushed.syncedMemos) byId.set(m.id, m);
          rawServerMemosRef.current = Array.from(byId.values());
          if (flushed.latestStats) setStats(flushed.latestStats);
          setIsOffline(false);
        }
        await refreshLocalState(scope);
      }).catch(() => {});
    } else {
      setIsOffline(true);
    }
    return true;
  };

  keepRecording.current = (file) => handleCreateVoiceMemo(file, {
    channel: 'inbox', body: '', attachments: [], filename: file.name, mime: file.type,
    language: settings.whisperLanguage, model: settings.whisperModel, mixed: settings.whisperMixed,
  });

  const handleUpdateMemo = async (id: string, patch: Partial<Memo>) => {
    const scope = activeScopeRef.current;
    const localMatch = localEntries.find((e) => e.localId === id);
    if (localMatch) {
      const nextBody = patch.body !== undefined ? patch.body : localMatch.body;
      const kept = await updateOfflineEntry(id, {
        body: nextBody,
        channel: patch.channel ?? localMatch.channel,
        pinned: patch.pinned ?? localMatch.pinned,
        highlights: patch.highlights ?? localMatch.highlights,
        tags: extractTagsLocal(nextBody),
        links: extractWikilinksLocal(nextBody),
        nextRetryAt: 0,
      });
      if (kept) {
        await refreshLocalState(scope);
        notifySyncTabs('QUEUE_CHANGED');
        return;
      }
      // It reached the PC while being edited, so this is now an edit of the saved entry.
      id = memoKeyLocal(id);
    }

    const raw = rawServerMemosRef.current.find((m) => m.id === id);
    const actualPatch = raw ? originalMemoPatch(lang, raw, patch) : patch;
    if (!scope) {
      const res = await api.updateMemo(id, actualPatch);
      rawServerMemosRef.current = rawServerMemosRef.current.map((m) => (m.id === id ? res.memo : m));
      setStats(res.stats);
      await refreshLocalState(scope);
      return;
    }
    const existingEdit = pendingEdits.find((e) => e.editId === `memo:${id}`);
    const baseUpdated = existingEdit?.baseUpdated ?? (raw?.contentUpdated || raw?.updated || null);
    const edit: PendingEdit = {
      editId: `memo:${id}`,
      scopeId: scope.scopeId,
      vaultId: scope.vaultId,
      pairingId: scope.pairingId,
      memoId: id,
      op: 'patch',
      patch: { ...(existingEdit?.patch || {}), ...actualPatch },
      baseUpdated,
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: existingEdit?.createdAt || localIsoNow(),
      updatedAt: localIsoNow(),
    };
    await putPendingEdit(edit);
    await refreshLocalState(scope);
    notifySyncTabs('QUEUE_CHANGED');
    if (typeof navigator !== 'undefined' && navigator.onLine && !needsPair) {
      const flushed = await flushOfflineQueue({
        scope,
        force: true,
        onEntryChange: () => { void refreshLocalState(scope); },
      });
      if (flushed.needsPair) { setNeedsPair(true); return; }
      if (flushed.syncedMemos.length) {
        const byId = new Map(rawServerMemosRef.current.map((m) => [m.id, m]));
        for (const m of flushed.syncedMemos) byId.set(m.id, m);
        rawServerMemosRef.current = Array.from(byId.values());
        if (flushed.latestStats) setStats(flushed.latestStats);
        setIsOffline(false);
      }
      await refreshLocalState(scope);
    }
  };

  const commitDeletes = React.useCallback(async (scope: ScopeIdentity, ids: string[], confirmed: boolean) => {
    setDeleting(prev => [...prev, ...ids]);
    try {
      await queueStreamDeletes(scope, ids);
      notifySyncTabs('QUEUE_CHANGED');
      if (scope.scopeId !== activeScopeRef.current?.scopeId) return;
      await refreshLocalState(scope);
      if (confirmed) showToast(t(lang, 'streamDeleted'));
      if (navigator.onLine) void handleSync({ silent: true, force: true });
    } catch {
      showToast(t(lang, 'streamDeleteFailed'));
    } finally {
      setDeleting(prev => prev.filter(id => !ids.includes(id)));
    }
  }, [refreshLocalState, handleSync, lang, showToast]);

  // A refresh during the grace period safely cancels the unsent deletion.
  // Syncs, room switches and toast updates must never restart the timer.
  const commitDeletesRef = React.useRef(commitDeletes);
  React.useLayoutEffect(() => { commitDeletesRef.current = commitDeletes; }, [commitDeletes]);
  React.useEffect(() => {
    if (!undoBatch) return;
    if (undoBatch.scopeId !== activeScope?.scopeId || needsPair) {
      setUndoBatch(null);
      return;
    }
    const timer = window.setTimeout(() => {
      const scope = activeScopeRef.current;
      setUndoBatch(null);
      if (scope?.scopeId === undoBatch.scopeId) void commitDeletesRef.current(scope, undoBatch.ids, false);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [undoBatch, activeScope?.scopeId, needsPair]);

  const handleDeleteMemo = async (id: string) => {
    const scope = activeScopeRef.current;
    if (!scope) return showToast(t(lang, 'streamDeleteFailed'));
    if (!confirmStreamDelete) {
      setUndoBatch(prev => ({
        scopeId: scope.scopeId,
        ids: prev?.scopeId === scope.scopeId ? [...new Set([...prev.ids, id])] : [id],
      }));
      return;
    }
    const memo = memos.find(m => m.id === id);
    if (!memo) return;
    const room = channelsDoc.channels.find(c => c.id === memo.channel)?.name || memo.channel;
    const text = (memo.body || memo.transcriptCorrection || memo.transcript ||
      memo.attachments?.[0]?.name || (memo.audio ? t(lang, 'voice') : memo.kind)).replace(/\s+/g, ' ').trim();
    const ok = await appConfirm({
      context: <><MessageSquareText size={16} aria-hidden />#{room} · {memo.date}</>,
      title: t(lang, 'confirmDeleteMemo'),
      preview: text.length > 140 ? text.slice(0, 139) + '…' : text,
      message: t(lang, 'entryDeleteImpact'),
      confirmText: t(lang, 'delete'), cancelText: t(lang, 'cancel'), danger: true,
    });
    if (ok && scope.scopeId === activeScopeRef.current?.scopeId) await commitDeletes(scope, [id], true);
  };

  const handleRetryEntry = async (localId: string) => {
    await updateOfflineEntry(localId, { nextRetryAt: 0, syncState: 'waiting', lastError: null });
    await refreshLocalState();
    await handleSync({ force: true });
  };

  const handleRetryTranscript = async (memoId: string, language: DictationLanguage) => {
    try {
      const res = await api.transcribeMemo(memoId, { language });
      rawServerMemosRef.current = rawServerMemosRef.current.map((m) => (m.id === memoId ? res.memo : m));
      setStats(res.stats);
      await refreshLocalState();
      showToast(t(lang, 'transcribingLabel'));
    } catch (err: any) {
      if (err instanceof ApiError && err.data?.memo) {
        rawServerMemosRef.current = rawServerMemosRef.current.map((m) => (m.id === memoId ? err.data.memo : m));
        await refreshLocalState();
      }
      showToast(err?.message || t(lang, 'transcribeFailed'));
    }
  };

  const handleResolveConflict = async (memo: Memo, action: 'keep_mine' | 'keep_pc' | 'save_both') => {
    const scope = activeScopeRef.current;
    const isLocalEntry = localEntries.some((e) => e.localId === memo.id);
    if (isLocalEntry) {
      if (action === 'keep_pc') {
        await removeOfflineEntry(memo.id);
        await refreshLocalState(scope);
        return;
      }
      if (action === 'save_both') {
        const entry = localEntries.find((e) => e.localId === memo.id)!;
        const blob = entry.hasAudio && !entry.audioUploaded ? await getOfflineAudioBlob(entry.localId) : null;
        await commitOfflineEntry(
          { ...entry, localId: newLocalId('offline'), syncState: 'waiting', lastError: null, nextRetryAt: 0, retryCount: 0, updatedAt: localIsoNow() },
          blob
        );
        await removeOfflineEntry(memo.id);
        await handleSync({ force: true });
        return;
      }
      // The PC already has an entry with this ID, so sending it again would only conflict again.
      const mine = localEntries.find((e) => e.localId === memo.id)!;
      const memoId = memoKeyLocal(mine.localId);
      const now = localIsoNow();
      await putPendingEdit({
        editId: `memo:${memoId}`, memoId, op: 'patch',
        scopeId: mine.scopeId, vaultId: mine.vaultId, pairingId: mine.pairingId,
        patch: { body: mine.body, channel: mine.channel, pinned: mine.pinned, highlights: mine.highlights },
        baseUpdated: null, retryCount: 0, nextRetryAt: 0, createdAt: now, updatedAt: now,
      });
      await removeOfflineEntry(mine.localId);
      await handleSync({ force: true });
      return;
    }

    const editId = `memo:${memo.id}`;
    if (action === 'keep_pc') {
      await removePendingEdit(editId);
      await refreshLocalState(scope);
      return;
    }
    if (action === 'save_both') {
      await removePendingEdit(editId);
      await handleCreateMemo({
        channel: memo.channel,
        body: memo.body,
        attachments: memo.attachments,
        highlights: memo.highlights,
        kind: memo.kind,
      });
      await handleSync({ force: true });
      return;
    }
    // keep_mine
    const existing = pendingEdits.find((e) => e.editId === editId);
    if (existing) {
      await putPendingEdit({
        ...existing,
        conflict: false,
        conflictKind: null,
        baseUpdated: memo.conflictServer?.contentUpdated || memo.conflictServer?.updated || null,
        lastError: null,
        nextRetryAt: 0,
        updatedAt: localIsoNow(),
      });
      await handleSync({ force: true });
    }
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

  // A failed action shows its reason instead of doing nothing.
  const guarded = <A extends unknown[]>(action: (...args: A) => Promise<void>) => async (...args: A) => {
    try { await action(...args); } catch (err: any) { showToast(err?.message || t(lang, 'actionFailed')); }
  };

  // Channel context menu handlers (Pin, Unread, Rename, Move, Fork, Archive, Export, Clear, Delete)
  const handleTogglePinChannel = guarded(async (ch: Channel) => {
    const res = await api.updateChannel(ch.id, { pinned: !ch.pinned });
    setChannelsDoc(res.channelsDoc);
    showToast(t(lang, ch.pinned ? 'toastUnpinned' : 'toastPinned').replace('{room}', () => ch.name));
  });

  const handleToggleUnreadChannel = guarded(async (ch: Channel) => {
    const res = await api.updateChannel(ch.id, { unread: !ch.unread });
    setChannelsDoc(res.channelsDoc);
  });

  const handleMoveChannel = guarded(async (ch: Channel, categoryId: string) => {
    const res = await api.updateChannel(ch.id, { category: categoryId, archived: false });
    setChannelsDoc(res.channelsDoc);
    const catName = channelsDoc.categories.find((c) => c.id === categoryId)?.name || categoryId;
    showToast(t(lang, 'toastMovedRoom').replace('{room}', () => ch.name).replace('{category}', () => catName));
  });

  // To-do lists: a room at the top of a section, and whether the section's tasks show on Home.
  const handleAddTodoList = async (category: string): Promise<string> => {
    const color = channelsDoc.categories.find((c) => c.id === category)?.color;
    const res = await api.createChannel({ name: t(lang, 'sendToTodo'), category, color, icon: 'check-square', todo: true });
    setChannelsDoc(res.channelsDoc);
    return res.channel.id;
  };
  const handleShowTasksHome = async (category: string, show: boolean) => {
    try {
      setChannelsDoc((await api.updateCategory(category, { tasksHome: show })).channelsDoc);
    } catch (err: any) { showToast(err.message); }
  };

  // Reorder categories and rooms: show the new order at once, then save only the ids.
  const saveRoomOrder = async (next: ChannelsDoc | null, movedRoom?: string) => {
    if (!next) return;
    const before = pcChannelsDoc;
    setChannelsDoc(next);
    const moved = movedRoom && next.channels.find((c) => c.id === movedRoom);
    try {
      const res = await api.reorderRooms(
        { categories: next.categories.map((c) => c.id), channels: next.channels.map((c) => c.id) },
        moved ? { [moved.id]: moved.category } : {},
      );
      setChannelsDoc(res.channelsDoc);
    } catch (err: any) {
      setChannelsDoc(before);
      showToast(err.message || t(lang, 'reorderFailed'));
    }
  };

  // Drag a room onto another room or a category, or drag a category by its header.
  const dragItem = React.useRef<{ kind: 'room' | 'cat'; id: string } | null>(null);
  const [dropHint, setDropHint] = React.useState<{ kind: 'room' | 'cat' | 'into'; id: string; where?: 'before' | 'after' } | null>(null);
  const showDropHint = (hint: typeof dropHint) => setDropHint((cur) =>
    cur?.kind === hint?.kind && cur?.id === hint?.id && cur?.where === hint?.where ? cur : hint);
  const endDrag = () => {
    dragItem.current = null;
    setDropHint(null);
  };
  const halfOf = (e: React.DragEvent<HTMLElement>, el: HTMLElement): 'before' | 'after' => {
    const r = el.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
  };
  const roomDragProps = (ch: Channel) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent<HTMLDivElement>) => {
      e.stopPropagation();
      dragItem.current = { kind: 'room', id: ch.id };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', '#' + ch.name);
      setCtxMenu(null);
    },
    onDragEnd: endDrag,
    onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
      const d = dragItem.current;
      if (d?.kind !== 'room') return; // a category drag is handled by the category block
      e.preventDefault();
      e.stopPropagation();
      if (d.id === ch.id) return showDropHint(null);
      showDropHint({ kind: 'room', id: ch.id, where: halfOf(e, e.currentTarget) });
    },
    onDrop: (e: React.DragEvent<HTMLDivElement>) => {
      const d = dragItem.current;
      if (d?.kind !== 'room') return;
      e.preventDefault();
      e.stopPropagation();
      const where = halfOf(e, e.currentTarget);
      endDrag();
      void saveRoomOrder(dropRoom(rawChannelsDoc, d.id, ch.id, where), d.id);
    },
  });
  const categoryDragProps = (cat: Category) => ({
    onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
      const d = dragItem.current;
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      if (d.kind === 'room') return showDropHint({ kind: 'into', id: cat.id });
      if (d.id === cat.id) return showDropHint(null);
      showDropHint({ kind: 'cat', id: cat.id, where: halfOf(e, e.currentTarget) });
    },
    onDrop: (e: React.DragEvent<HTMLDivElement>) => {
      const d = dragItem.current;
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      const where = halfOf(e, e.currentTarget);
      endDrag();
      if (d.kind === 'room') void saveRoomOrder(placeRoom(rawChannelsDoc, d.id, cat.id, null), d.id);
      else void saveRoomOrder(dropCategory(rawChannelsDoc, d.id, cat.id, where));
    },
  });

  const handleForkChannel = async (ch: Channel) => {
    const desired = await appPrompt({
      title: `${t(lang, 'fork')} #${ch.name}`,
      label: t(lang, 'channelName'),
      placeholder: `${ch.name} fork`,
      defaultValue: `${ch.name} fork`,
      confirmText: t(lang, 'fork'),
      cancelText: t(lang, 'cancel'),
    });
    if (desired === null) return;
    const res = await api.forkChannel(ch.id, desired.trim() || undefined).catch((err: Error) => {
      showToast(err.message);
      return null;
    });
    if (!res) return;
    setChannelsDoc(res.channelsDoc);
    rawServerMemosRef.current = [...rawServerMemosRef.current, ...res.memos];
    void refreshLocalState();
    setStats(res.stats);
    setActiveChannelId(res.channel.id);
    setView('stream');
    showToast(t(lang, 'toastForked').replace('{room}', () => ch.name).replace('{copy}', res.channel.name).replace('{n}', String(res.memos.length)));
  };

  const handleToggleArchiveChannel = guarded(async (ch: Channel) => {
    const nextArchived = !ch.archived;
    const res = await api.updateChannel(ch.id, { archived: nextArchived, pinned: nextArchived ? false : ch.pinned });
    setChannelsDoc(res.channelsDoc);
    if (nextArchived && activeChannelId === ch.id) {
      const next = res.channelsDoc.channels.find((c) => !c.archived && c.id !== ch.id);
      setActiveChannelId(next ? next.id : 'all');
    }
    showToast(t(lang, nextArchived ? 'toastArchived' : 'toastRestored').replace('{room}', () => ch.name));
  });

  const handleClearChannelMemos = guarded(async (ch: Channel) => {
    const count = stats.channelCounts[ch.id] || 0;
    const ok = await appConfirm({
      context: <><MessageSquareText size={16} aria-hidden />#{ch.name}</>,
      title: t(lang, 'clearAllMemos'),
      message: t(lang, 'clearRoomImpact').replace('{count}', String(count)),
      confirmText: t(lang, 'delete'),
      cancelText: t(lang, 'cancel'),
      danger: true,
    });
    if (!ok) return;
    const res = await api.clearChannel(ch.id);
    const delSet = new Set(res.deletedMemoIds);
    rawServerMemosRef.current = rawServerMemosRef.current.filter((m) => !delSet.has(m.id));
    void refreshLocalState();
    setStats(res.stats);
    showToast(t(lang, 'toastCleared').replace('{room}', () => ch.name));
  });

  const handleCopyChannelMarkdown = guarded(async (ch: Channel) => {
    const res = await api.exportChannel(ch.id);
    await navigator.clipboard.writeText(res.markdown);
    showToast(t(lang, 'toastCopiedMd').replace('{room}', () => ch.name));
  });

  const handleDownloadChannelMarkdown = guarded(async (ch: Channel) => {
    const res = await api.exportChannel(ch.id);
    const blob = new Blob([res.markdown], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = res.filename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    showToast(t(lang, 'toastDownloaded').replace('{name}', () => res.filename));
  });

  const handleConfirmDeleteChannel = guarded(async (purge: boolean) => {
    if (!deleteCh) return;
    const res = await api.deleteChannel(deleteCh.id, purge);
    setChannelsDoc(res.channelsDoc);
    if (res.deletedMemoIds?.length) {
      const delSet = new Set(res.deletedMemoIds);
      rawServerMemosRef.current = rawServerMemosRef.current.filter((m) => !delSet.has(m.id));
      void refreshLocalState();
    }
    setStats(res.stats);
    if (activeChannelId === deleteCh.id) setActiveChannelId('all');
    showToast(t(lang, purge ? 'toastRoomDeleted' : 'toastRoomRemoved').replace('{room}', () => deleteCh.name));
    setDeleteCh(null);
  });

  const createRoom = async (kind: RoomTarget['kind'], fields: RoomFields) => {
    const scope = activeScopeRef.current;
    // A phone names the room itself: when the answer gets lost, sending it again does not make a second one.
    const id = newRoomId(fields.name);
    const sent = scope?.isRemote ? { ...fields, id } : fields;
    let newId = id;
    let doc: ChannelsDoc | null = null;
    // A room in a category that still waits must wait too, or the PC would put it in another one.
    const waits = kind === 'room' && fields.category && await waitingRoom(fields.category);
    if (!scope || (!isOffline && !waits)) {
      try {
        if (kind === 'category') doc = (await api.createCategory(sent)).channelsDoc;
        else {
          const res = await api.createChannel({ ...sent, category: fields.category || '' });
          doc = res.channelsDoc;
          newId = res.channel.id;
        }
      } catch (err) {
        if (!scope || !unreachable(err)) throw err;
        setIsOffline(true);
      }
    }
    if (doc) setChannelsDoc(doc);
    else {
      await putPendingRoom(scope!, { id, kind, payload: fields });
      await refreshLocalState(scope);
      notifySyncTabs('QUEUE_CHANGED');
      showToast(t(lang, scope!.isRemote ? 'savedOnPhone' : 'savedLocally'));
    }
    setRoomTarget(null);
    if (kind === 'room') {
      if (fields.category) setOpenCats((p) => ({ ...p, [fields.category!]: true }));
      setActiveChannelId(newId);
      setView('stream');
    }
  };

  const waitingRoom = async (id: string) => {
    const scope = activeScopeRef.current;
    return scope ? (await listPendingRooms(scope.scopeId)).find((r) => r.id === id && !r.sentAt) : undefined;
  };

  const editPendingRoom = async (id: string, fields: Partial<RoomFields>) => {
    const room = await waitingRoom(id);
    if (!room) return false;
    await setMeta(room.key, { ...room, payload: { ...room.payload, ...fields } });
    await refreshLocalState();
    setRoomTarget(null);
    return true;
  };

  const handleDeleteCategory = React.useCallback(async (cat: Category) => {
    if (channelsDoc.categories.length <= 1) {
      showToast(t(lang, 'keepOneCategory'));
      return;
    }
    const fallback = channelsDoc.categories.find((c) => c.id !== cat.id);
    if (!fallback) return;
    const movedCount = channelsDoc.channels.filter((c) => c.category === cat.id).length;
    const message = movedCount > 0
      ? t(lang, 'deleteCategoryMoveConfirm')
          .replace('{count}', String(movedCount))
          .replace('{target}', () => fallback.name)
      : t(lang, 'deleteCategoryConfirm');
    const ok = await appConfirm({
      context: <><Layers size={16} aria-hidden />{t(lang, 'deleteCategory')}</>,
      title: t(lang, 'deleteNamed').replace('{name}', () => cat.name),
      message,
      confirmText: t(lang, 'deleteCategory'),
      cancelText: t(lang, 'cancel'),
      danger: true,
    });
    if (!ok) return;
    try {
      const waiting = await waitingRoom(cat.id);
      if (waiting) {
        await setMeta(waiting.key, null);
        await refreshLocalState();
      } else setChannelsDoc((await api.deleteCategory(cat.id)).channelsDoc);
      setOpenCats((prev) => {
        if (!(cat.id in prev)) return prev;
        const next = { ...prev };
        delete next[cat.id];
        return next;
      });
      const toastMsg = movedCount > 0
        ? t(lang, 'deletedCategoryMovedToast').replace('{name}', () => cat.name).replace('{target}', () => fallback.name)
        : t(lang, 'deletedCategoryToast').replace('{name}', () => cat.name);
      showToast(toastMsg);
    } catch (err: any) {
      showToast(err?.message || t(lang, 'actionFailed'));
    }
  }, [channelsDoc.categories, channelsDoc.channels, lang, showToast]);

  const renderChannelRow = (ch: Channel, fallbackColor: string, draggable = false) => {
    const count = stats.channelCounts[ch.id] || 0;
    const isActive = view === 'stream' && activeChannelId === ch.id;
    const menuOpen = ctxMenu?.channelId === ch.id;
    const drop = draggable && dropHint?.kind === 'room' && dropHint.id === ch.id ? `drop-${dropHint.where}` : '';
    return (
      <div
        key={ch.id}
        {...(draggable ? roomDragProps(ch) : {})}
        className={`ch-row ${isActive ? 'active' : ''} ${menuOpen ? 'menu-open' : ''} ${drop}`}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setCatCtxMenu(null);
          setRefreshMenu(null);
          setCtxMenu({ channelId: ch.id, x: e.clientX, y: e.clientY });
        }}
      >
        <button
          type="button"
          className={`ch-item ${isActive ? 'active' : ''} ${ch.unread ? 'unread' : ''}`}
          onClick={() => handleOpenChannel(ch.id)}
        >
          <RoomMark icon={ch.icon || "dot"} color={ch.color || fallbackColor} />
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
            setCatCtxMenu(null);
            setRefreshMenu(null);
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

  const loadDocs = React.useCallback(async (): Promise<DocsLibrary | null> => {
    setDocsLoading(true);
    try {
      const lib = await api.listDocs();
      setDocsLib(lib);
      return lib;
    } catch (err: any) {
      if (err instanceof ApiError && err.needsPair) setNeedsPair(true);
      else showToast(err?.message || t(lang, 'docsOffline'));
      return null;
    } finally {
      setDocsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  // Refresh the doc list when Docs opens and when the window regains focus (edits from the phone).
  React.useEffect(() => {
    if (view !== 'docs' || !loaded || needsPair) return;
    void loadDocs();
    const onFocus = () => { if (!document.activeElement?.closest('.doc-editor')) void loadDocs(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [view, loaded, needsPair, loadDocs]);

  // The command palette searches docs too, so fetch the list once when it opens.
  React.useEffect(() => {
    if (!paletteOpen || docsLib || needsPair) return;
    api.listDocs().then(setDocsLib).catch(() => {});
  }, [paletteOpen, docsLib, needsPair]);

  const handleOpenDoc = (id: string) => {
    setActiveDocId(id);
    setView('docs');
    setMobileMenuOpen(false);
  };

  const handleDocSaved = (doc: DocSummary) => {
    setDocsLib((prev) => prev && {
      ...prev,
      docs: [doc, ...prev.docs.filter((d) => d.id !== doc.id)].sort((a, b) => (a.updated < b.updated ? 1 : -1)),
      folders: doc.folder && !prev.folders.includes(doc.folder) ? [...prev.folders, doc.folder].sort() : prev.folders,
    });
  };

  /** Opens an entry's room and scrolls to it. */
  const handleOpenEntry = (channel: string, id: string) => {
    handleOpenChannel(channel);
    setStreamDay(null);
    setSearchTarget({ id });
  };

  const handleWikilink = guarded(async (target: string) => {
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
    const entry = memos.find((m) => m.id.toLowerCase() === low);
    if (entry) {
      handleOpenEntry(entry.channel, entry.id);
      return;
    }
    const nt = notes.find((n) => n.id.toLowerCase() === low || n.title.toLowerCase() === low)
      ?? rawNotes.find(n => n.title.toLowerCase() === low);
    if (nt) {
      setActiveNoteId(nt.id);
      setView('brain');
      return;
    }
    const docs = (docsLib ?? (await loadDocs()))?.docs ?? [];
    const dc = docs.find((d) => d.id.toLowerCase() === low || d.title.toLowerCase() === low);
    if (dc) {
      handleOpenDoc(dc.id);
      return;
    }
    const renamed = byFirstTitle(rawCanvases, target);
    if (renamed) {
      handleOpenCanvas(renamed.id);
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
    showToast(t(lang, 'toastCreatedNote').replace('{name}', () => target));
  });

  const handlePromoteToNote = guarded(async (memo: Memo) => {
    // A voice entry often has only its transcript.
    const text = entryText(memo);
    const firstLine = text.split('\n')[0].replace(/[#*_`\[\]]+/g, '').trim();
    const title = firstLine.slice(0, 48) || `Note ${memo.date}`;
    const res = await api.saveNote(null, {
      title,
      channel: memo.channel,
      body: `# ${title}\n\n${text}\n`,
    });
    await refreshNotes();
    setActiveNoteId(res.note.id);
    setView('brain');
    showToast(t(lang, 'toastPromoted').replace('{name}', () => res.note.title));
  });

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
      if (saved) showToast(t(lang, 'toastPenSaved').replace('{room}', () => channelsDoc.channels.find((c) => c.id === ch)?.name || ch));
    } catch (err: any) {
      showToast(err.message || t(lang, 'actionFailed'));
    }
  };

  const handleShareRoom = async (ch: Channel) => {
    try {
      const res = await api.shareExport({
        title: `room-${ch.name}`,
        channels: [ch.id],
        includeAttachments: true,
      });
      if (!await downloadSharePack(res, lang)) return;
      showToast(t(lang, 'toastDownloaded').replace('{name}', () => res.filename));
    } catch (err: any) {
      showToast(err.message || t(lang, 'exportFailed'));
    }
  };

  const handleCreateCategory = () => setRoomTarget({ kind: 'category' });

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
        rawServerMemosRef.current = rawServerMemosRef.current.filter((m) => !delIds.has(m.id));
        void refreshLocalState();
      }
    }
    setStats(latestStats);
    return { clearedEntries };
  };



  const topbarTitle =
    view === 'home'
      ? t(lang, 'home')
      : view === 'stream'
        ? activeChannel
          ? `#${activeChannel.name}`
          : t(lang, 'allRooms')
        : view === 'docs'
          ? t(lang, 'docs')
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
        : view === 'docs'
          ? t(lang, 'docsDesc')
        : view === 'brain'
          ? t(lang, 'secondBrainDesc')
          : view === 'canvas'
            ? t(lang, 'conceptCanvasDesc')
            : t(lang, 'calendarDesc');

  const quarantinedEntries = React.useMemo(
    () => (activeScope ? localEntries.filter((e) => !isScopeTrusted(e, activeScope)) : []),
    [activeScope, localEntries]
  );
  const quarantinedEdits = React.useMemo(
    () => (activeScope ? pendingEdits.filter((e) => !isScopeTrusted(e, activeScope)) : []),
    [activeScope, pendingEdits]
  );
  const quarantinedRooms = React.useMemo(
    () => (activeScope ? pendingRooms.filter((r) => !r.sentAt && !isScopeTrusted(r, activeScope)) : []),
    [activeScope, pendingRooms]
  );
  const quarantinedCount = quarantinedEntries.length + quarantinedEdits.length + quarantinedRooms.length;
  const quarantinedSameVault = Boolean(
    activeScope &&
    quarantinedCount > 0 &&
    quarantinedEntries.every((e) => e.vaultId === activeScope.vaultId) &&
    quarantinedEdits.every((e) => e.vaultId === activeScope.vaultId) &&
    quarantinedRooms.every((r) => r.vaultId === activeScope.vaultId)
  );

  if (!loaded) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh', background: 'var(--bg-app)', color: 'var(--text-muted)' }}>
        {t(deviceLanguage(), 'opening')}
      </div>
    );
  }

  const urgent = pendingSyncCount < 0 || quarantinedCount > 0 || Boolean(storageAlert);
  const recovery = (urgent || (hasPending && (delayedWarning || needsPair))) && (
    <div role="status" className={urgent || needsPair ? 'queue-warning' : 'queue-warning sync-notice'}>
      <span>
        {storageAlert
          ? storageAlert
          : pendingSyncCount < 0
            ? t(lang, 'queueError')
            : quarantinedCount > 0
              ? `${quarantinedCount} · ${t(lang, quarantinedSameVault ? 'quarantinedNewPairing' : 'quarantinedDifferentVault')}`
              : `${pendingSyncCount} · ${t(lang, 'queueWarning')}`}
      </span>
      {quarantinedSameVault && activeScope && (
        <button className="btn btn-primary" style={{ height: 26, fontSize: 11.5 }} type="button" onClick={async () => {
          await rebindScopeEntries(activeScope.vaultId, activeScope);
          await refreshLocalState(activeScope);
          await handleSync({ force: true });
        }}>
          {t(lang, 'sendToThisVault')}
        </button>
      )}
      <button className="btn" style={{ height: 26, fontSize: 11.5 }} type="button" onClick={() => void handleExportRecovery()}>
        {t(lang, 'queueExport')}
      </button>
      {!urgent && !needsPair && (
        <button type="button" className="icon-btn" aria-label={t(lang, 'habitSkip')}
          onClick={() => setDelayedWarning(false)}><X size={14}/></button>
      )}
    </div>
  );

  const updateStrip = waitingSw && (
    <div className="offline-snapshot-strip" role="status">
      <span>{t(lang, 'updateReadyLabel')}</span>
      <button type="button" className="btn btn-primary" style={{ height: 24, fontSize: 11 }} onClick={handleApplySwUpdate}>
        {t(lang, 'refreshNowBtn')}
      </button>
    </div>
  );

  const allCatsOpen = channelsDoc.categories.every((cat) => openCats[cat.id]);
  const offlineStrip = isOffline && snapshotAt && (
    <div className="offline-snapshot-strip" role="status">
      <span>
        {t(lang, 'offlineSnapshot')} {clockOf(new Date(snapshotAt))}
      </span>
      <button type="button" className="btn" style={{ height: 24, fontSize: 11 }} disabled={syncing} onClick={() => void handleSync({ force: true })}>
        {t(lang, 'retryBtn')}
      </button>
    </div>
  );

  if (needsPair) {
    return (
      <>
      <div style={{ position: 'fixed', inset: '0 0 auto', zIndex: 1100 }}>{recovery}</div>
      <PairScreen
        lang={settings === DEFAULT_SETTINGS ? deviceLanguage() : lang}
        initialPin={pairInitialPin}
        onPaired={() => {
          setNeedsPair(false);
          setLoaded(false);
          void loadApp(true, true);
        }}
      />
      </>
    );
  }

  return (
    <VoiceContext.Provider value={voice}>
    <div
      className={`app-shell ${railCollapsed ? 'rail-collapsed' : ''}`}
      onContextMenu={e => {
        if (e.defaultPrevented || !(e.target instanceof Element)) return;
        // Leave room menus, message content, links and editing controls alone.
        const background = '.hm-wrap, .hm-inner, .hm-hero, .hm-grid, .hm-card, .hm-search-row, .hm-icons, '
          + '.stream-scroll, .stream-inner, .stream-wrap, .composer-dock, .stream-inner > .empty-state, .split-handle';
        if (!e.target.matches(background) && !e.target.closest('.topbar, .mode-nav, .brand-row')) return;
        e.preventDefault();
        setCtxMenu(null);
        setCatCtxMenu(null);
        setRefreshMenu({ x: e.clientX, y: e.clientY });
      }}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const file = e.dataTransfer.files?.[0];
        const handled = e.defaultPrevented; // Docs and the import window take dropped files themselves.
        if (file) e.preventDefault(); // Or the browser leaves the app to show the file.
        if (file && /\.(verriera-notes|atrium)\.json$/i.test(file.name)) {
          file.text().then((txt) => {
            try {
              const parsed = JSON.parse(txt);
              if (['verriera-notes-share', 'atrium-share'].includes(parsed?.format)) {
                setDroppedPack(parsed);
                setShareOpen(true);
              }
            } catch {
              showToast(t(lang, 'importUnreadable'));
            }
          });
        } else if (file && !handled && /\.zip$/i.test(file.name)) {
          setDroppedPack(file); // The import window checks it.
          setShareOpen(true);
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
          <div className="rail-tools">
            <button
              type="button"
              className="icon-btn"
              title={`${t(lang, 'settingsTitle')} (${voiceEngineBadge(resolveVoiceEngine(settings, whisper), whisper, lang)})`}
              aria-label={t(lang, 'settings')}
              onClick={() => setSettingsOpen(true)}
            >
              <SettingsIcon size={15} />
            </button>
            <button
              type="button"
              className={`icon-btn ${penActive ? 'active' : ''}`}
              title={`${t(lang, 'drawOverScreen')} (Alt+P)`}
              aria-label={t(lang, 'screenPen')}
              aria-pressed={penActive}
              onClick={() => { setMobileMenuOpen(false); setPenActive((p) => !p); }}
            >
              <PenTool size={15} />
            </button>
            <button
              type="button"
              className={`icon-btn sync-btn ${pendingSyncCount > 0 ? 'pending' : ''}`}
              title={t(lang, syncing ? 'syncing' : 'sync')}
              aria-label={t(lang, syncing ? 'syncing' : 'sync')}
              disabled={syncing}
              onClick={() => {
                // With no phone or laptop connected yet, show how to connect one.
                const setup = deviceConnected === false;
                if (setup) { setMobileMenuOpen(false); setSettingsOpen('phone'); }
                void handleSync({ force: true, silent: setup });
              }}
            >
              <RefreshCw size={15} className={syncing ? 'spin' : ''} />
              {pendingSyncCount > 0 && <span className="sync-count">{pendingSyncCount}</span>}
            </button>
            <button
              type="button"
              className="icon-btn"
              title={view === 'stream' && activeChannel ? t(lang, 'channelOptions') : t(lang, 'more')}
              aria-haspopup="menu"
              aria-expanded={!!ctxMenu?.railMenu}
              onMouseDown={e => { if (ctxMenu?.railMenu) e.stopPropagation(); }}
              onClick={e => {
                if (ctxMenu?.railMenu) {
                  setCtxMenu(null);
                  return;
                }
                const r = e.currentTarget.getBoundingClientRect();
                setCatCtxMenu(null);
                setRefreshMenu(null);
                setCtxMenu({ railMenu: true, channelId: view === 'stream' && activeChannel ? activeChannel.id : null,
                  x: r.left, y: r.bottom + 6 });
              }}
            >
              <MoreHorizontal size={16} />
            </button>
          </div>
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
            title={t(lang, 'home')}
            onClick={() => { setView('home'); setMobileMenuOpen(false); }}
          >
            <HomeIcon size={14} /> {!railCollapsed && t(lang, 'home')}
          </button>
          <button
            type="button"
            className={`mode-btn ${view === 'docs' ? 'active' : ''}`}
            title={t(lang, 'docs')}
            onClick={() => { setView('docs'); setMobileMenuOpen(false); }}
          >
            <FileText size={14} /> {!railCollapsed && t(lang, 'docs')}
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

        {/* Themed rooms sidebar (doc folders and Trash while Docs is open) */}
        {!railCollapsed && view === 'docs' ? (
          <DocsSidebar
            lang={lang}
            lib={docsLib}
            selection={docsSelection}
            onSelect={(sel) => { setDocsSelection(sel); setActiveDocId(null); setMobileMenuOpen(false); }}
            onLibChange={setDocsLib}
            onToast={showToast}
          />
        ) : !railCollapsed ? (
          <div
            className="channels-scroll"
            onContextMenu={(e) => {
              if (e.defaultPrevented || !(e.target instanceof Element)) return;
              if (e.target.closest('.ch-row, .cat-header')) return;
              e.preventDefault();
              e.stopPropagation();
              setCtxMenu(null);
              setRefreshMenu(null);
              setCatCtxMenu({ categoryId: null, x: e.clientX, y: e.clientY });
            }}
          >
            <button
              type="button"
              className={`ch-item ${view === 'stream' && activeChannelId === 'all' ? 'active' : ''}`}
              aria-expanded={allCatsOpen}
              onClick={() => {
                // Opens every category, and closes them again on the next click.
                setOpenCats(allCatsOpen ? {} : Object.fromEntries(channelsDoc.categories.map((cat) => [cat.id, true])));
                handleOpenChannel('all');
              }}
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
              const collapsed = !openCats[cat.id];
              const catChannels = channelsDoc.channels.filter((c) => c.category === cat.id && !c.archived);
              const catMenuOpen = catCtxMenu?.categoryId === cat.id;
              const drop = dropHint?.id !== cat.id ? ''
                : dropHint.kind === 'into' ? 'drop-into'
                : dropHint.kind === 'cat' ? `drop-${dropHint.where}` : '';
              return (
                <div key={cat.id} className={`cat-block ${drop}`} {...categoryDragProps(cat)}>
                  <div
                    className={`cat-header ${catMenuOpen ? 'menu-open' : ''}`}
                    draggable
                    title={t(lang, 'dragToReorderRooms')}
                    onDragStart={(e) => {
                      dragItem.current = { kind: 'cat', id: cat.id };
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', cat.name);
                      setCatCtxMenu(null);
                    }}
                    onDragEnd={endDrag}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCtxMenu(null);
                      setRefreshMenu(null);
                      setCatCtxMenu({ categoryId: cat.id, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <button
                      type="button"
                      className="cat-toggle"
                      aria-expanded={!collapsed}
                      onClick={() => setOpenCats((p) => ({ ...p, [cat.id]: !p[cat.id] }))}
                    >
                      {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                      <RoomMark icon={cat.icon} color={cat.color} />
                      <span>{cat.name}</span>
                    </button>
                    <div className="cat-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        title={`${t(lang, 'editGroup')} · ${cat.name}`}
                        onClick={() => setRoomTarget({ kind: 'category', item: cat })}
                      >
                        <Pencil size={13} />
                      </button>
                      {channelsDoc.categories.length > 1 && (
                        <button
                          type="button"
                          className="icon-btn cat-del-btn"
                          title={`${t(lang, 'deleteCategory')} · ${cat.name}`}
                          onClick={() => handleDeleteCategory(cat)}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        title={`${t(lang, 'newChannel')} · ${cat.name}`}
                        onClick={() => {
                          setRoomTarget({ kind: 'room', category: cat.id });
                        }}
                      >
                        <Plus size={15} />
                      </button>
                    </div>
                  </div>
                  {!collapsed && catChannels.map((ch) => renderChannelRow(ch, cat.color, true))}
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
        ) : null}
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
        {/[\\/](OneDrive|Dropbox)(?:[\\/]| - | \()/i.test(vaultPath) &&
          <div className="queue-warning" role="note">{t(lang, 'writerWarning')}</div>}
        {otherWriter && (
          <div className="queue-warning" role="alert">
            {t(lang, 'otherWriterWarning')
              .replace('{device}', () => otherWriter.device)
              .replace('{minutes}', String(Math.max(0, Math.round((Date.now() - Date.parse(otherWriter.lastSeen)) / 60000))))}
          </div>
        )}
        {newVault && (
          <div className="queue-warning new-vault-notice" role="note">
            <span>
              <strong>{t(lang, 'newVaultTitle')}</strong>{' '}
              {t(lang, newVault.edition === 'standalone' ? 'newVaultStandalone' : 'newVaultSetup')}
              {newVault.otherVault && <> {t(lang, 'newVaultOther').replace('{path}', () => newVault.otherVault)}</>}
            </span>
            <button type="button" className="btn" onClick={() => api.openVault().catch((e) => showToast(e.message))}>
              {t(lang, 'openVaultFolder')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => { setNewVault(null); void handleUpdateSettings({ newVaultNotice: false }); }}
            >
              {t(lang, 'newVaultDismiss')}
            </button>
          </div>
        )}
        {newVersion && (
          <div className="queue-warning new-vault-notice" role="status">
            <strong>{t(lang, 'updateAvailable').replace('{version}', newVersion)}</strong>
            <a className="btn" href={RELEASE_PAGE} target="_blank" rel="noopener noreferrer">{t(lang, 'updateOpen')}</a>
            <button type="button" className="btn" onClick={() => { closeUpdate(newVersion); setNewVersion(''); }}>
              {t(lang, 'newVaultDismiss')}
            </button>
          </div>
        )}
        {updateStrip}
        {offlineStrip}
        {recovery}
        {/* Mobile Home drawer toggle */}
        {view === 'home' && (
          <div className="mobile-home-bar">
            <button
              type="button"
              className="icon-btn"
              title={t(lang, 'menu')}
              onClick={() => { setRailCollapsed(false); setMobileMenuOpen(true); }}
            >
              <Menu size={17} />
              {pendingSyncCount > 0 && <span className="sync-count">{pendingSyncCount}</span>}
            </button>
          </div>
        )}

        {view !== 'home' && (
          <header className={`topbar ${view === 'canvas' || view === 'docs' ? 'phone-only' : ''}`}>
            <div className="topbar-title">
              <button
                type="button"
                className="icon-btn mobile-only-btn"
                title={t(lang, 'menu')}
                onClick={() => { setRailCollapsed(false); setMobileMenuOpen(true); }}
              >
                <Menu size={17} />
                {pendingSyncCount > 0 && <span className="sync-count">{pendingSyncCount}</span>}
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
              {view === 'stream' && <div ref={setStreamBar} className="stream-filters" />}
              {!isStandalone && installPrompt && (
                <button
                  type="button"
                  className="icon-btn mobile-only-install"
                  title={t(lang, 'installApp')}
                  aria-label={t(lang, 'installApp')}
                  onClick={() => void handleInstallPwa()}
                >
                  <MonitorDown size={16} />
                </button>
              )}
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
            scopeId={activeScope?.scopeId || ''}
            onHabitQueue={() => void refreshLocalState()}
            syncVersion={syncVersion}
            onStatsChange={setStats}
            settings={settings}
            channels={channelsDoc.channels}
            categories={channelsDoc.categories}
            memos={memos}
            notes={notes}
            stats={homeStats}
            onUpdateSettings={handleUpdateSettings}
            onOpenPalette={() => setPaletteOpen(true)}
            onOpenDocs={() => setView('docs')}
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
            onAddTodoList={handleAddTodoList}
            onCreateMemo={handleCreateMemo}
            onUpdateMemo={guarded(handleUpdateMemo)}
            onToast={showToast}
          />
        )}

        {view === 'stream' && (
          <StreamView
            filterBar={streamBar}
            key={JSON.stringify([activeChannel?.id, filterByDate && streamDay?.date])}
            channel={activeChannel}
            channels={channelsDoc.channels}
            categories={channelsDoc.categories}
            memos={memos}
            notes={notes}
            canvases={canvases}
            selectedDate={filterByDate ? streamDay?.date ?? null : null}
            searchTarget={searchTarget}
            onSearchDone={() => setSearchTarget(null)}
            jumpTarget={filterByDate ? null : streamDay}
            onClearDate={() => setStreamDay(null)}
            onClearTag={() => setSelectedTag(null)}
            selectedTag={selectedTag}
            settings={settings}
            whisper={whisper}
            activeScope={activeScope}
            storageAlert={storageAlert}
            onExportRecovery={() => void handleExportRecovery()}
            onClearFilters={() => {
              setStreamDay(null);
              setSelectedTag(null);
            }}
            onCreateMemo={handleCreateMemo}
            onCreateVoiceMemo={handleCreateVoiceMemo}
            onRetryEntry={handleRetryEntry}
            onRetryTranscript={handleRetryTranscript}
            onResolveConflict={handleResolveConflict}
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
            onShowTasksHome={(category, show) => void handleShowTasksHome(category, show)}
            onUpdateSettings={handleUpdateSettings}
            onToast={showToast}
          />
        )}

        {view === 'brain' && (
          <BrainView
            notes={notes}
            rawNotes={rawNotes}
            memos={memos}
            rawMemos={rawMemos}
            canvases={canvases}
            categories={channelsDoc.categories}
            scopeId={activeScope?.scopeId || 'local'}
            onUpdateMemo={handleUpdateMemo}
            onOpenMemo={handleOpenEntry}
            onForAi={() => setAiOpen(true)}
            channels={channelsDoc.channels}
            activeNoteId={activeNoteId}
            settings={settings}
            onSelectNote={setActiveNoteId}
            onNotesChanged={refreshNotes}
            onOpenChannel={handleOpenChannel}
            onOpenCanvas={handleOpenCanvas}
            onOpenDoc={handleOpenDoc}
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

        {view === 'docs' && (
          <DocsView
            lang={lang}
            lib={docsLib}
            loading={docsLoading}
            selection={docsSelection}
            activeDocId={activeDocId}
            onSelectDoc={setActiveDocId}
            onLibChange={setDocsLib}
            onDocSaved={handleDocSaved}
            onWikilink={(target) => void handleWikilink(target)}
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
            heatmap={homeStats.heatmap}
            memos={memos}
            channels={channelsDoc.channels}
            selectedDate={calendarDate}
            onSelectDate={setCalendarDate}
            onOpenChannel={handleOpenChannel}
            onUpdateMemo={guarded(handleUpdateMemo)}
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

          {vaultPath && <div className="drawer-section" style={{ marginTop: 'auto' }}>
            <h3>{t(lang, 'llmVault')}</h3>
            <button
              type="button"
              className="rail-pill-btn"
              onClick={() => api.openVault().catch((e) => showToast(e.message))}
            >
              <FolderOpen size={13} /> {t(lang, 'openVaultFolder')}
            </button>
          </div>}
        </aside>
      )}

      {roomTarget && <RoomEditor
        lang={lang}
        target={roomTarget}
        defaultColor={(roomTarget.kind === 'room' && channelsDoc.categories.find(c => c.id === roomTarget.category)?.color) || '#e5a94c'}
        onClose={() => setRoomTarget(null)}
        onCreate={createRoom}
        onEditPending={editPendingRoom}
        onSaved={(doc) => {
          setChannelsDoc(doc);
          setRoomTarget(null);
        }}
      />}

      {/* Channel Context Menu */}
      {refreshMenu && (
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

      {catCtxMenu && (() => {
        const cat = catCtxMenu.categoryId
          ? channelsDoc.categories.find((c) => c.id === catCtxMenu.categoryId) || null
          : null;
        if (catCtxMenu.categoryId && !cat) return null;
        return (
          <CategoryContextMenu
            lang={lang}
            category={cat}
            canDelete={channelsDoc.categories.length > 1}
            x={catCtxMenu.x}
            y={catCtxMenu.y}
            onClose={() => setCatCtxMenu(null)}
            onNewChannel={category => setRoomTarget({ kind: 'room', category })}
            onRename={item => setRoomTarget({ kind: 'category', item })}
            hasTodoList={Boolean(cat && todoRoomOf(channelsDoc.channels, cat.id))}
            onTodoList={(c) => {
              const room = todoRoomOf(channelsDoc.channels, c.id);
              if (room) handleOpenChannel(room.id);
              else handleAddTodoList(c.id).then(handleOpenChannel).catch((e) => showToast(e.message));
            }}
            onCreateCategory={() => void handleCreateCategory()}
            onDelete={(c) => void handleDeleteCategory(c)}
            onRefresh={handleSync}
            steps={cat ? canStep(rawChannelsDoc.categories, cat.id) : undefined}
            onStep={(c, step) => void saveRoomOrder(stepCategory(rawChannelsDoc, c.id, step))}
          />
        );
      })()}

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
            onOpenInExplorer={vaultPath ? (c) => api.openVault(c.id).catch((e) => showToast(e.message)) : undefined}
            onCopyMarkdown={handleCopyChannelMarkdown}
            onDownloadMarkdown={handleDownloadChannelMarkdown}
            onShare={() => {
              setDroppedPack(null);
              setShareOpen(true);
            }}
            onCopyLlm={() => setAiOpen(true)}
            onShareRoom={handleShareRoom}
            onTogglePin={handleTogglePinChannel}
            onToggleUnread={handleToggleUnreadChannel}
            onRename={item => setRoomTarget({ kind: 'room', item, category: item.category })}
            onMove={handleMoveChannel}
            onFork={handleForkChannel}
            onClearMemos={handleClearChannelMemos}
            onToggleArchive={handleToggleArchiveChannel}
            onDelete={(c) => setDeleteCh(c)}
            steps={ch ? roomSteps(rawChannelsDoc, ch.id) : undefined}
            onStep={(c, step) => void saveRoomOrder(stepRoom(rawChannelsDoc, c.id, step))}
          />
        );
      })()}

      {/* Delete Channel Confirm Modal */}
      {deleteCh && (
        <div className="modal-backdrop" onClick={() => setDeleteCh(null)}>
          <div className="modal-card context-confirm bulk-confirm" role="alertdialog" aria-modal="true" aria-label={deleteCh.name} onClick={e => e.stopPropagation()} style={{ width: 'min(440px, 100%)' }}
            onKeyDown={e => { if (e.key === 'Escape') setDeleteCh(null); }}>
            <DialogHeading context={<><MessageSquareText size={16} aria-hidden />{t(lang, 'stream')}</>}
              title={t(lang, 'deleteNamed').replace('{name}', () => '#' + deleteCh.name)}
              cancelText={t(lang, 'cancel')} onCancel={() => setDeleteCh(null)} />
            <div className="modal-body">
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                {t(lang, 'roomDeleteImpact').replace('{count}', String(stats.channelCounts[deleteCh.id] || 0))}
              </div>
              <div className="bulk-confirm-actions">
                <button type="button" className="btn btn-ghost" autoFocus onClick={() => setDeleteCh(null)}>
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
          api.launchScreenPen().then(() => showToast(t(lang, 'toastPenLaunched'))).catch((e) => showToast(e.message))
        }
      />

      {/* Command Palette */}
      <CommandPalette
        lang={lang}
        open={paletteOpen}
        channels={channelsDoc.channels}
        memos={memos}
        notes={notes}
        canvases={canvases}
        docs={docsLib?.docs ?? []}
        onClose={() => setPaletteOpen(false)}
        onOpenChannel={(id, memoId) => {
          handleOpenChannel(id);
          setStreamDay(null);
          setSearchTarget(memoId ? { id: memoId } : null);
        }}
        onOpenNote={(id) => {
          setActiveNoteId(id);
          setView('brain');
        }}
        onOpenCanvas={handleOpenCanvas}
        onOpenDoc={handleOpenDoc}
        onTogglePen={() => setPenActive((p) => !p)}
        onOpenCalendar={() => setView('calendar')}
        onCopyLlmBundle={() => setAiOpen(true)}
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
          rawServerMemosRef.current = data.memos;
          void refreshLocalState();
          setNotes(data.notes);
          setCanvases(data.canvases);
          setStats(data.stats);
        }}
        onToast={showToast}
      />

      {/* Settings Modal */}
      <SettingsModal
        appearance={appearance}
        open={!!settingsOpen}
        showPhone={settingsOpen === 'phone'}
        confirmStreamDelete={confirmStreamDelete}
        onConfirmStreamDeleteChange={confirm => {
          try {
            localStorage.setItem('verriera.confirmStreamDelete', String(confirm));
            setConfirmStreamDelete(confirm);
          } catch { showToast(t(lang, 'storageUnavailable')); }
        }}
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
        canInstallPwa={Boolean(installPrompt)}
        isStandalone={isStandalone}
        updates={updates}
        onCheckUpdates={handleCheckUpdates}
        onInstallPwa={() => void handleInstallPwa()}
        onClose={() => setSettingsOpen(false)}
        onSave={handleUpdateSettings}
        onWhisperStatusChange={setWhisper}
        onCopyLlmBundle={() => { setSettingsOpen(false); setAiOpen(true); }}
        onToast={showToast}
      />
      {aiOpen && (
        <AiContextModal lang={lang} categories={channelsDoc.categories} scopeId={activeScope?.scopeId || 'local'} vaultPath={vaultPath}
          onClose={() => setAiOpen(false)} onToast={showToast} />
      )}

      {undoBatch && (
        <div className="pen-toast stream-undo" role="status">
          <span>{undoBatch.ids.length === 1 ? t(lang, 'streamDeleted') :
            t(lang, 'streamDeletedMany') + ' · ' + undoBatch.ids.length}</span>
          <button type="button" className="btn" onClick={() => setUndoBatch(null)}>
            {t(lang, undoBatch.ids.length === 1 ? 'cv_undo' : 'streamUndoAll')}
          </button>
        </div>
      )}
      {toast && <div className="pen-toast">{toast}</div>}
      <AppDialogHost lang={lang} />
    </div>
    </VoiceContext.Provider>
  );
}

export default App;
