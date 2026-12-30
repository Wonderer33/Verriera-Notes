import { RoomMark } from './RoomEditor';
import { starterTarget } from '../lib/starter';
import { clipDraft } from '../lib/clipDraft';
import { CLIP_GAP_SECONDS, joinClips, rememberClipSeconds, stagedSeconds } from '../lib/voiceClips';
import {
  MAX_AUDIO_BYTES,
  discardRecordingSession,
  localIsoNow,
  localTimeZone,
  newLocalId,
  saveRecordingChunk,
  startRecordingSession,
  type ScopeIdentity,
} from '../lib/offlineStore';
import React from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowUp,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckSquare,
  Copy,
  CopyPlus,
  Download,
  Edit3,
  ExternalLink,
  FileAudio,
  FilePlus2,
  FileText,
  FolderInput,
  Highlighter,
  ImagePlus,
  Languages,
  Link2,
  ListTodo,
  Loader2,
  MessagesSquare,
  Mic,
  Network,
  Paperclip,
  Pin,
  RefreshCw,
  Send,
  Share2,
  Sparkles,
  Square,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { Attachment, CanvasSummary, Category, Channel, Memo, Note, Settings, WhisperStatus } from '../types';
import { api } from '../api';
import { MarkdownView } from './MarkdownView';
import { FormatToolbar } from './FormatToolbar';
import { applyFormat, formatForKey } from '../lib/textFormat';
import { dateText } from '../lib/clock';
import { formatDateHeading, formatTimeShort, useTTS } from '../lib/tts';
import { isTodoRoom, taskRows, taskSections, todoRoomOf, todoTarget, toggleTaskLine } from '../lib/tasks';
import { TodoList } from './TodoList';
import { LOCAL_RECORDING_SECONDS, getBrowserCapabilities, limitLocalRecording, liveSpeechOn, resolveVoiceEngine, startBrowserDictation, voiceEngineBadge, type BrowserDictationController } from '../lib/voice';
import { liveSpot, placeLive, startLiveSpeech, type LiveSpeech, type LiveSpot } from '../lib/liveSpeech';
import { t } from '../lib/i18n';
import {
  englishOnlyConflict,
  englishOnlyConflictMessage,
  languageName,
  liveDictationLanguage,
  quickLanguages,
  sortedLanguages,
  type DictationLanguage,
} from '../lib/languages';
import { DisabledLinkCard, HighlightList, RichLinkCard, detectLinkMeta } from './RichLinkCard';
import { downloadSharePack } from './SharePackModal';
import { EntryContextMenu, copyToClipboard, type MenuEntry } from './EntryContextMenu';
import { SendToCalendarDialog, SendToDocDialog, entryText } from './SendToDialogs';
import { useBoxHeight } from '../lib/useBoxHeight';
import { useColumnResize } from '../lib/useColumnResize';
import { MicButton } from './MicButton';
import { openExternalLink } from '../lib/openLink';

export interface VoiceMemoDraftMeta {
  channel: string;
  body: string;
  created?: string;
  attachments: Attachment[];
  filename: string;
  mime: string;
  language: string;
  model?: string;
  mixed: boolean;
  sessionId?: string;
}

interface StreamViewProps {
  /** The place in the app's top bar for the filter buttons. */
  filterBar: HTMLElement | null;
  channel: Channel | null; // null = All channels
  channels: Channel[];
  categories: Category[];
  memos: Memo[];
  notes: Note[];
  canvases: CanvasSummary[];
  selectedDate: string | null;
  searchTarget: { id: string } | null;
  onSearchDone: () => void;
  jumpTarget: { date: string } | null;
  onClearDate: () => void;
  onClearTag: () => void;
  selectedTag: string | null;
  settings: Settings;
  whisper: WhisperStatus;
  activeScope?: ScopeIdentity | null;
  storageAlert?: string | null;
  onExportRecovery?: () => void;
  onClearFilters: () => void;
  onCreateMemo: (payload: Partial<Memo> & { body: string }, draftKey?: string) => Promise<boolean>;
  onCreateVoiceMemo: (audio: Blob, meta: VoiceMemoDraftMeta, draftKey?: string) => Promise<boolean>;
  onRetryEntry?: (localId: string) => Promise<void>;
  onRetryTranscript?: (memoId: string, language: DictationLanguage) => Promise<void>;
  onResolveConflict?: (memo: Memo, action: 'keep_mine' | 'keep_pc' | 'save_both') => Promise<void>;
  onUpdateMemo: (id: string, patch: Partial<Memo>) => Promise<void>;
  onDeleteMemo: (id: string) => Promise<void>;
  onWikilink: (target: string) => void;
  onTag: (tag: string) => void;
  onOpenChannel: (slug: string) => void;
  onOpenCanvas: (canvasId: string) => void;
  onPromoteToNote: (memo: Memo) => void;
  onSendToCanvas: (memo: Memo) => void;
  onShowTasksHome: (category: string, show: boolean) => void;
  onUpdateSettings: (patch: Partial<Settings>) => void;
  onToast: (msg: string) => void;
}

/** 75 → "1:15" */
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** How tall an entry's edit box can be with its buttons still on screen. */
function editSpace(el: HTMLElement): number {
  const list = el.closest<HTMLElement>('.stream-scroll');
  const card = el.closest<HTMLElement>('.memo-card');
  return list && card ? list.clientHeight - (card.offsetHeight - el.offsetHeight) - 12 : 400;
}

