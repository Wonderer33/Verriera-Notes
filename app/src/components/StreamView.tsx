import { starterTarget } from '../lib/starter';
import React from 'react';
import {
  ArrowDownUp,
  CalendarDays,
  Check,
  CheckSquare,
  Edit3,
  FilePlus2,
  FileText,
  Highlighter,
  ImagePlus,
  Languages,
  Loader2,
  Mic,
  MicOff,
  Network,
  Paperclip,
  Pin,
  Send,
  Share2,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { Attachment, CanvasSummary, Channel, Memo, Note, Settings, WhisperStatus } from '../types';
import { api } from '../api';
import { appConfirm } from './AppDialog';
import { MarkdownView } from './MarkdownView';
import { formatDateHeading, formatTimeShort, toggleTaskLine, useTTS } from '../lib/tts';
import { limitLocalRecording, resolveVoiceEngine, startBrowserDictation, voiceEngineBadge, type BrowserDictationController } from '../lib/voice';
import { localeOf, t } from '../lib/i18n';
import {
  englishOnlyConflict,
  englishOnlyConflictMessage,
  languageName,
  liveDictationLanguage,
  quickLanguages,
} from '../lib/languages';
import { DisabledLinkCard, HighlightList, RichLinkCard, detectLinkMeta } from './RichLinkCard';
import { triggerDownload } from './SharePackModal';

interface StreamViewProps {
  channel: Channel | null; // null = All channels
  channels: Channel[];
  memos: Memo[];
  notes: Note[];
  canvases: CanvasSummary[];
  selectedDate: string | null;
  jumpTarget: { date: string } | null;
  onClearDate: () => void;
  onClearTag: () => void;
  selectedTag: string | null;
  settings: Settings;
  whisper: WhisperStatus;
  onClearFilters: () => void;
  onCreateMemo: (payload: Partial<Memo> & { body: string }) => Promise<boolean>;
  onUpdateMemo: (id: string, patch: Partial<Memo>) => Promise<void>;
  onDeleteMemo: (id: string) => Promise<void>;
  onWikilink: (target: string) => void;
  onTag: (tag: string) => void;
  onOpenChannel: (slug: string) => void;
  onOpenCanvas: (canvasId: string) => void;
  onPromoteToNote: (memo: Memo) => void;
  onSendToCanvas: (memo: Memo) => void;
  onUpdateSettings: (patch: Partial<Settings>) => void;
  onToast: (msg: string) => void;
}

export const StreamView: React.FC<StreamViewProps> = ({
  channel,
  channels,
  memos,
  notes,
  canvases,
  selectedDate,
  jumpTarget,
  onClearDate,
  onClearTag,
  selectedTag,
  settings,
  whisper,
  onClearFilters,
  onCreateMemo,
  onUpdateMemo,
  onDeleteMemo,
  onWikilink,
  onTag,
  onOpenChannel,
  onOpenCanvas,
  onPromoteToNote,
  onSendToCanvas,
  onUpdateSettings,
  onToast,
}) => {
  const [filterKind, setFilterKind] = React.useState<'all' | 'pinned' | 'tasks' | 'highlights' | 'voice' | 'sketch'>('all');
  const [hlTargetId, setHlTargetId] = React.useState<string | null>(null);
  const [hlQuote, setHlQuote] = React.useState('');
  const [hlNote, setHlNote] = React.useState('');
  const [hlTimestamp, setHlTimestamp] = React.useState('');
  const [hlUrl, setHlUrl] = React.useState<string | undefined>(undefined);
  const [hlIsYoutube, setHlIsYoutube] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [attachments, setAttachments] = React.useState<Attachment[]>([]);
  const [pendingAudioUrl, setPendingAudioUrl] = React.useState<string | null>(null);
  const [pendingLang, setPendingLang] = React.useState<string | null>(null);
  const [targetChannel, setTargetChannel] = React.useState<string>(channel?.id || channels[0]?.id || 'inbox');
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editBody, setEditBody] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  // Voice recording (auto-selects GPU Whisper / Cloud API / Browser Live / Offline Clip)
  const [recording, setRecording] = React.useState(false);
  const [transcribing, setTranscribing] = React.useState(false);
  const [recSeconds, setRecSeconds] = React.useState(0);
  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const browserRecRef = React.useRef<BrowserDictationController | null>(null);
  const chunksRef = React.useRef<BlobPart[]>([]);
  const timerRef = React.useRef<number | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const micSession = React.useRef(0);
  React.useEffect(() => () => {
    micSession.current++;
    if (timerRef.current) window.clearInterval(timerRef.current);
    browserRecRef.current?.stop();
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      recorder.onstop = null;
      if (recorder.state !== 'inactive') recorder.stop();
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  const activeVoiceEngine = resolveVoiceEngine(settings, whisper);

  // Autocomplete
  const [acQuery, setAcQuery] = React.useState<{ type: 'link' | 'tag'; start: number; q: string } | null>(null);
  const [acIdx, setAcIdx] = React.useState(0);

  // Lightbox
  const [lightboxUrl, setLightboxUrl] = React.useState<string | null>(null);

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const audioInputRef = React.useRef<HTMLInputElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const endRef = React.useRef<HTMLDivElement | null>(null);
  const { speakingId, speak } = useTTS();
  const lang = settings.uiLanguage || 'en';

  React.useEffect(() => {
    if (channel) setTargetChannel(channel.id);
  }, [channel?.id]);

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

  const filtered = React.useMemo(() => {
    let list = scoped;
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
  }, [scoped, filterKind, settings.streamOrder]);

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
  const targetDate = selectedDate || jumpTarget?.date;
  const dayCount = targetDate ? roomEntries.filter(m => m.date === targetDate).length : 0;
  const visibleCount = targetDate ? grouped.find(g => g.date === targetDate)?.items.length ?? 0 : 0;
  const hasTarget = visibleCount > 0;
  const showEmptyState = grouped.length === 0 && !targetDate;
  const hasOtherFilters = Boolean(selectedTag || filterKind !== 'all');
  const dateLabel = targetDate && new Date(targetDate + 'T12:00:00').toLocaleDateString(
    localeOf(lang), { day: 'numeric', month: 'long', year: 'numeric' }
  );

  React.useLayoutEffect(() => {
    if (jumpTarget && hasTarget) {
      jumpRef.current?.scrollIntoView({ block: 'start' });
    } else if (!jumpTarget && settings.streamOrder === 'chat') {
      endRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [channel?.id, settings.streamOrder, jumpTarget, hasTarget, selectedDate]);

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
    const tagMatch = before.match(/(?:^|\s)#([\w\u0400-\u04FF/-]*)$/);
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
    if ((!draft.trim() && attachments.length === 0 && !pendingAudioUrl) || submitting) return;
    setSubmitting(true);
    try {
      await onCreateMemo({
        channel: targetChannel,
        body: draft.trim(),
        date: selectedDate || undefined,
        created: selectedDate || undefined,
        attachments,
        audio: pendingAudioUrl,
        language: pendingLang,
        kind: pendingAudioUrl ? 'voice' : undefined,
      });
      setDraft('');
      setAttachments([]);
      setPendingAudioUrl(null);
      setPendingLang(null);
      setAcQuery(null);
      if (textareaRef.current) textareaRef.current.style.height = '44px';
      if (settings.streamOrder === 'chat') {
        setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 60);
      }
    } catch (err: any) {
      onToast(err.message || 'Could not save memo');
    } finally {
      setSubmitting(false);
    }
  };

  // Upload files or paste images
  const handleFiles = async (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      try {
        const uploaded = await api.uploadFile(file);
        setAttachments((prev) => [...prev, uploaded]);
        onToast(`Attached ${uploaded.name}`);
      } catch (err: any) {
        onToast(err.message || 'Upload failed');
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

  const toggleRecording = async () => {
    if (recording) {
      stopRecording();
      return;
    }

    // 1. Live Browser Dictation (zero GPU, zero Python deps)
    if (activeVoiceEngine === 'browser') {
      setRecording(true);
      setRecSeconds(0);
      timerRef.current = window.setInterval(() => setRecSeconds((s) => s + 1), 1000);
      browserRecRef.current = startBrowserDictation(settings.whisperLanguage, {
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
      onToast(`Live dictation active (${liveDictationLanguage(settings.whisperLanguage).toUpperCase()}) — speak now`);
      return;
    }

    // 2. MediaRecorder engines: local Whisper, cloud Whisper API, or offline Voice Clip
    // Refuse up front what local Whisper would reject afterwards, so no recording is lost.
    if (activeVoiceEngine === 'local' && englishOnlyConflict(settings.whisperModel, settings.whisperLanguage)) {
      onToast(englishOnlyConflictMessage(settings.whisperModel, lang));
      return;
    }
    try {
      if (activeVoiceEngine === 'local') {
        api.whisperWarm(settings.whisperModel).catch(() => {});
      }
      const session = ++micSession.current;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session !== micSession.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      const rec = new MediaRecorder(stream, { mimeType: mime });
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const blob = new Blob(chunksRef.current, { type: mime });
        if (blob.size < 400) return;

        // Offline Voice Clip mode (always works with zero STT/GPU!)
        if (activeVoiceEngine === 'record') {
          setTranscribing(true);
          try {
            const uploaded = await api.uploadFile(blob, `voice_${Date.now()}.webm`);
            setPendingAudioUrl(uploaded.url);
            onToast('Offline voice clip attached (click Drop to save)');
          } catch (err: any) {
            onToast(err.message || 'Could not save voice clip');
          } finally {
            setTranscribing(false);
          }
          return;
        }

        setTranscribing(true);
        try {
          const res =
            activeVoiceEngine === 'cloud'
              ? await api.cloudTranscribe(blob, {
                  language: settings.whisperLanguage,
                  save: settings.saveAudioClips,
                })
              : await api.whisperTranscribe(blob, {
                  language: settings.whisperLanguage,
                  model: settings.whisperModel,
                  mixed: settings.whisperMixed,
                  save: settings.saveAudioClips,
                });
          if (res.text) {
            setDraft((prev) => (prev ? `${prev.trim()} ${res.text}` : res.text));
            if (res.audioUrl) setPendingAudioUrl(res.audioUrl);
            if (res.language) setPendingLang(res.language);
            onToast(
              `Transcribed (${res.language.toUpperCase()}) in ${res.elapsed}s via ${res.model} [${res.device}]`
            );
            requestAnimationFrame(() => textareaRef.current?.focus());
          } else {
            onToast('No speech detected.');
          }
          if (res.truncated) onToast(t(lang, 'localTruncated'));
        } catch (err: any) {
          onToast(err.message || 'Transcription failed');
        } finally {
          setTranscribing(false);
        }
      };
      mediaRecorderRef.current = rec;
      rec.start(250);
      if (activeVoiceEngine === 'local') {
        limitLocalRecording(rec, () => {
          stopRecording();
          onToast(t(lang, 'localStopped'));
        });
      }
      setRecording(true);
      setRecSeconds(0);
      timerRef.current = window.setInterval(() => setRecSeconds((s) => s + 1), 1000);
    } catch (err: any) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      onToast(err.message || 'Microphone access denied');
    }
  };

  const handleAudioUpload = async (file: File) => {
    if (activeVoiceEngine === 'local' && englishOnlyConflict(settings.whisperModel, settings.whisperLanguage)) {
      onToast(englishOnlyConflictMessage(settings.whisperModel, lang));
      return;
    }
    setTranscribing(true);
    try {
      const useCloud = activeVoiceEngine === 'cloud';
      if (!useCloud && activeVoiceEngine !== 'local') {
        const uploaded = await api.uploadFile(file);
        setAttachments((prev) => [...prev, uploaded]);
        onToast('Attached audio clip offline');
        return;
      }
      const res = useCloud
        ? await api.cloudTranscribe(file, {
            language: settings.whisperLanguage,
            save: settings.saveAudioClips,
            filename: file.name,
          })
        : await api.whisperTranscribe(file, {
            language: settings.whisperLanguage,
            model: settings.whisperModel,
            mixed: settings.whisperMixed,
            save: settings.saveAudioClips,
            filename: file.name,
          });
      if (res.text) {
        setDraft((prev) => (prev ? `${prev.trim()}\n${res.text}` : res.text));
        if (res.audioUrl) setPendingAudioUrl(res.audioUrl);
        if (res.language) setPendingLang(res.language);
        onToast(`Transcribed ${file.name} (${res.language.toUpperCase()}, ${res.elapsed}s)`);
      }
      if (res.truncated) onToast(t(lang, 'localTruncated'));
    } catch (err: any) {
      onToast(err.message || 'Audio transcription failed');
    } finally {
      setTranscribing(false);
    }
  };

  const cycleLang = () => {
    const order = quickLanguages(settings.whisperLanguage, lang);
    const next = order[(order.indexOf(settings.whisperLanguage) + 1) % order.length];
    onUpdateSettings({ whisperLanguage: next });
  };

  const channelMap = React.useMemo(
    () => Object.fromEntries(channels.map((c) => [c.id, c])),
    [channels]
  );

  const pinnedCount = scoped.filter(m => m.pinned).length;

  return (
    <div className="stream-wrap">
      {/* Sub-bar with filter pills */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 24px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--theme-rail, rgba(17,20,28,0.45))',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {(['all', 'pinned', 'tasks', 'highlights', 'voice', 'sketch'] as const).map((k) => (
            <button
              key={k}
              type="button"
              className={`pill-tab ${filterKind === k ? 'active' : ''}`}
              onClick={() => setFilterKind(k)}
            >
              {k === 'all' && `${t(lang, 'all')} (${scoped.length})`}
              {k === 'pinned' && (
                <>
                  <Pin size={12} /> {t(lang, 'pinned')}{pinnedCount ? ` (${pinnedCount})` : ''}
                </>
              )}
              {k === 'tasks' && (
                <>
                  <CheckSquare size={12} /> {t(lang, 'tasks')}
                </>
              )}
              {k === 'highlights' && (
                <>
                  <Highlighter size={12} /> {t(lang, 'highlights')}
                </>
              )}
              {k === 'voice' && (
                <>
                  <Mic size={12} /> {t(lang, 'voice')}
                </>
              )}
              {k === 'sketch' && (
                <>
                  <Network size={12} /> {t(lang, 'visual')}
                </>
              )}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {selectedTag && (
            <button type="button" className="tag-chip active" onClick={onClearTag}>
              #{selectedTag} ×
            </button>
          )}
        </div>
      </div>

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
      <div className="stream-scroll">
        <div className="stream-inner">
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
                  {formatDateHeading(group.date, localeOf(lang), t(lang, 'today'), t(lang, 'yesterday'))}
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
                      className={`memo-card ${memo.pinned ? 'pinned' : ''}`}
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
                            <Pin size={10} /> pinned
                          </span>
                        )}
                        {memo.audio && (
                          <span className="memo-badge voice">
                            <Mic size={10} /> voice{memo.language ? ` · ${memo.language.toUpperCase()}` : ''}
                          </span>
                        )}
                        {memo.canvasRef && (
                          <span className="memo-badge sketch">
                            <Network size={10} /> canvas
                          </span>
                        )}
                        {memo.offline && (
                          <span className="memo-badge offline">
                            offline · queued
                          </span>
                        )}

                        <div className={`memo-actions ${isSpeaking ? 'force' : ''}`}>
                          {settings.ttsEnabled !== false && (
                            <button
                              type="button"
                              className={`memo-act-btn ${isSpeaking ? 'speaking' : ''}`}
                              title={isSpeaking ? t(lang, 'stopReading') : t(lang, 'readAloud')}
                              onClick={() => speak(memo.id, memo.body, { rate: settings.ttsRate, voiceName: settings.ttsVoice })}
                            >
                              {isSpeaking ? <VolumeX size={13.5} /> : <Volume2 size={13.5} />}
                            </button>
                          )}
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={memo.pinned ? t(lang, 'unpin') : t(lang, 'pin')}
                            onClick={() => onUpdateMemo(memo.id, { pinned: !memo.pinned })}
                          >
                            <Pin size={13.5} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'addHighlightTip')}
                            onClick={() => {
                              const sel = window.getSelection()?.toString().trim() || '';
                              const firstUrl = memo.urls?.[0];
                              setHlTargetId(memo.id);
                              setHlQuote(sel);
                              setHlNote('');
                              setHlTimestamp('');
                              setHlUrl(firstUrl);
                              setHlIsYoutube(firstUrl ? detectLinkMeta(firstUrl).provider === 'youtube' : false);
                            }}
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
                            onClick={async () => {
                              try {
                                const res = await api.shareExport({
                                  title: `entry-${memo.date}`,
                                  memos: [memo.id],
                                  includeAttachments: true,
                                });
                                triggerDownload(res.filename, res.pack);
                                onToast(`Downloaded ${res.filename}`);
                              } catch (err: any) {
                                onToast(err.message);
                              }
                            }}
                          >
                            <Share2 size={13} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'edit')}
                            onClick={() => {
                              setEditingId(memo.id);
                              setEditBody(memo.body);
                            }}
                          >
                            <Edit3 size={13.5} />
                          </button>
                          <button
                            type="button"
                            className="memo-act-btn"
                            title={t(lang, 'delete')}
                            onClick={async () => {
                              const ok = await appConfirm({
                                title: t(lang, 'delete'),
                                message: t(lang, 'confirmDeleteMemo'),
                                confirmText: t(lang, 'delete'),
                                cancelText: t(lang, 'cancel'),
                                danger: true,
                              });
                              if (ok) onDeleteMemo(memo.id);
                            }}
                          >
                            <Trash2 size={13.5} />
                          </button>
                        </div>
                      </div>

                      {isEditing ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <textarea
                            className="field-textarea"
                            rows={Math.min(10, Math.max(3, editBody.split('\n').length + 1))}
                            value={editBody}
                            onChange={(e) => setEditBody(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                onUpdateMemo(memo.id, { body: editBody }).then(() => setEditingId(null));
                              }
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            autoFocus
                          />
                          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                            <button type="button" className="btn btn-ghost" onClick={() => setEditingId(null)}>
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() =>
                                onUpdateMemo(memo.id, { body: editBody }).then(() => setEditingId(null))
                              }
                            >
                              <Check size={13} /> Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <MarkdownView
                            text={memo.body}
                            onWikilink={onWikilink}
                            onTag={onTag}
                            onChannel={onOpenChannel}
                            onToggleTask={(lineIdx) => {
                              const nextBody = toggleTaskLine(memo.body, lineIdx);
                              onUpdateMemo(memo.id, { body: nextBody });
                            }}
                          />

                          {memo.audio && (
                            <div className="audio-pill">
                              <audio controls src={memo.audio} preload="metadata" />
                            </div>
                          )}

                          {memo.canvasRef && (
                            <button
                              type="button"
                              className="canvas-ref-card"
                              onClick={() => onOpenCanvas(memo.canvasRef!)}
                            >
                              <Network size={13} />
                              Open Canvas: {linkedCanvas?.title || memo.canvasRef}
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
                                        onUpdateMemo(memo.id, { highlights: next });
                                        onToast(t(lang, 'highlightSaved'));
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
                                      onToast('Link previews & thumbnails enabled (can be turned off in Settings)');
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
                                <label className="hl-field-lbl">Quote / sentence (optional)</label>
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
                                <label className="hl-field-lbl">Your note / thoughts</label>
                                <textarea
                                  rows={3}
                                  className="field-textarea"
                                  placeholder={t(lang, 'highlightNotePh')}
                                  value={hlNote}
                                  onChange={(e) => setHlNote(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') setHlTargetId(null);
                                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && (hlQuote.trim() || hlNote.trim())) {
                                      const hl = {
                                        id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                        quote: hlQuote.trim(),
                                        note: hlNote.trim() || undefined,
                                        timestamp: hlTimestamp.trim() || undefined,
                                        url: hlUrl,
                                      };
                                      onUpdateMemo(memo.id, { highlights: [...(memo.highlights || []), hl] });
                                      setHlTargetId(null);
                                      onToast(t(lang, 'highlightSaved'));
                                    }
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
                                  Enter = new line · Ctrl+Enter = save
                                </span>
                                <button type="button" className="btn btn-ghost" style={{ height: 30 }} onClick={() => setHlTargetId(null)}>
                                  {t(lang, 'cancel')}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-primary"
                                  style={{ height: 30 }}
                                  disabled={!hlQuote.trim() && !hlNote.trim()}
                                  onClick={() => {
                                    const hl = {
                                      id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                      quote: hlQuote.trim(),
                                      note: hlNote.trim() || undefined,
                                      timestamp: hlTimestamp.trim() || undefined,
                                      url: hlUrl,
                                    };
                                    onUpdateMemo(memo.id, { highlights: [...(memo.highlights || []), hl] });
                                    setHlTargetId(null);
                                    onToast(t(lang, 'highlightSaved'));
                                  }}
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
                              onUpdateMemo(memo.id, { highlights: next });
                              onToast(t(lang, 'highlightSaved'));
                            }}
                            onDelete={(hlId) => {
                              const next = (memo.highlights || []).filter((h) => h.id !== hlId);
                              onUpdateMemo(memo.id, { highlights: next });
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
                    {it.kind}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Pending attachments / voice chip */}
          {(attachments.length > 0 || pendingAudioUrl) && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {pendingAudioUrl && (
                <span className="memo-badge voice" style={{ gap: 6, padding: '3px 8px' }}>
                  <Mic size={11} /> Voice clip attached ({(pendingLang || 'auto').toUpperCase()})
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

          <textarea
            ref={textareaRef}
            className="composer-textarea"
            placeholder={
              recording
                ? `${t(lang, 'listening')} (${recSeconds}s)`
                : `${t(lang, 'composerPh')} #${channelMap[targetChannel]?.name || targetChannel}… (${t(lang, 'composerHint')})`
            }
            value={draft}
            onPaste={handlePaste}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = '44px';
              e.target.style.height = `${Math.min(220, e.target.scrollHeight)}px`;
              checkAutocomplete(e.target.value, e.target.selectionStart);
            }}
            onKeyDown={(e) => {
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
                className={`comp-btn ${recording ? 'recording' : ''} ${transcribing ? 'busy' : ''}`}
                title={`${t(lang, 'voiceEngine')} · ${voiceEngineBadge(activeVoiceEngine, whisper, lang)} (${t(lang, 'tipSettings')})`}
                onClick={toggleRecording}
                disabled={transcribing}
              >
                {transcribing ? (
                  <>
                    <Loader2 size={13.5} className="spin" /> {t(lang, 'processing')}
                  </>
                ) : recording ? (
                  <>
                    <Square size={12} fill="currentColor" /> {recSeconds}s
                  </>
                ) : (
                  <>
                    <Mic size={14} /> {activeVoiceEngine === 'record' ? t(lang, 'recordClip') : t(lang, 'voiceBtn')}
                  </>
                )}
              </button>

              <button
                type="button"
                className="lang-chip"
                title={`${t(lang, 'tipDictation')}: ${settings.whisperLanguage === 'auto' ? t(lang, 'langAuto') : languageName(settings.whisperLanguage, lang)}`}
                onClick={cycleLang}
              >
                <Languages size={11} style={{ marginRight: 3, verticalAlign: -1 }} />
                {settings.whisperLanguage.toUpperCase()}
              </button>

              <button
                type="button"
                className="comp-btn"
                title={t(lang, 'audioToText')}
                onClick={() => audioInputRef.current?.click()}
              >
                {t(lang, 'audioToText')}
              </button>

              <button
                type="button"
                className="comp-btn"
                title={t(lang, 'tipAttach')}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={14} />
              </button>

              <button
                type="button"
                className="comp-btn"
                title={t(lang, 'tipChecklist')}
                onClick={() => {
                  setDraft((p) => (p ? `${p}\n- [ ] ` : '- [ ] '));
                  textareaRef.current?.focus();
                }}
              >
                <CheckSquare size={14} />
              </button>

              <button
                type="button"
                className="comp-btn"
                title={t(lang, 'chatOrderTip')}
                onClick={() =>
                  onUpdateSettings({ streamOrder: settings.streamOrder === 'chat' ? 'feed' : 'chat' })
                }
              >
                <ArrowDownUp size={13} />
                {settings.streamOrder === 'chat' ? t(lang, 'chatOrderDown') : t(lang, 'chatOrderUp')}
              </button>

              {!channel && (
                <select
                  className="lang-chip"
                  style={{ maxWidth: 135 }}
                  value={targetChannel}
                  onChange={(e) => setTargetChannel(e.target.value)}
                >
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {t(lang, 'enterHint')}
              </span>
              <button
                type="button"
                className="btn btn-primary"
                style={{ height: 30, padding: '0 12px' }}
                disabled={submitting || (!draft.trim() && attachments.length === 0 && !pendingAudioUrl)}
                onClick={handleSubmit}
              >
                <Send size={13} /> {t(lang, 'drop')}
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
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleAudioUpload(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {lightboxUrl && (
        <div className="modal-backdrop" onClick={() => setLightboxUrl(null)}>
          <img
            src={lightboxUrl}
            alt="Preview"
            style={{ maxWidth: '92vw', maxHeight: '88vh', borderRadius: 12, boxShadow: 'var(--shadow-lg)' }}
          />
        </div>
      )}
    </div>
  );
};