export const StreamView: React.FC<StreamViewProps> = ({
  filterBar,
  channel,
  channels,
  categories,
  memos,
  notes,
  canvases,
  selectedDate,
  searchTarget,
  onSearchDone,
  jumpTarget,
  onClearDate,
  onClearTag,
  selectedTag,
  settings,
  whisper,
  activeScope,
  storageAlert,
  onExportRecovery,
  onClearFilters,
  onCreateMemo,
  onCreateVoiceMemo,
  onRetryEntry,
  onRetryTranscript,
  onResolveConflict,
  onUpdateMemo,
  onDeleteMemo,
  onWikilink,
  onTag,
  onOpenChannel,
  onOpenCanvas,
  onPromoteToNote,
  onSendToCanvas,
  onShowTasksHome,
  onUpdateSettings,
  onToast,
}) => {
  const [filterKind, setFilterKind] = React.useState<'list' | 'all' | 'pinned' | 'tasks' | 'highlights' | 'voice' | 'sketch'>(isTodoRoom(channel) ? 'list' : 'all');
  const [hlTargetId, setHlTargetId] = React.useState<string | null>(null);
  const [hlQuote, setHlQuote] = React.useState('');
  const [hlNote, setHlNote] = React.useState('');
  const [hlTimestamp, setHlTimestamp] = React.useState('');
  const [hlUrl, setHlUrl] = React.useState<string | undefined>(undefined);
  const [hlIsYoutube, setHlIsYoutube] = React.useState(false);
  const draftKey = 'verriera.draft.' + JSON.stringify([channel?.id, selectedDate]);
  const [restored] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem(draftKey) || 'null'); }
    catch { return null; }
  });
  const [draft, setDraft] = React.useState<string>(restored?.draft ?? '');
  const [attachments, setAttachments] = React.useState<Attachment[]>(restored?.attachments ?? []);
  const [pendingAudioUrl, setPendingAudioUrl] = React.useState<string | null>(restored?.pendingAudioUrl ?? null);
  const pendingAudioRef = React.useRef(pendingAudioUrl);
  pendingAudioRef.current = pendingAudioUrl;
  const [pendingLang, setPendingLang] = React.useState<string | null>(restored?.pendingLang ?? null);
  const [targetChannel, setTargetChannel] = React.useState<string>(restored?.targetChannel || channel?.id || (channels.find((c) => !c.archived) || channels[0])?.id || 'inbox');
  // Unsent recordings, in the order they were made. Each new recording is added to the list;
  // only the user's X removes one. Sending joins them into one voice memo.
  const [clips, setClips] = React.useState<File[]>([]);
  const clipsRef = React.useRef(clips);
  clipsRef.current = clips;
  const clipsRestored = React.useRef(false);
  const [clipUrls, setClipUrls] = React.useState<string[]>([]);
  const sendOnStopRef = React.useRef(false);
  const [volatile, setVolatile] = React.useState(false);
  React.useEffect(() => {
    const urls = clips.map((clip) => URL.createObjectURL(clip));
    setClipUrls(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [clips]);
  React.useEffect(() => {
    let active = true;
    clipsRestored.current = false;
    clipDraft(draftKey).then(saved => {
      if (!active || !saved.length) return;
      // Keep anything recorded while the saved draft was loading, after the saved clips.
      setClips(prev => [...saved, ...prev.filter(clip => !saved.includes(clip))]);
    }).catch(() => {}).finally(() => {
      if (!active) return;
      clipsRestored.current = true;
      if (clipsRef.current.length) void clipDraft(draftKey, clipsRef.current).catch(() => setVolatile(true));
    });
    return () => { active = false; };
  }, [draftKey]);
  React.useEffect(() => {
    try {
      if (draft || attachments.length || pendingAudioUrl) {
        localStorage.setItem(draftKey, JSON.stringify({ draft, attachments, pendingAudioUrl, pendingLang, targetChannel }));
      } else localStorage.removeItem(draftKey);
    } catch { setVolatile(true); }
  }, [draftKey, draft, attachments, pendingAudioUrl, pendingLang, targetChannel]);
  // Declared after the text draft effect so a transcript is stored before its clip is dropped.
  React.useEffect(() => {
    if (!clipsRestored.current) return;
    void clipDraft(draftKey, clips).catch(() => setVolatile(true));
  }, [draftKey, clips]);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editBody, setEditBody] = React.useState('');
  const [editingTrId, setEditingTrId] = React.useState<string | null>(null);
  const [editTrText, setEditTrText] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  // Refs keeping latest composer state accessible to MediaRecorder onstop without stale closures.
  const draftRef = React.useRef(draft);
  const attachmentsRef = React.useRef(attachments);
  const targetChannelRef = React.useRef(targetChannel);
  const selectedDateRef = React.useRef(selectedDate);
  const settingsRef = React.useRef(settings);
  const activeScopeRef = React.useRef(activeScope);
  draftRef.current = draft;
  attachmentsRef.current = attachments;
  targetChannelRef.current = targetChannel;
  selectedDateRef.current = selectedDate;
  settingsRef.current = settings;
  activeScopeRef.current = activeScope;

  // Voice recording (single-action durable save on Stop; auto local Whisper on PC)
  const [recording, setRecording] = React.useState(false);
  const [transcribing, setTranscribing] = React.useState(false);
  const [recSeconds, setRecSeconds] = React.useState(0);
  // How much of the running recording is stored on this device, and what was kept when it stopped by itself.
  const [savedSeconds, setSavedSeconds] = React.useState<number | null>(null);
  const [stoppedAt, setStoppedAt] = React.useState<number | null>(null);
  const leftAppRef = React.useRef(false);
  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  // Live text: the words go into the composer while the user speaks. The recording above still runs, as the safe copy.
  const liveRef = React.useRef<{ speech: LiveSpeech; before: string; spot: LiveSpot; language: string } | null>(null);
  const [sendLive, setSendLive] = React.useState(false);
  const browserRecRef = React.useRef<BrowserDictationController | null>(null);
  const timerRef = React.useRef<number | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const micSession = React.useRef(0);
  const activeRecSessionRef = React.useRef<string | null>(null);
  const isRemoteDevice = Boolean(activeScope?.isRemote);
  React.useEffect(() => () => {
    micSession.current++;
    if (timerRef.current) window.clearInterval(timerRef.current);
    browserRecRef.current?.stop();
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      if (recorder.state !== 'inactive') recorder.stop();
    }
    liveRef.current?.speech.cancel();
    liveRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  const activeVoiceEngine = resolveVoiceEngine(settings, whisper);
  const browserCaps = React.useMemo(() => getBrowserCapabilities(), []);

  const resultRef = React.useRef<HTMLElement>(null);

  // Autocomplete
  const [acQuery, setAcQuery] = React.useState<{ type: 'link' | 'tag'; start: number; q: string } | null>(null);
  const [acIdx, setAcIdx] = React.useState(0);

  // Lightbox
  const [lightboxUrl, setLightboxUrl] = React.useState<string | null>(null);

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const audioInputRef = React.useRef<HTMLInputElement | null>(null);
  const nativeAudioInputRef = React.useRef<HTMLInputElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const editTextareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  // The composer's formatting bar: shown by default on wide screens, kept as the user left it.
  const [showFormatBar, setShowFormatBar] = React.useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('verriera.formatBar');
      if (saved !== null) return saved === '1';
    } catch { /* storage unavailable */ }
    return typeof window !== 'undefined' && window.matchMedia?.('(min-width: 700px)').matches;
  });
  const toggleFormatBar = () =>
    setShowFormatBar((v) => {
      try { localStorage.setItem('verriera.formatBar', v ? '0' : '1'); } catch { /* storage unavailable */ }
      return !v;
    });
  const endRef = React.useRef<HTMLDivElement | null>(null);

  // The Stream's column and its two text boxes can be dragged larger, like the panels.
  const streamWidth = useColumnResize({
    storageKey: 'verriera.streamWidth',
    defaultSize: 820,
    min: 420,
    max: () => Math.max(420, (scrollContainerRef.current?.clientWidth || window.innerWidth) - 48),
    direction: 'left',
    centered: true,
  });
  const editBox = useBoxHeight({
    field: editTextareaRef,
    storageKey: 'verriera.editHeight',
    value: editingId === null ? null : editBody,
    min: 74,
    auto: (el) => editSpace(el),
    max: (el) => editSpace(el),
    edge: 'bottom',
  });
  React.useEffect(() => {
    if (editingId) editTextareaRef.current?.closest('.memo-card')?.scrollIntoView({ block: 'nearest' });
  }, [editingId]);
  const composerBox = useBoxHeight({
    field: textareaRef,
    storageKey: 'verriera.composerHeight',
    value: draft,
    min: 44,
    auto: () => (window.innerWidth <= 780 ? 110 : 220),
    // All the way up the Stream, except its padding.
    max: (el) => el.offsetHeight + (scrollContainerRef.current?.clientHeight || 0) - 36,
    edge: 'top',
    fixed: true,
  });
  const { speakingId, speak } = useTTS();
  const lang = settings.uiLanguage || 'en';

  const roomEntries = React.useMemo(
    () => channel ? memos.filter(m => m.channel === channel.id) : memos, [memos, channel]
  );
  const scoped = React.useMemo(() => {
    let list = roomEntries;
    if (selectedDate) list = list.filter(m => m.date === selectedDate);
    if (selectedTag) {
      const low = selectedTag.toLowerCase();
      list = list.filter(m => m.tags.some(tag => tag.toLowerCase() === low || tag.toLowerCase().startsWith(low + '/')));
    }
    return list;
  }, [roomEntries, selectedDate, selectedTag]);

  // A to-do room opens on its list, with the entries that hold no tasks below it. A chosen tag or
  // date shows the entries as usual.
  const todoRoom = isTodoRoom(channel) ? channel! : null;
  const listMode = Boolean(todoRoom && filterKind === 'list' && !selectedTag && !selectedDate && !jumpTarget && !searchTarget);
  const todoRows = React.useMemo(() => {
    if (!todoRoom) return [];
    // The section's first list has every task of the section; a second list only its own.
    return todoRoomOf(channels, todoRoom.category)?.id === todoRoom.id
      ? taskSections(memos, channels, categories).find((s) => s.id === todoRoom.category)?.rows || []
      : taskRows(roomEntries);
  }, [todoRoom, memos, channels, categories, roomEntries]);

  const filtered = React.useMemo(() => {
    let list = scoped;
    if (listMode) list = list.filter((m) => !m.tasks.length);
    if (filterKind === 'pinned') list = list.filter((m) => m.pinned);
    if (filterKind === 'tasks') list = list.filter((m) => m.tasks.length > 0);
    if (filterKind === 'highlights') list = list.filter((m) => (m.highlights?.length || 0) > 0);
    if (filterKind === 'voice') list = list.filter((m) => m.kind === 'voice' || m.audio);
    if (filterKind === 'sketch') list = list.filter((m) => m.kind === 'sketch' || m.canvasRef);

    const sorted = [...list].sort((a, b) =>
      settings.streamOrder === 'chat'
        ? a.created.localeCompare(b.created)
        : b.created.localeCompare(a.created)
    );
    return sorted;
  }, [scoped, filterKind, listMode, settings.streamOrder]);

  // Group by date
  const grouped = React.useMemo(() => {
    const out: { date: string; items: Memo[] }[] = [];
    for (const m of filtered) {
      const last = out[out.length - 1];
      if (!last || last.date !== m.date) out.push({ date: m.date, items: [m] });
      else last.items.push(m);
    }
    return out;
  }, [filtered]);

  const jumpRef = React.useRef<HTMLDivElement>(null);
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);
  const prevFilteredCountRef = React.useRef(filtered.length);
  const forceScrollBottomRef = React.useRef(false);
  const targetDate = selectedDate || jumpTarget?.date;
  const dayCount = targetDate ? roomEntries.filter(m => m.date === targetDate).length : 0;
  const visibleCount = targetDate ? grouped.find(g => g.date === targetDate)?.items.length ?? 0 : 0;
  const hasTarget = visibleCount > 0;
  const showEmptyState = grouped.length === 0 && !targetDate && !listMode;
  const hasOtherFilters = Boolean(selectedTag || (filterKind !== 'all' && filterKind !== 'list'));
  const dateLabel = targetDate && dateText(targetDate, { month: 'long' });

  React.useLayoutEffect(() => {
    if (jumpTarget && hasTarget) {
      jumpRef.current?.scrollIntoView({ block: 'start' });
    } else if (!jumpTarget && settings.streamOrder === 'chat' && !listMode) {
      endRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [channel?.id, settings.streamOrder, jumpTarget, hasTarget, selectedDate, listMode]);

  React.useEffect(() => {
    const prevCount = prevFilteredCountRef.current;
    prevFilteredCountRef.current = filtered.length;
    if (jumpTarget || settings.streamOrder !== 'chat' || filtered.length <= prevCount) {
      forceScrollBottomRef.current = false;
      return;
    }
    const scroller = scrollContainerRef.current;
    const nearBottom = scroller
      ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 180
      : true;
    if (forceScrollBottomRef.current || nearBottom) {
      forceScrollBottomRef.current = false;
      requestAnimationFrame(() => {
        endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
      });
    }
  }, [filtered.length, settings.streamOrder, jumpTarget]);

  React.useLayoutEffect(() => {
    if (!searchTarget) return;
    if (filterKind !== 'all') { setFilterKind('all'); return; }
    const card = resultRef.current;
    card?.scrollIntoView({ block: 'center' });
    card?.animate?.([{ outline: '2px solid var(--accent)' }, { outline: '2px solid transparent' }], 2200);
    onSearchDone();
  }, [searchTarget, filterKind, onSearchDone]);

  const showAllEntries = () => {
    setFilterKind('all');
    onClearFilters();
  };

  // Autocomplete candidates
  const acItems = React.useMemo(() => {
    if (!acQuery) return [];
    const q = acQuery.q.toLowerCase();
    if (acQuery.type === 'link') {
      const all = [
        ...notes.map((n) => ({ label: n.title, value: starterTarget(lang, n.id, n.title), kind: 'note' })),
        ...canvases.map((c) => ({ label: c.title, value: starterTarget(lang, c.id, c.title), kind: 'canvas' })),
        ...channels.map((c) => ({ label: `#${c.name}`, value: c.id, kind: 'channel' })),
      ];
      return all.filter((x) => x.label.toLowerCase().includes(q)).slice(0, 8);
    }
    const tags = Array.from(new Set(memos.flatMap((m) => m.tags))).sort();
    return tags
      .filter((t) => t.toLowerCase().includes(q))
      .slice(0, 8)
      .map((t) => ({ label: `#${t}`, value: t, kind: 'tag' }));
  }, [acQuery, lang, notes, canvases, channels, memos]);

  const checkAutocomplete = (value: string, cursor: number) => {
    const before = value.slice(0, cursor);
    const linkMatch = before.match(/\[\[([^\[\]\n]*)$/);
    if (linkMatch) {
      setAcQuery({ type: 'link', start: before.length - linkMatch[1].length, q: linkMatch[1] });
      setAcIdx(0);
      return;
    }
    const tagMatch = before.match(/(?:^|\s)#([\p{L}\p{N}_/-]*)$/u);
    if (tagMatch) {
      setAcQuery({ type: 'tag', start: before.length - tagMatch[1].length, q: tagMatch[1] });
      setAcIdx(0);
      return;
    }
    setAcQuery(null);
  };

  const applyAutocomplete = (val: string) => {
    if (!acQuery || !textareaRef.current) return;
    const cursor = textareaRef.current.selectionStart;
    const head = draft.slice(0, acQuery.start);
    const tail = draft.slice(cursor);
    const insert = acQuery.type === 'link' ? `${val}]] ` : `${val} `;
    const next = head + insert + tail;
    setDraft(next);
    setAcQuery(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      const pos = head.length + insert.length;
      textareaRef.current?.setSelectionRange(pos, pos);
    });
  };

  const handleSubmit = async () => {
    if (recording && liveRef.current) {
      sendOnStopRef.current = true;
      stopRecording();
      return;
    }
    if (recording || transcribing || (!draft.trim() && attachments.length === 0 && !pendingAudioUrl && !clips.length) || submitting) return;
    setSubmitting(true);
    try {
      if (settings.streamOrder === 'chat') forceScrollBottomRef.current = true;
      // With cloud speech these are recordings it could not transcribe. They are sent as recordings.
      if (clips.length) {
        const sentClips = clips;
        let voiceClip: File;
        try {
          voiceClip = await joinClips(sentClips);
        } catch {
          forceScrollBottomRef.current = false;
          onToast(t(lang, 'joinClipsFailed'));
          return;
        }
        const savedOk = await onCreateVoiceMemo(
          voiceClip,
          {
            channel: targetChannel,
            body: draft.trim(),
            created: selectedDate || undefined,
            attachments: [...attachments],
            filename: voiceClip.name || `voice_${Date.now()}.webm`,
            mime: voiceClip.type || 'audio/webm',
            language: settings.whisperLanguage || 'auto',
            model: settings.whisperModel || undefined,
            mixed: settings.whisperMixed !== false,
          },
          draftKey
        );
        if (savedOk) {
          // Clips recorded while this one was saving stay in the composer.
          setClips(prev => prev.filter(clip => !sentClips.includes(clip)));
          setDraft('');
          setAttachments([]);
          setPendingAudioUrl(null);
          setPendingLang(null);
          setAcQuery(null);
          onToast(isRemoteDevice ? t(lang, 'savedOnPhone') : t(lang, 'savedLocally'));
        }
        return;
      }
      await onCreateMemo({
        channel: targetChannel,
        body: draft.trim(),
        date: selectedDate || undefined,
        created: selectedDate || undefined,
        attachments,
        audio: pendingAudioUrl,
        language: pendingLang,
        kind: pendingAudioUrl ? 'voice' : undefined,
      }, draftKey);
      setDraft('');
      setAttachments([]);
      setPendingAudioUrl(null);
      setPendingLang(null);
      setAcQuery(null);
    } catch (err: any) {
      forceScrollBottomRef.current = false;
      onToast(err.message || t(lang, 'actionFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  // Send was pressed while speaking: the last words are in the composer now.
  React.useEffect(() => {
    if (!sendLive || recording || transcribing) return;
    setSendLive(false);
    void handleSubmit();
  }, [sendLive, recording, transcribing]);

  const showLive = (final: string, partial: string, language: string) => {
    const live = liveRef.current;
    if (!live) return;
    const next = placeLive(draftRef.current, live.spot, final, partial);
    const el = textareaRef.current;
    const [from, to] = [el?.selectionStart ?? 0, el?.selectionEnd ?? 0];
    const follows = to >= live.spot.at + live.spot.text.length;
    const moved = to > next.at ? next.value.length - draftRef.current.length : 0;
    live.spot = next;
    live.language = language;
    if (next.value === draftRef.current) return;
    draftRef.current = next.value;
    setDraft(next.value);
    if (el && document.activeElement === el) requestAnimationFrame(() => {
      if (follows) el.setSelectionRange(next.cursor, next.cursor);
      else el.setSelectionRange(from + moved, to + moved);
    });
  };

  /** Ends live text. True when all speech is in the composer, so the recording is only a voice clip to keep. */
  const finishLive = async (file: File): Promise<boolean> => {
    const live = liveRef.current;
    if (!live) return false;
    setTranscribing(true);
    try {
      const missing = await live.speech.finish();
      liveRef.current = null;
      if (missing || !live.language || live.spot.value === live.before) {
        // The whole recording is transcribed after sending instead, so its first words must not be there twice.
        if (draftRef.current === live.spot.value) setDraft(live.before);
        return false;
      }
      setPendingLang(live.language);
      if (settingsRef.current.saveAudioClips) {
        try {
          const saved = await api.uploadFile(file);
          if (pendingAudioRef.current) setAttachments((prev) => [...prev, saved]);
          else setPendingAudioUrl(saved.url);
        } catch (err: any) {
          onToast(err?.message || t(lang, 'uploadFailed'));
        }
      }
      return true;
    } finally {
      liveRef.current = null;
      setTranscribing(false);
    }
  };

  // Upload files or paste images
  const handleFiles = async (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      try {
        const uploaded = await api.uploadFile(file);
        setAttachments((prev) => [...prev, uploaded]);
        onToast(t(lang, 'attachedFile').replace('{name}', () => uploaded.name));
      } catch (err: any) {
        onToast(err.message || t(lang, 'uploadFailed'));
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const it of Array.from(items)) {
      if (it.kind === 'file') {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      handleFiles(files);
    }
  };

  // Adaptive Voice Recording (GPU Whisper / Cloud API / Browser Live / Offline Clip)
  const stopRecording = React.useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (browserRecRef.current) {
      browserRecRef.current.stop();
      browserRecRef.current = null;
    }
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
    setRecording(false);
  }, []);

  React.useEffect(() => {
    const pause = () => {
      if (document.hidden && recording) {
        leftAppRef.current = true;
        try { mediaRecorderRef.current?.requestData?.(); } catch {}
        stopRecording();
      }
    };
    const onPageHide = () => {
      if (recording) {
        leftAppRef.current = true;
        try { mediaRecorderRef.current?.requestData?.(); } catch {}
        stopRecording();
      }
    };
    document.addEventListener('visibilitychange', pause);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', pause);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [recording, stopRecording]);

  const toggleRecording = async () => {
    if (recording) {
      // Clicking Mic again stops recording and stages the playable clip in the composer (does NOT send).
      sendOnStopRef.current = false;
      stopRecording();
      return;
    }

    // 1. Live Browser Dictation (only when explicitly chosen in Settings)
    if (activeVoiceEngine === 'browser') {
      setRecording(true);
      setRecSeconds(0);
      timerRef.current = window.setInterval(() => setRecSeconds((s) => s + 1), 1000);
      browserRecRef.current = startBrowserDictation(lang, settings.whisperLanguage, {
        onText: (chunk) => {
          setDraft((prev) => (prev ? `${prev.trim()} ${chunk}` : chunk));
          setPendingLang(liveDictationLanguage(settings.whisperLanguage));
        },
        onError: (msg) => onToast(msg),
        onEnd: () => {
          if (timerRef.current) {
            window.clearInterval(timerRef.current);
            timerRef.current = null;
          }
          browserRecRef.current = null;
          setRecording(false);
        },
      });
      onToast(t(lang, 'liveDictationOn').replace('{language}', liveDictationLanguage(settings.whisperLanguage).toUpperCase()));
      return;
    }

    if (!browserCaps.directMic) {
      onToast(t(lang, 'nativeRecorderFallback'));
      nativeAudioInputRef.current?.click();
      return;
    }
    // 2. MediaRecorder engines:
    //    - local / auto / record: save playable voice entry immediately on Stop (offline-first, single action!)
    //    - explicit cloud: preserve existing synchronous cloud behavior.
    const useImmediateSave = activeVoiceEngine !== 'cloud';
    if (useImmediateSave && activeVoiceEngine === 'local' && englishOnlyConflict(settings.whisperModel, settings.whisperLanguage)) {
      onToast(englishOnlyConflictMessage(settings.whisperModel, lang));
      // Do not block capture completely: warn clearly, still let user record & fix model/language before retry!
    }
    // Unsent clips are joined into one memo, and a memo is transcribed up to the 5-minute limit,
    // so a new recording only gets the time the staged clips leave.
    let recordLimit = LOCAL_RECORDING_SECONDS;
    if (useImmediateSave && clipsRef.current.length) {
      const used = (await stagedSeconds(clipsRef.current)) + CLIP_GAP_SECONDS;
      recordLimit = Math.floor(LOCAL_RECORDING_SECONDS - used);
      if (recordLimit < 1) {
        onToast(t(lang, 'voiceMemoFull'));
        return;
      }
    }
    try {
      if (useImmediateSave && activeVoiceEngine === 'local' && navigator.onLine) {
        api.whisperWarm(settings.whisperModel).catch(() => {});
      }
      const session = ++micSession.current;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session !== micSession.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
        .find(type => MediaRecorder.isTypeSupported(type));
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : {});
      const chunks: Blob[] = [];
      const pendingChunkWrites: Promise<void>[] = [];
      let totalBytes = 0;
      let chunkSeq = 0;
      let hitLimit = false;
      const captureCreated = selectedDateRef.current || localIsoNow();
      const recSessionId = useImmediateSave ? newLocalId('rec') : '';
      const chosenMime = rec.mimeType || mime || 'audio/webm';
      const guessExt = chosenMime.includes('mp4') ? 'm4a' : chosenMime.includes('ogg') ? 'ogg' : 'webm';
      const recFilename = `voice_${Date.now()}.${guessExt}`;

      if (useImmediateSave && activeScopeRef.current) {
        activeRecSessionRef.current = recSessionId;
        void startRecordingSession({
          sessionId: recSessionId,
          scopeId: activeScopeRef.current.scopeId,
          vaultId: activeScopeRef.current.vaultId,
          pairingId: activeScopeRef.current.pairingId,
          channel: targetChannelRef.current,
          created: captureCreated,
          timezone: localTimeZone(),
          body: draftRef.current.trim(),
          attachments: attachmentsRef.current,
          mime: chosenMime,
          filename: recFilename,
          whisperLanguage: settingsRef.current.whisperLanguage || 'auto',
          whisperModel: settingsRef.current.whisperModel || '',
          whisperMixed: settingsRef.current.whisperMixed !== false,
          startedAt: localIsoNow(),
        }).catch(() => setVolatile(true));
      }

      rec.ondataavailable = (ev) => {
        if (!ev.data || ev.data.size === 0) return;
        chunks.push(ev.data);
        totalBytes += ev.data.size;
        if (useImmediateSave && recSessionId) {
          const seq = chunkSeq++;
          const until = startedAt ? Math.round((performance.now() - startedAt) / 1000) : 0;
          const write = saveRecordingChunk(recSessionId, seq, ev.data).then(() => {
            if (rec.state === 'recording') setSavedSeconds(until);
          }).catch(() => {
            setVolatile(true);
          });
          pendingChunkWrites.push(write);
        }
        if (useImmediateSave && totalBytes >= MAX_AUDIO_BYTES - 1_000_000 && rec.state === 'recording') {
          hitLimit = true;
          stopRecording();
          onToast(t(lang, 'audioTooLargeLocal'));
        }
      };

      let startedAt = 0;
      rec.onstop = () => {
        const recordedSeconds = startedAt ? (performance.now() - startedAt) / 1000 : 0;
        stream.getTracks().forEach((tr) => tr.stop());
        streamRef.current = null;
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setRecording(false);
        setSavedSeconds(null);
        const leftApp = leftAppRef.current;
        leftAppRef.current = false;
        void (async () => {
          if (pendingChunkWrites.length) {
            await Promise.allSettled(pendingChunkWrites);
          }
          if (!chunks.length) {
            if (recSessionId) await discardRecordingSession(recSessionId).catch(() => {});
            activeRecSessionRef.current = null;
            onToast(t(lang, 'noAudio'));
            return;
          }
          const finalType = rec.mimeType || chunks[0].type || chosenMime;
          const ext = finalType.includes('mp4') ? 'm4a' : finalType.includes('ogg') ? 'ogg' : 'webm';
          const fileName = `voice_${Date.now()}.${ext}`;
          const finalBlob = new Blob(chunks, { type: finalType });
          const finalFile = new File([finalBlob], fileName, { type: finalType });
          if (recordedSeconds) rememberClipSeconds(finalFile, recordedSeconds);
          if (!useImmediateSave) {
            sendOnStopRef.current = false;
            void handleAudioUpload(finalFile);
            return;
          }
          const shouldSendNow = sendOnStopRef.current;
          sendOnStopRef.current = false;
          if (await finishLive(finalFile)) {
            if (recSessionId) await discardRecordingSession(recSessionId).catch(() => {});
            activeRecSessionRef.current = null;
            if (shouldSendNow) setSendLive(true);
            return;
          }

          if (!shouldSendNow) {
            // Stop without sending: add the playable clip after any earlier unsent ones and store
            // the list durably before dropping the crash-recovery chunks, so it survives a reload.
            const staged = [...clipsRef.current, finalFile];
            try {
              if (clipsRestored.current) await clipDraft(draftKey, staged);
              if (leftApp) setStoppedAt(Math.round(recordedSeconds));
            } catch {
              setVolatile(true);
            }
            setClips(prev => [...prev, finalFile]);
            if (recSessionId) await discardRecordingSession(recSessionId).catch(() => {});
            activeRecSessionRef.current = null;
            return;
          }

          // User explicitly tapped Send while recording: stop and save/send immediately,
          // together with any clips recorded earlier and not yet sent.
          const earlierClips = clipsRef.current;
          let voiceClip: File = finalFile;
          if (earlierClips.length) {
            try {
              voiceClip = await joinClips([...earlierClips, finalFile]);
            } catch {
              // Keep every recording in the composer rather than send only part of the message.
              setClips(prev => [...prev, finalFile]);
              if (recSessionId) await discardRecordingSession(recSessionId).catch(() => {});
              activeRecSessionRef.current = null;
              onToast(t(lang, 'joinClipsFailed'));
              return;
            }
          }
          const typedBody = draftRef.current.trim();
          const curAttachments = [...attachmentsRef.current];
          const curChannel = targetChannelRef.current;
          const curSettings = settingsRef.current;
          const savedOk = await onCreateVoiceMemo(
            voiceClip,
            {
              channel: curChannel,
              body: typedBody,
              created: captureCreated,
              attachments: curAttachments,
              filename: voiceClip === finalFile ? fileName : voiceClip.name,
              mime: voiceClip === finalFile ? finalType : voiceClip.type,
              language: curSettings.whisperLanguage || 'auto',
              model: curSettings.whisperModel || undefined,
              mixed: curSettings.whisperMixed !== false,
              sessionId: recSessionId || undefined,
            },
            draftKey
          ).catch((err: any) => {
            onToast(err?.message || t(lang, 'storageFullAlert'));
            return false;
          });
          activeRecSessionRef.current = null;
          if (savedOk) {
            if (curSettings.streamOrder === 'chat') forceScrollBottomRef.current = true;
            setClips(prev => prev.filter(clip => !earlierClips.includes(clip)));
            setDraft('');
            setAttachments([]);
            setPendingAudioUrl(null);
            setPendingLang(null);
            setAcQuery(null);
            if (!hitLimit) {
              onToast(isRemoteDevice ? t(lang, 'savedOnPhone') : t(lang, 'savedLocally'));
            }
          } else {
            // Keep every recording in the composer (and its draft store) if saving failed.
            setClips(prev => [...prev, finalFile]);
            setVolatile(true);
          }
        })();
      };

      if (liveSpeechOn(settings, whisper) && !clipsRef.current.length && navigator.onLine) {
        const el = textareaRef.current;
        const before = draftRef.current;
        const spot = liveSpot(before, document.activeElement === el ? el?.selectionEnd || undefined : undefined);
        const speech = await startLiveSpeech(stream, {
          language: settings.whisperLanguage, model: settings.whisperModel, mixed: settings.whisperMixed,
        }, showLive, () => {});
        if (session !== micSession.current) {
          speech?.cancel();
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (speech) liveRef.current = { speech, before, spot, language: '' };
      }
      mediaRecorderRef.current = rec;
      rec.start(1000);
      startedAt = performance.now();
      if (useImmediateSave) {
        limitLocalRecording(rec, () => {
          hitLimit = true;
          stopRecording();
          onToast(t(lang, 'recordingLimitSaved'));
        }, recordLimit);
      }
      setRecording(true);
      setRecSeconds(0);
      setSavedSeconds(null);
      setStoppedAt(null);
      leftAppRef.current = false;
      timerRef.current = window.setInterval(() => setRecSeconds((s) => s + 1), 1000);
    } catch (err: any) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      onToast(err?.name === 'NotAllowedError' ? t(lang, 'micDenied') : err.message || t(lang, 'micDenied'));
    }
  };

  const handleAudioUpload = async (file: File) => {
    // For local/auto/record, stage the audio file cleanly in the composer so the user can review or add text before sending.
    if (activeVoiceEngine !== 'cloud') {
      if (file.size > MAX_AUDIO_BYTES) {
        onToast(t(lang, 'audioTooLargeLocal'));
      }
      // Added after any earlier unsent recordings; the clip effect stores the list.
      setClips(prev => [...prev, file]);
      return;
    }

    // Explicit cloud Whisper API engine: transcribed into the text, together with recordings that failed before.
    setTranscribing(true);
    const staged = [...clipsRef.current, file];
    setClips(staged);
    try { await clipDraft(draftKey, staged); } catch { setVolatile(true); }
    // Clearing the clips in the same update as the transcript lets the text draft be stored first.
    const finish = () => setClips(prev => prev.filter(clip => !staged.includes(clip)));
    try {
      const voice = await joinClips(staged).catch(() => { throw new Error(t(lang, 'joinClipsFailed')); });
      const res = await api.cloudTranscribe(voice, {
        language: settings.whisperLanguage,
        save: settings.saveAudioClips,
        filename: voice.name,
      });
      if (res.text) {
        setDraft((prev) => (prev ? `${prev.trim()}\n${res.text}` : res.text));
        if (res.audioUrl) setPendingAudioUrl(res.audioUrl);
        if (res.language) setPendingLang(res.language);
        finish();
        onToast(t(lang, 'transcribedFile').replace('{name}', () => file.name).replace('{language}', res.language.toUpperCase()).replace('{seconds}', String(res.elapsed)));
      }
      if (!res.text) onToast(t(lang, 'micNothing'));
      if (res.truncated) onToast(t(lang, 'localTruncated'));
    } catch (err: any) {
      onToast(err.message || t(lang, 'transcribeFailed'));
    } finally {
      setTranscribing(false);
    }
  };

  // The language menu sets the dictation language, or with `retry` redoes that entry's transcript.
  const [langMenu, setLangMenu] = React.useState<{ x: number; y: number; retry?: Memo } | null>(null);
  const langMenuWasOpen = React.useRef<string | null>(null);
  const closeLangMenu = React.useCallback(() => setLangMenu(null), []);
  const langMenuButton = (retry?: Memo) => ({
    'aria-haspopup': 'menu' as const,
    'aria-expanded': !!langMenu && langMenu.retry?.id === retry?.id,
    onPointerDown: () => { langMenuWasOpen.current = langMenu ? langMenu.retry?.id || 'composer' : null; },
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      // The press that starts this click already closed an open menu; do not open the same one again.
      const wasOpen = langMenuWasOpen.current === (retry?.id || 'composer');
      langMenuWasOpen.current = null;
      const box = e.currentTarget.getBoundingClientRect();
      setLangMenu(wasOpen ? null : { x: box.left, y: retry ? box.bottom + 6 : box.top - 6, retry });
    },
  });
  const languageMenuItems = (retry?: Memo): MenuEntry[] => {
    const current = retry ? ((retry.transcriptLanguage || 'auto') as DictationLanguage) : settings.whisperLanguage;
    const languageItem = (code: DictationLanguage): MenuEntry => ({
      key: code,
      label: code === 'auto' ? t(lang, 'langAuto') : languageName(code, lang),
      icon: <Check size={14} visibility={current === code ? undefined : 'hidden'} />,
      run: () => {
        if (retry) void onRetryTranscript?.(retry.id, code);
        else onUpdateSettings({ whisperLanguage: code });
      },
    });
    const [auto, ...common] = quickLanguages(current, lang);
    return [
      languageItem(auto),
      'sep',
      ...common.map(languageItem),
      'sep',
      {
        key: 'all',
        label: t(lang, 'allLanguages'),
        icon: <Languages size={14} />,
        submenu: sortedLanguages(lang).map((l) => languageItem(l.code as DictationLanguage)),
      },
    ];
  };

  const channelMap = React.useMemo(
    () => Object.fromEntries(channels.map((c) => [c.id, c])),
    [channels]
  );

  const pinnedCount = scoped.filter(m => m.pinned).length;

  // Entry actions, shared by the hover buttons and the right-click menu.
  const openHighlight = (memo: Memo, quote: string) => {
    const firstUrl = memo.urls?.[0];
    setHlTargetId(memo.id);
    setHlQuote(quote);
    setHlNote('');
    setHlTimestamp('');
    setHlUrl(firstUrl);
    setHlIsYoutube(firstUrl ? detectLinkMeta(firstUrl).provider === 'youtube' : false);
  };
  const shareEntry = async (memo: Memo) => {
    try {
      const res = await api.shareExport({
        title: `entry-${memo.date}`,
        memos: [memo.id],
        includeAttachments: true,
      });
      if (!await downloadSharePack(res, lang)) return;
      onToast(t(lang, 'toastDownloaded').replace('{name}', () => res.filename));
    } catch (err: any) {
      onToast(err.message);
    }
  };
  const startEdit = (memo: Memo) => {
    setEditingId(memo.id);
    setEditBody(memo.body);
  };
  /** Saves a change to an entry. If that fails it says why, and the caller keeps its box open with the text. */
  const saveEntry = async (id: string, patch: Partial<Memo>, done = ''): Promise<boolean> => {
    try {
      await onUpdateMemo(id, patch);
      if (done) onToast(done);
      return true;
    } catch (err: any) {
      onToast(err?.message || t(lang, 'actionFailed'));
      return false;
    }
  };
  const saveEdit = async (memo: Memo) => {
    if (await saveEntry(memo.id, { body: editBody })) setEditingId(null);
  };
  const saveHighlight = async (memo: Memo) => {
    const highlight = {
      id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      quote: hlQuote.trim(),
      note: hlNote.trim() || undefined,
      timestamp: hlTimestamp.trim() || undefined,
      url: hlUrl,
    };
    if (await saveEntry(memo.id, { highlights: [...(memo.highlights || []), highlight] }, t(lang, 'highlightSaved'))) setHlTargetId(null);
  };
  const copyAndTell = async (text: string) => {
    if (await copyToClipboard(text)) onToast(t(lang, 'copied'));
  };

  // Right-click menu, like a chat app: the entry's actions plus copy and link options.
  const [entryMenu, setEntryMenu] = React.useState<{ memo: Memo; x: number; y: number; link: string; selection: string } | null>(null);
  const closeEntryMenu = React.useCallback(() => setEntryMenu(null), []);
  const lastPointer = React.useRef('mouse');
  const openEntryMenu = (e: React.MouseEvent<HTMLElement>, memo: Memo) => {
    const target = e.target as Element;
    // Keep the browser's own menu while editing text, on touch screens (long-press selects text),
    // and with Shift held, for spelling suggestions or Inspect.
    if (e.shiftKey || lastPointer.current === 'touch' || editingId === memo.id) return;
    if (target.closest('textarea, input, select, [contenteditable="true"], audio, video')) return;
    e.preventDefault();
    const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
    const image = target.closest('img') as HTMLImageElement | null;
    const href = anchor?.href || image?.currentSrc || '';
    const link = /^https?:/i.test(href) ? href : '';
    const sel = window.getSelection();
    const selection = sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode) ? sel.toString().trim() : '';
    let { clientX: x, clientY: y } = e;
    if (!x && !y) {
      // Opened from the keyboard (menu key or Shift+F10): place it at the entry instead.
      const rect = e.currentTarget.getBoundingClientRect();
      x = rect.left + 24;
      y = rect.top + 24;
    }
    setEntryMenu({ memo, x, y, link, selection });
  };
  // "Send to": put a copy of the entry in another part of the app, or move it to another room.
  const [sendDialog, setSendDialog] = React.useState<{ kind: 'calendar' | 'doc'; memo: Memo } | null>(null);
  const closeSendDialog = React.useCallback(() => setSendDialog(null), []);
  const roomName = (id: string) => '#' + (channels.find((c) => c.id === id)?.name || id);
  const copyEntryTo = async (memo: Memo, room: string, body: string, kind: string, withAudio = true) => {
    try {
      const saved = await onCreateMemo({
        channel: room,
        body,
        kind,
        attachments: memo.attachments,
        highlights: kind === 'task' ? [] : memo.highlights,
        language: memo.language,
        // An unsynced voice entry's audio only exists in this browser, under its own entry.
        audio: withAudio && !memo.offline ? memo.audio : null,
      });
      return saved;
    } catch (err: any) {
      onToast(err.message);
      return false;
    }
  };
  const sendToTodo = async (memo: Memo) => {
    const roomId = todoTarget(channels, memo.channel);
    const task = entryText(memo).replace(/^- \[[ xX]\]\s*/gm, '').replace(/\s+/g, ' ').trim();
    if (await copyEntryTo(memo, roomId, `- [ ] ${task}`, 'task', false)) {
      onToast(t(lang, 'sentToTodo').replace('{room}', () => roomName(roomId)));
    }
  };
  const moveEntryTo = async (memo: Memo, room: string) => {
    try {
      await onUpdateMemo(memo.id, { channel: room });
      onToast(t(lang, 'movedToRoom').replace('{room}', () => roomName(room)));
    } catch (err: any) {
      onToast(err.message);
    }
  };
  const sendToItems = (memo: Memo): MenuEntry[] => {
    const hasText = Boolean(entryText(memo));
    const rooms = channels.filter((c) => !c.archived && c.id !== memo.channel);
    const roomRows = (move: boolean): MenuEntry[] => rooms.length
      ? rooms.map((c) => ({
          key: (move ? 'move-' : 'copy-') + c.id,
          label: '#' + c.name,
          icon: <RoomMark icon={c.icon || "dot"} color={c.color || "var(--accent)"} />,
          run: () => {
            if (move) void moveEntryTo(memo, c.id);
            else void copyEntryTo(memo, c.id, entryText(memo) || memo.body, memo.kind).then((ok) => {
              if (ok) onToast(t(lang, 'copiedToRoom').replace('{room}', () => roomName(c.id)));
            });
          },
        }))
      : [{ key: 'no-rooms', label: t(lang, 'noOtherRooms'), icon: null, disabled: true }];
    const items: MenuEntry[] = [];
    if (hasText) {
      items.push(
        { key: 'todo', label: t(lang, 'sendToTodo'), icon: <ListTodo size={14} />, run: () => void sendToTodo(memo) },
        { key: 'calendar', label: t(lang, 'calendar') + '…', icon: <CalendarPlus size={14} />, run: () => setSendDialog({ kind: 'calendar', memo }) },
        { key: 'doc', label: t(lang, 'docs') + '…', icon: <FileText size={14} />, run: () => setSendDialog({ kind: 'doc', memo }) },
        { key: 'brain', label: t(lang, 'sendToBrain'), icon: <FilePlus2 size={14} />, run: () => onPromoteToNote(memo) },
      );
    }
    items.push(
      { key: 'canvas', label: t(lang, 'conceptCanvas'), icon: <Network size={14} />, run: () => onSendToCanvas(memo) },
      'sep',
      { key: 'move', label: t(lang, 'moveToRoom'), icon: <FolderInput size={14} />, submenu: roomRows(true) },
      { key: 'copy', label: t(lang, 'copyToRoom'), icon: <CopyPlus size={14} />, submenu: roomRows(false) },
    );
    return items;
  };
  const entryMenuItems = (menu: NonNullable<typeof entryMenu>): MenuEntry[] => {
    const { memo, link, selection } = menu;
    const text = memo.body.trim() || (memo.transcriptCorrection || memo.transcript || '').trim();
    const items: MenuEntry[] = [];
    if (link) {
      items.push(
        { key: 'open-link', label: t(lang, 'openLink'), icon: <ExternalLink size={14} />, run: () => openExternalLink(link) },
        { key: 'copy-link', label: t(lang, 'copyLink'), icon: <Link2 size={14} />, run: () => void copyAndTell(link) },
        'sep',
      );
    }
    if (selection) items.push({ key: 'copy-sel', label: t(lang, 'copySelection'), icon: <Copy size={14} />, run: () => void copyAndTell(selection) });
    if (text) items.push({ key: 'copy-text', label: t(lang, 'copyText'), icon: <Copy size={14} />, run: () => void copyAndTell(text) });
    if (items.length && items[items.length - 1] !== 'sep') items.push('sep');
    items.push(
      { key: 'edit', label: t(lang, 'edit'), icon: <Edit3 size={14} />, run: () => startEdit(memo) },
      { key: 'pin', label: t(lang, memo.pinned ? 'unpin' : 'pin'), icon: <Pin size={14} />, run: () => void saveEntry(memo.id, { pinned: !memo.pinned }) },
    );
    if (settings.ttsEnabled !== false) {
      const speaking = speakingId === memo.id;
      items.push({
        key: 'speak',
        label: t(lang, speaking ? 'stopReading' : 'menuReadAloud'),
        icon: speaking ? <VolumeX size={14} /> : <Volume2 size={14} />,
        run: () => speak(memo.id, entryText(memo), { rate: settings.ttsRate, voiceName: settings.ttsVoice, langs: [memo.language, lang] }),
      });
    }
    items.push(
      { key: 'highlight', label: t(lang, 'addHighlight'), icon: <Highlighter size={14} />, run: () => openHighlight(memo, selection) },
      { key: 'send', label: t(lang, 'sendTo'), icon: <Send size={14} />, submenu: sendToItems(memo) },
      { key: 'share', label: t(lang, 'shareBtn'), icon: <Share2 size={14} />, run: () => void shareEntry(memo) },
      'sep',
      { key: 'delete', label: t(lang, 'delete'), icon: <Trash2 size={14} />, danger: true, run: () => void onDeleteMemo(memo.id) },
    );
    return items;
  };

  const filters: { kind: typeof filterKind; label: string; Icon: React.ElementType; count?: number }[] = [
    ...(todoRoom ? [{ kind: 'list' as const, label: t(lang, 'sendToTodo'), Icon: ListTodo }] : []),
    { kind: 'all', label: t(lang, 'all'), Icon: MessagesSquare, count: scoped.length },
    { kind: 'pinned', label: t(lang, 'pinned'), Icon: Pin, count: pinnedCount },
    { kind: 'tasks', label: t(lang, 'tasks'), Icon: CheckSquare },
    { kind: 'highlights', label: t(lang, 'highlights'), Icon: Highlighter },
    { kind: 'voice', label: t(lang, 'voice'), Icon: Mic },
    { kind: 'sketch', label: t(lang, 'visual'), Icon: Network },
  ];

  return (
    <div className="stream-wrap" style={{ '--stream-width': `${streamWidth.size}px` } as React.CSSProperties}>
      {filterBar && createPortal(
        <>
          {selectedTag && (
            <button type="button" className="tag-chip active" title={t(lang, 'clearFilter')} onClick={onClearTag}>
              #{selectedTag} ×
            </button>
          )}
          {filters.map(({ kind, label, Icon, count }) => {
            const on = kind === 'list' ? listMode : filterKind === kind || (kind === 'all' && filterKind === 'list' && !listMode);
            const name = count === undefined ? label : `${label} (${count})`;
            return (
              <button
                key={kind}
                type="button"
                className={`icon-btn ${on ? 'active' : ''}`}
                title={name}
                aria-label={name}
                aria-pressed={on}
                onClick={() => {
                  setFilterKind(kind);
                  if (kind === 'list') onClearFilters();
                }}
              >
                <Icon size={16} />
              </button>
            );
          })}
        </>,
        filterBar
      )}

      {(selectedDate || (jumpTarget && !hasTarget)) && (
        <div className="stream-date-bar" role="status">
          <CalendarDays size={15} />
          <span>
            {dayCount === 0
              ? <>{t(lang, 'emptyDay')} {dateLabel} · {t(lang, 'otherDays')} · {roomEntries.length}</>
              : !hasTarget
                ? <>{dateLabel} · {t(lang, 'hiddenDay')}</>
                : <>{t(lang, 'onlyDay')} {dateLabel} · {t(lang, 'tipEntries')} · {visibleCount}</>}
          </span>
          {hasTarget ? (
            <button type="button" className="btn" onClick={onClearDate}>{t(lang, 'showDates')}</button>
          ) : (
            <button type="button" className="btn" onClick={showAllEntries}>{t(lang, 'showEntries')}</button>
          )}
        </div>
      )}

      {/* Scrollable Timeline */}
      <div className="stream-scroll" ref={scrollContainerRef}>
        <div className="stream-inner">
          {(['left', 'right'] as const).map((side) => (
            <div
              key={side}
              className={`split-handle stream-edge ${side} ${streamWidth.dragging ? 'dragging' : ''}`}
              title={t(lang, 'tipResize')}
              onPointerDown={(e) => streamWidth.onPointerDown(e, side === 'left' ? 'right' : 'left')}
              onDoubleClick={streamWidth.reset}
            />
          ))}
          {listMode && todoRoom && (
            <TodoList lang={lang} room={todoRoom} channels={channels} rows={todoRows}
              category={categories.find((c) => c.id === todoRoom.category)}
              onAdd={async (body) => {
                try { return await onCreateMemo({ channel: todoRoom.id, body, kind: 'task' }); }
                catch (err: any) { onToast(err.message); return false; }
              }}
              onUpdateMemo={async (id, patch) => { await saveEntry(id, patch); }} onDeleteMemo={onDeleteMemo}
              onShowHome={(show) => onShowTasksHome(todoRoom.category, show)}
              onOpenChannel={onOpenChannel} onWikilink={onWikilink} onTag={onTag} />
          )}
          {showEmptyState && hasOtherFilters && (
            <div className="empty-state">
              <span>{t(lang, 'noResults')}</span>
              <button type="button" className="btn" onClick={showAllEntries}>{t(lang, 'showEntries')}</button>
            </div>
          )}
          {showEmptyState && !hasOtherFilters && (
            <div className="empty-state">
              <Sparkles size={26} style={{ opacity: 0.45 }} />
              <div style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>
                {t(lang, 'emptyTitle')}
              </div>
              <div style={{ fontSize: 12.5 }}>{t(lang, 'emptyDesc')}</div>
            </div>
          )}
          {grouped.map((group) => (
              <React.Fragment key={group.date}>
                <div className="date-divider" data-jump={jumpTarget?.date === group.date || undefined}
                  ref={jumpTarget?.date === group.date ? jumpRef : undefined}>
                  {formatDateHeading(group.date, t(lang, 'today'), t(lang, 'yesterday'))}
                </div>
                {group.items.map((memo) => {
                  const ch = channelMap[memo.channel];
                  const isEditing = editingId === memo.id;
                  const isSpeaking = speakingId === memo.id;
                  const linkedCanvas = memo.canvasRef
                    ? canvases.find((c) => c.id === memo.canvasRef)
                    : null;

                  return (
                    <article
                      key={memo.id}
                      ref={searchTarget?.id === memo.id ? resultRef : undefined}
                      className={`memo-card ${memo.pinned ? 'pinned' : ''} ${entryMenu?.memo.id === memo.id ? 'menu-open' : ''}`}
                      onPointerDown={(e) => { lastPointer.current = e.pointerType; }}
                      onContextMenu={(e) => openEntryMenu(e, memo)}
                    >
                      <div className="memo-meta">
                        {(!channel || memo.channel !== channel.id) && (
                          <button
                            type="button"
                            className="memo-badge"
                            style={{ border: 0, cursor: 'pointer', color: ch?.color || 'var(--text-secondary)' }}
                            onClick={() => onOpenChannel(memo.channel)}
                          >
                            #{ch?.name || memo.channel}
                          </button>
                        )}
                        <span className="memo-time">{formatTimeShort(memo.created)}</span>
                        {memo.pinned && (
                          <span className="memo-badge pin">
                            <Pin size={10} /> {t(lang, 'entryPinned')}
                          </span>
                        )}
                        {memo.audio && (
                          <span className="memo-badge voice">
                            <Mic size={10} /> {t(lang, 'voice')}{memo.language ? ` · ${memo.language.toUpperCase()}` : ''}
                          </span>
                        )}
                        {memo.canvasRef && (
                          <span className="memo-badge sketch">
                            <Network size={10} /> {t(lang, 'canvas')}
                          </span>
                        )}
                        {memo.audioLocalOnly && (
                          <span className="memo-badge offline">
                            {t(lang, 'audioDeviceOnly')}
                          </span>
                        )}
                        {memo.recovered && (
                          <span className="memo-badge offline">
                            {t(lang, 'recoveredRecording')}
                          </span>
                        )}
                        {memo.offline && memo.syncState === 'conflict' && (
                          <span className="memo-badge conflict-badge">
                            <AlertTriangle size={10} /> {t(lang, 'conflictLabel')}
                          </span>
                        )}
                        {memo.offline && memo.syncState === 'retry' && onRetryEntry && (
                          <button
                            type="button"
                            className="memo-badge offline retry-btn"
                            title={memo.syncError || t(lang, 'retryBtn')}
                            onClick={() => onRetryEntry(memo.id)}
                          >
                            <RefreshCw size={10} /> {t(lang, 'retryBtn')}
                          </button>
                        )}
                        {memo.offline && memo.syncState !== 'conflict' && memo.syncState !== 'retry' && (
                          <span className={`memo-badge offline ${navigator.onLine && !memo.syncError ? 'sending' : ''}`} title={memo.syncError || undefined}>
                            {memo.syncState === 'saved_local'
                              ? t(lang, isRemoteDevice ? 'savedOnPhone' : 'savedLocally')
                              : t(lang, 'waitingForPc')}
                          </span>
                        )}
                        {!memo.offline && (memo.transcriptStatus === 'queued' || memo.transcriptStatus === 'transcribing') && (
                          <span className="memo-badge voice">
                            <Loader2 size={10} className="spin" /> {t(lang, 'transcribingLabel')}
                          </span>
                        )}

                        <div className={`memo-actions ${isSpeaking ? 'force' : ''}`}>
                          {settings.ttsEnabled !== false && (
                            <button
                              type="button"
                              className={`memo-act-btn ${isSpeaking ? 'speaking' : ''}`}
                              title={isSpeaking ? t(lang, 'stopReading') : t(lang, 'readAloud')}
                              onClick={() => speak(memo.id, entryText(memo), { rate: settings.ttsRate, voiceName: settings.ttsVoice, langs: [memo.language, lang] })}
                            >
                              {isSpeaking ? <VolumeX size={13.5} /> : <Volume2 size={13.5} />}
                            </button>
                          )}
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={memo.pinned ? t(lang, 'unpin') : t(lang, 'pin')}
                            onClick={() => void saveEntry(memo.id, { pinned: !memo.pinned })}
                          >
                            <Pin size={13.5} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'addHighlightTip')}
                            onClick={() => openHighlight(memo, window.getSelection()?.toString().trim() || '')}
                          >
                            <Highlighter size={13.5} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'sendToCanvas')}
                            onClick={() => onSendToCanvas(memo)}
                          >
                            <Network size={13.5} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'promoteToNote')}
                            onClick={() => onPromoteToNote(memo)}
                          >
                            <FilePlus2 size={13.5} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'shareBtn')}
                            onClick={() => void shareEntry(memo)}
                          >
                            <Share2 size={13} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'edit')}
                            onClick={() => startEdit(memo)}
                          >
                            <Edit3 size={13.5} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'delete')}
                            onClick={() => void onDeleteMemo(memo.id)}
                          >
                            <Trash2 size={13.5} />
                          </button>
                        </div>
                      </div>

                      {isEditing ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <FormatToolbar lang={lang} target={editTextareaRef} onChange={setEditBody} />
                          <textarea
                            ref={editTextareaRef}
                            className="field-textarea memo-edit-area"
                            value={editBody}
                            onChange={(e) => setEditBody(e.target.value)}
                            onKeyDown={(e) => {
                              const fmt = formatForKey(e);
                              if (fmt) {
                                e.preventDefault();
                                applyFormat(e.currentTarget, fmt, setEditBody);
                                return;
                              }
                              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void saveEdit(memo);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            autoFocus
                          />
                          <div
                            className={`box-handle ${editBox.dragging ? 'dragging' : ''}`}
                            title={t(lang, 'tipResize')}
                            onPointerDown={editBox.onPointerDown}
                            onDoubleClick={editBox.reset}
                          />
                          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                            <MicButton value={editBody} onChange={setEditBody} field={editTextareaRef} />
                            <button type="button" className="btn btn-ghost" onClick={() => setEditingId(null)}>
                              {t(lang, 'cancel')}
                            </button>
                            <button type="button" className="btn btn-primary" onClick={() => void saveEdit(memo)}>
                              <Check size={13} /> {t(lang, 'save')}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          {memo.body && (
                            <MarkdownView
                              text={memo.body}
                              onWikilink={onWikilink}
                              onTag={onTag}
                              onChannel={onOpenChannel}
                              onToggleTask={(lineIdx) => {
                                const nextBody = toggleTaskLine(memo.body, lineIdx);
                                void saveEntry(memo.id, { body: nextBody });
                              }}
                            />
                          )}

                          {memo.offline && memo.syncState === 'retry' && memo.syncError && (
                            <div className="sync-inline-note" role="alert">
                              <span>{memo.syncError}</span>
                            </div>
                          )}

                          {memo.offline && memo.syncState === 'conflict' && onResolveConflict && (
                            <div className="conflict-box" role="alert">
                              <div className="conflict-box-head">
                                <AlertTriangle size={13} />
                                <span>{memo.syncError || t(lang, 'conflictLabel')}</span>
                              </div>
                              {memo.conflictServer?.body && (
                                <div className="conflict-server-preview">
                                  <strong>PC:</strong> {memo.conflictServer.body.slice(0, 220)}
                                </div>
                              )}
                              <div className="conflict-actions">
                                <button type="button" className="btn btn-primary" onClick={() => onResolveConflict(memo, 'keep_mine')}>
                                  {t(lang, 'keepMine')}
                                </button>
                                <button type="button" className="btn" onClick={() => onResolveConflict(memo, 'keep_pc')}>
                                  {t(lang, 'keepPc')}
                                </button>
                                <button type="button" className="btn" onClick={() => onResolveConflict(memo, 'save_both')}>
                                  {t(lang, 'saveBoth')}
                                </button>
                              </div>
                            </div>
                          )}

                          {memo.audio && (
                            <div className="audio-pill">
                              <audio controls src={memo.audio} preload="metadata" />
                            </div>
                          )}

                          {!memo.offline && (memo.transcript || memo.transcriptCorrection || memo.transcriptStatus) && (
                            <div className={`transcript-box ${memo.transcriptStatus || ''}`}>
                              <div className="transcript-head">
                                <span className="transcript-title">
                                  {t(lang, 'transcriptLabel')}
                                  {memo.transcriptCorrection
                                    ? ` · ${t(lang, 'correctedLabel')}`
                                    : memo.transcriptStatus === 'ready'
                                      ? ` · ${t(lang, 'transcriptReady')}`
                                      : memo.transcriptStatus === 'queued' || memo.transcriptStatus === 'transcribing'
                                        ? ` · ${t(lang, 'transcribingLabel')}`
                                        : memo.transcriptStatus === 'empty'
                                          ? ` · ${t(lang, 'transcriptEmpty')}`
                                          : ''}
                                  {memo.transcriptDevice ? ` · ${memo.transcriptDevice.toUpperCase()}` : ''}
                                </span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                  {(memo.transcript || memo.transcriptCorrection) && editingTrId !== memo.id && (
                                    <button
                                      type="button"
                                      className="memo-act-btn"
                                      title={t(lang, 'editTranscript')}
                                      onClick={() => {
                                        setEditingTrId(memo.id);
                                        setEditTrText(memo.transcriptCorrection || memo.transcript || '');
                                      }}
                                    >
                                      <Edit3 size={12} />
                                    </button>
                                  )}
                                  {memo.audio && onRetryTranscript && memo.transcriptStatus !== 'queued' && memo.transcriptStatus !== 'transcribing' && (
                                    <button
                                      type="button"
                                      className="btn transcript-retry-btn"
                                      title={t(lang, 'retryTip')}
                                      {...langMenuButton(memo)}
                                    >
                                      <RefreshCw size={11} /> {t(lang, 'retryBtn')}
                                    </button>
                                  )}
                                </div>
                              </div>
                              {editingTrId === memo.id ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                                  <textarea
                                    className="field-textarea"
                                    rows={Math.min(6, Math.max(2, editTrText.split('\n').length + 1))}
                                    value={editTrText}
                                    onChange={(e) => setEditTrText(e.target.value)}
                                    autoFocus
                                  />
                                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                                    <button type="button" className="btn btn-ghost" style={{ height: 26 }} onClick={() => setEditingTrId(null)}>
                                      {t(lang, 'cancel')}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-primary"
                                      style={{ height: 26 }}
                                      onClick={async () => {
                                        if (await saveEntry(memo.id, { transcriptCorrection: editTrText.trim() || null })) setEditingTrId(null);
                                      }}
                                    >
                                      <Check size={12} /> {t(lang, 'save')}
                                    </button>
                                  </div>
                                </div>
                              ) : (memo.transcriptCorrection || memo.transcript) ? (
                                <div className="transcript-text">
                                  {memo.transcriptCorrection || memo.transcript}
                                </div>
                              ) : null}
                              {memo.transcriptError && (
                                <div className={`transcript-note ${memo.transcriptStatus === 'failed' ? 'error' : ''}`}>
                                  {memo.transcriptError}
                                </div>
                              )}
                            </div>
                          )}

                          {memo.canvasRef && (
                            <button
                              type="button"
                              className="canvas-ref-card"
                              onClick={() => onOpenCanvas(memo.canvasRef!)}
                            >
                              <Network size={13} />
                              {t(lang, 'openCanvas')}: {linkedCanvas?.title || memo.canvasRef}
                            </button>
                          )}

                          {memo.attachments?.length > 0 && (
                            <div className="memo-attach-grid">
                              {memo.attachments.map((att, idx) =>
                                att.mime?.startsWith('image/') ? (
                                  <img
                                    key={idx}
                                    src={att.url}
                                    alt={att.name}
                                    className="memo-attach-img"
                                    onClick={() => setLightboxUrl(att.url)}
                                  />
                                ) : att.mime?.startsWith('audio/') ? (
                                  <audio key={idx} controls src={att.url} preload="metadata" />
                                ) : (
                                  <a
                                    key={idx}
                                    href={att.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="url-card"
                                    style={{ marginTop: 0 }}
                                  >
                                    <Paperclip size={13} /> {att.name}
                                  </a>
                                )
                              )}
                            </div>
                          )}

                          {memo.urls?.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 8 }}>
                              {memo.urls.slice(0, 3).map((u) => {
                                if (settings.richLinkPreviews === true) {
                                  return (
                                    <RichLinkCard
                                      key={u}
                                      url={u}
                                      lang={lang}
                                      preferredCaptionLang={settings.whisperLanguage}
                                      onAddHighlight={(hl) => {
                                        const next = [...(memo.highlights || []), hl];
                                        void saveEntry(memo.id, { highlights: next }, t(lang, 'highlightSaved'));
                                      }}
                                    />
                                  );
                                }
                                return (
                                  <DisabledLinkCard
                                    key={u}
                                    url={u}
                                    lang={lang}
                                    onEnablePreviews={() => {
                                      onUpdateSettings({ richLinkPreviews: true });
                                      onToast(t(lang, 'previewsOn'));
                                    }}
                                    onAddNote={(linkUrl, isYt) => {
                                      const sel = window.getSelection()?.toString().trim() || '';
                                      setHlTargetId(memo.id);
                                      setHlQuote(sel);
                                      setHlNote('');
                                      setHlTimestamp('');
                                      setHlUrl(linkUrl);
                                      setHlIsYoutube(isYt);
                                    }}
                                  />
                                );
                              })}
                            </div>
                          )}

                          {hlTargetId === memo.id && (
                            <div className="hl-editor" style={{ marginTop: 8, borderRadius: 10, border: '1px solid rgba(229, 169, 76, 0.35)' }}>
                              <div className="hl-field">
                                <label className="hl-field-lbl">{t(lang, 'hlQuote')}</label>
                                <textarea
                                  autoFocus
                                  rows={2}
                                  className="field-textarea"
                                  placeholder={t(lang, 'highlightQuotePh')}
                                  value={hlQuote}
                                  onChange={(e) => setHlQuote(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') setHlTargetId(null);
                                  }}
                                />
                              </div>
                              <div className="hl-field">
                                <label className="hl-field-lbl">{t(lang, 'hlNote')}</label>
                                <textarea
                                  rows={3}
                                  className="field-textarea"
                                  placeholder={t(lang, 'highlightNotePh')}
                                  value={hlNote}
                                  onChange={(e) => setHlNote(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') setHlTargetId(null);
                                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && (hlQuote.trim() || hlNote.trim())) void saveHighlight(memo);
                                  }}
                                />
                              </div>
                              <div className="hl-editor-row">
                                {hlIsYoutube && (
                                  <input
                                    className="field-input"
                                    style={{ width: 96, fontFamily: 'var(--font-mono)', fontSize: 12 }}
                                    placeholder="04:12"
                                    title={t(lang, 'tipTime')}
                                    value={hlTimestamp}
                                    onChange={(e) => setHlTimestamp(e.target.value)}
                                  />
                                )}
                                <span style={{ flex: 1, fontSize: 11, color: 'var(--text-muted)' }}>
                                  {t(lang, 'editKeysHint')}
                                </span>
                                <MicButton value={hlNote} onChange={setHlNote} />
                                <button type="button" className="btn btn-ghost" style={{ height: 30 }} onClick={() => setHlTargetId(null)}>
                                  {t(lang, 'cancel')}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-primary"
                                  style={{ height: 30 }}
                                  disabled={!hlQuote.trim() && !hlNote.trim()}
                                  onClick={() => void saveHighlight(memo)}
                                >
                                  <Highlighter size={12} /> {t(lang, 'save')}
                                </button>
                              </div>
                            </div>
                          )}

                          <HighlightList
                            highlights={memo.highlights || []}
                            lang={lang}
                            onUpdate={(updated) => {
                              const next = (memo.highlights || []).map((h) => (h.id === updated.id ? updated : h));
                              void saveEntry(memo.id, { highlights: next }, t(lang, 'highlightSaved'));
                            }}
                            onDelete={(hlId) => {
                              const next = (memo.highlights || []).filter((h) => h.id !== hlId);
                              void saveEntry(memo.id, { highlights: next });
                            }}
                          />
                        </>
                      )}
                    </article>
                  );
                })}
              </React.Fragment>
          ))}
          <div ref={endRef} />
        </div>
      </div>

      {/* Omnichannel Bottom Composer */}
      <div className="composer-dock">
        <div className="composer-box">
          <div
            className={`box-handle ${composerBox.dragging ? 'dragging' : ''}`}
            title={t(lang, 'tipResize')}
            onPointerDown={composerBox.onPointerDown}
            onDoubleClick={composerBox.reset}
          />
          {acQuery && acItems.length > 0 && (
            <div className="ac-popover">
              {acItems.map((it, idx) => (
                <button
                  key={`${it.kind}_${it.value}`}
                  type="button"
                  className={`ac-item ${idx === acIdx ? 'active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyAutocomplete(it.value);
                  }}
                >
                  {it.kind === 'note' && <FileText size={12} style={{ color: 'var(--violet)' }} />}
                  {it.kind === 'canvas' && <Network size={12} style={{ color: 'var(--sky)' }} />}
                  {it.kind === 'tag' && <Sparkles size={12} style={{ color: 'var(--accent)' }} />}
                  <span>{it.label}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {t(lang, ({ note: 'hintNote', canvas: 'hintCanvas', channel: 'hintChannel', tag: 'tags' } as const)[it.kind as 'note'])}
                  </span>
                </button>
              ))}
            </div>
          )}

          {(volatile || storageAlert) && (
            <div className="storage-alert-bar" role="alert">
              <AlertTriangle size={14} />
              <span>{storageAlert || t(lang, 'volatileDraft')}</span>
              {onExportRecovery && (
                <button type="button" className="btn" style={{ height: 26, fontSize: 11.5 }} onClick={onExportRecovery}>
                  <Download size={12} /> {t(lang, 'queueExport')}
                </button>
              )}
            </div>
          )}
          {recording && savedSeconds !== null && !volatile && (
            <div className="recording-saved">
              <Check size={13} /> {t(lang, 'recSavedSoFar').replace('{time}', clock(savedSeconds))}
            </div>
          )}
          {!recording && stoppedAt !== null && clips.length > 0 && (
            <div className="recording-saved" role="status">
              <Check size={13} /> {t(lang, 'recStoppedSaved').replace('{time}', clock(stoppedAt))}
            </div>
          )}
          {clips.length > 0 && !transcribing && (
            <div className="staged-clips">
              {clips.map((clip, i) => (
                <div className="staged-clip-bar" key={clipUrls[i] || i}>
                  {clips.length > 1 && <span className="staged-clip-index">{i + 1}</span>}
                  {clipUrls[i] && <audio controls src={clipUrls[i]} preload="metadata" className="staged-clip-audio" />}
                  <button
                    type="button"
                    className="icon-btn staged-clip-discard"
                    title={t(lang, 'discardClip')}
                    aria-label={clips.length > 1 ? `${t(lang, 'discardClip')} ${i + 1}` : t(lang, 'discardClip')}
                    disabled={submitting}
                    onClick={() => setClips(prev => prev.filter(item => item !== clip))}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
              {clips.length > 1 && (
                <button
                  type="button"
                  className="staged-clips-discard-all"
                  disabled={submitting}
                  onClick={() => setClips([])}
                >
                  <Trash2 size={12} /> {t(lang, 'discardAllClips')}
                </button>
              )}
            </div>
          )}
          {/* Pending attachments / voice chip */}
          {(attachments.length > 0 || pendingAudioUrl) && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {pendingAudioUrl && (
                <span className="memo-badge voice" style={{ gap: 6, padding: '3px 8px' }}>
                  <Mic size={11} /> {t(lang, 'voiceClipAttached')} ({(pendingLang || 'auto').toUpperCase()})
                  <button
                    type="button"
                    style={{ border: 0, background: 'transparent', padding: 0, color: 'inherit' }}
                    onClick={() => setPendingAudioUrl(null)}
                  >
                    <X size={11} />
                  </button>
                </span>
              )}
              {attachments.map((att, i) => (
                <span key={i} className="memo-badge" style={{ gap: 6, padding: '3px 8px' }}>
                  <Paperclip size={11} /> {att.name}
                  <button
                    type="button"
                    style={{ border: 0, background: 'transparent', padding: 0, color: 'inherit' }}
                    onClick={() => setAttachments((p) => p.filter((_, idx) => idx !== i))}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {showFormatBar && (
            <FormatToolbar
              lang={lang}
              target={textareaRef}
              onChange={setDraft}
              disabled={submitting}
              className="composer-format-bar"
            />
          )}

          <textarea
            ref={textareaRef}
            className="composer-textarea"
            placeholder={
              recording
                ? `${t(lang, 'listening')} (${recSeconds}s)`
                : `${t(lang, 'composerPh')} #${channelMap[targetChannel]?.name || targetChannel}… (${t(lang, 'composerHint')})`
            }
            readOnly={submitting}
            aria-busy={submitting}
            value={draft}
            onPaste={submitting ? undefined : handlePaste}
            onChange={(e) => {
              setDraft(e.target.value);
              checkAutocomplete(e.target.value, e.target.selectionStart);
            }}
            onKeyDown={(e) => {
              // Remain focusable during the save without capturing focus back from another control.
              if (submitting || e.nativeEvent.isComposing) return;
              const fmt = formatForKey(e);
              if (fmt) {
                e.preventDefault();
                applyFormat(e.currentTarget, fmt, setDraft);
                return;
              }
              if (acQuery && acItems.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setAcIdx((i) => (i + 1) % acItems.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setAcIdx((i) => (i - 1 + acItems.length) % acItems.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  applyAutocomplete(acItems[acIdx].value);
                  return;
                }
                if (e.key === 'Escape') {
                  setAcQuery(null);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
          />

          <div className="composer-toolbar">
            <div className="composer-tools-left">
              <button
                type="button"
                className={`comp-btn comp-mic-btn ${recording ? 'recording' : ''} ${transcribing ? 'busy' : ''}`}
                title={`${t(lang, 'voiceEngine')} · ${voiceEngineBadge(activeVoiceEngine, whisper, lang)} (${t(lang, 'tipSettings')})`}
                aria-label={recording ? `${t(lang, 'stop')} (${recSeconds}s)` : t(lang, 'voiceBtn')}
                onClick={toggleRecording}
                disabled={submitting || transcribing || (!!pendingAudioUrl && !liveSpeechOn(settings, whisper))}
              >
                {transcribing ? (
                  <Loader2 size={14} className="spin" />
                ) : recording ? (
                  <>
                    <Square size={10} fill="currentColor" />
                    <span>{recSeconds}s</span>
                  </>
                ) : (
                  <Mic size={14} />
                )}
              </button>

              <button
                type="button"
                className="lang-chip"
                title={`${t(lang, 'tipDictation')}: ${settings.whisperLanguage === 'auto' ? t(lang, 'langAuto') : languageName(settings.whisperLanguage, lang)}`}
                {...langMenuButton()}
              >
                <Languages size={11} />
                {settings.whisperLanguage.toUpperCase()}
              </button>

              <span className="format-sep" aria-hidden="true" />

              <button
                type="button"
                className="comp-btn"
                title={t(lang, 'audioToText')}
                aria-label={t(lang, 'audioToText')}
                onClick={() => audioInputRef.current?.click()}
              >
                <FileAudio size={14} />
              </button>

              <button
                type="button"
                className="comp-btn"
                title={t(lang, 'tipAttach')}
                aria-label={t(lang, 'tipAttach')}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={14} />
              </button>

              <span className="format-sep" aria-hidden="true" />

              <button
                type="button"
                className={`comp-btn ${showFormatBar ? 'active' : ''}`}
                title={t(lang, 'fmtToggle')}
                aria-label={t(lang, 'fmtToggle')}
                aria-pressed={showFormatBar}
                onClick={toggleFormatBar}
              >
                <Type size={14} />
              </button>

              <button
                type="button"
                className="comp-btn"
                title={t(lang, 'tipChecklist')}
                aria-label={t(lang, 'tipChecklist')}
                onClick={() => {
                  setDraft((p) => (p ? `${p}\n- [ ] ` : '- [ ] '));
                  textareaRef.current?.focus();
                }}
              >
                <CheckSquare size={14} />
              </button>

              {!channel && (
                <select
                  className="lang-chip"
                  style={{ maxWidth: 135 }}
                  value={targetChannel}
                  onChange={(e) => setTargetChannel(e.target.value)}
                >
                  {channels.filter((c) => !c.archived || c.id === targetChannel).map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="composer-submit-group">
              <button
                type="button"
                className="comp-btn"
                title={`${settings.streamOrder === 'chat' ? t(lang, 'chatOrderDown') : t(lang, 'chatOrderUp')} · ${t(lang, 'chatOrderTip')}`}
                aria-label={settings.streamOrder === 'chat' ? t(lang, 'chatOrderDown') : t(lang, 'chatOrderUp')}
                onClick={() =>
                  onUpdateSettings({ streamOrder: settings.streamOrder === 'chat' ? 'feed' : 'chat' })
                }
              >
                <ArrowDownUp size={14} />
              </button>
              <button
                type="button"
                className="btn btn-primary composer-send-btn"
                title={`${t(lang, 'drop')} · ${t(lang, 'enterHint')}`}
                aria-label={t(lang, 'drop')}
                disabled={transcribing || submitting || (!recording && !draft.trim() && attachments.length === 0 && !pendingAudioUrl && !clips.length)}
                onClick={() => {
                  if (recording) {
                    sendOnStopRef.current = true;
                    stopRecording();
                    return;
                  }
                  void handleSubmit();
                }}
              >
                <ArrowUp size={14} strokeWidth={2.5} />
                <span className="composer-drop-label">{t(lang, 'drop')}</span>
              </button>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={audioInputRef}
            type="file"
            accept="audio/*,video/*"
            disabled={transcribing || (activeVoiceEngine === 'cloud' && clips.length > 0) || !!pendingAudioUrl}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleAudioUpload(f);
              e.target.value = '';
            }}
          />
          <input
            ref={nativeAudioInputRef}
            type="file"
            accept="audio/*"
            capture
            disabled={transcribing || !!pendingAudioUrl}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleAudioUpload(f);
              e.target.value = '';
            }}
          />
          {!browserCaps.secureContext && (
            <div style={{ marginTop: 5, fontSize: 11, color: 'var(--text-muted)' }}>
              {t(lang, 'httpMicNotice')}
            </div>
          )}
        </div>
      </div>

      {langMenu && (
        <EntryContextMenu
          x={langMenu.x}
          y={langMenu.y}
          above={!langMenu.retry}
          label={t(lang, langMenu.retry ? 'retryTip' : 'tipDictation')}
          backLabel={t(lang, 'menuBack')}
          items={languageMenuItems(langMenu.retry)}
          onClose={closeLangMenu}
        />
      )}

      {entryMenu && (
        <EntryContextMenu
          x={entryMenu.x}
          y={entryMenu.y}
          label={t(lang, 'entryActions')}
          backLabel={t(lang, 'menuBack')}
          items={entryMenuItems(entryMenu)}
          onClose={closeEntryMenu}
        />
      )}

      {sendDialog?.kind === 'calendar' && (
        <SendToCalendarDialog memo={sendDialog.memo} lang={lang} onClose={closeSendDialog} onToast={onToast} />
      )}
      {sendDialog?.kind === 'doc' && (
        <SendToDocDialog memo={sendDialog.memo} lang={lang} onClose={closeSendDialog} onToast={onToast} />
      )}

      {lightboxUrl && (
        <div className="modal-backdrop" onClick={() => setLightboxUrl(null)}>
          <img
            src={lightboxUrl}
            alt=""
            style={{ maxWidth: '92vw', maxHeight: '88vh', borderRadius: 12, boxShadow: 'var(--shadow-lg)' }}
          />
        </div>
      )}
    </div>
  );
};
