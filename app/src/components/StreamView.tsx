import React from 'react';
import {
  ArrowDownUp,
  Check,
  CheckSquare,
  Edit3,
  ExternalLink,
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
import { resolveVoiceEngine, startBrowserDictation, voiceEngineBadge, type BrowserDictationController } from '../lib/voice';
import { localeOf, t } from '../lib/i18n';
import { HighlightList, RichLinkCard } from './RichLinkCard';
import { triggerDownload } from './SharePackModal';

interface StreamViewProps {
  channel: Channel | null; // null = All channels
  channels: Channel[];
  memos: Memo[];
  notes: Note[];
  canvases: CanvasSummary[];
  selectedDate: string | null;
  selectedTag: string | null;
  settings: Settings;
  whisper: WhisperStatus;
  onClearFilters: () => void;
  onCreateMemo: (payload: Partial<Memo> & { body: string }) => Promise<void>;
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

  // Filter memos
  const filtered = React.useMemo(() => {
    let list = memos;
    if (channel) list = list.filter((m) => m.channel === channel.id);
    if (selectedDate) list = list.filter((m) => m.date === selectedDate);
    if (selectedTag) {
      const low = selectedTag.toLowerCase();
      list = list.filter((m) => m.tags.some((t) => t.toLowerCase() === low || t.toLowerCase().startsWith(low + '/')));
    }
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
  }, [memos, channel, selectedDate, selectedTag, filterKind, settings.streamOrder]);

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

  // Scroll to bottom when switching channels in chat mode
  React.useEffect(() => {
    if (settings.streamOrder === 'chat') {
      endRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [channel?.id, settings.streamOrder]);

  // Autocomplete candidates
  const acItems = React.useMemo(() => {
    if (!acQuery) return [];
    const q = acQuery.q.toLowerCase();
    if (acQuery.type === 'link') {
      const all = [
        ...notes.map((n) => ({ label: n.title, value: n.title, kind: 'note' })),
        ...canvases.map((c) => ({ label: c.title, value: c.title, kind: 'canvas' })),
        ...channels.map((c) => ({ label: `#${c.name}`, value: c.id, kind: 'channel' })),
      ];
      return all.filter((x) => x.label.toLowerCase().includes(q)).slice(0, 8);
    }
    const tags = Array.from(new Set(memos.flatMap((m) => m.tags))).sort();
    return tags
      .filter((t) => t.toLowerCase().includes(q))
      .slice(0, 8)
      .map((t) => ({ label: `#${t}`, value: t, kind: 'tag' }));
  }, [acQuery, notes, canvases, channels, memos]);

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
          setPendingLang(settings.whisperLanguage === 'bg' ? 'bg' : 'en');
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
      onToast(`Live dictation active (${settings.whisperLanguage === 'bg' ? 'BG' : 'EN'}) — speak now`);
      return;
    }

    // 2. MediaRecorder engines: local Whisper, cloud Whisper API, or offline Voice Clip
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
        } catch (err: any) {
          onToast(err.message || 'Transcription failed');
        } finally {
          setTranscribing(false);
        }
      };
      mediaRecorderRef.current = rec;
      rec.start(250);
      setRecording(true);
      setRecSeconds(0);
      timerRef.current = window.setInterval(() => setRecSeconds((s) => s + 1), 1000);
    } catch (err: any) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      onToast(err.message || 'Microphone access denied');
    }
  };

  const handleAudioUpload = async (file: File) => {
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
    } catch (err: any) {
      onToast(err.message || 'Audio transcription failed');
    } finally {
      setTranscribing(false);
    }
  };

  const cycleLang = () => {
    const order: ('auto' | 'en' | 'bg')[] = ['auto', 'en', 'bg'];
    const next = order[(order.indexOf(settings.whisperLanguage) + 1) % order.length];
    onUpdateSettings({ whisperLanguage: next });
  };

  const channelMap = React.useMemo(
    () => Object.fromEntries(channels.map((c) => [c.id, c])),
    [channels]
  );

  const activeFilterBar = selectedDate || selectedTag;
  const pinnedCount = memos.filter((m) => (!channel || m.channel === channel.id) && m.pinned).length;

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
          background: 'rgba(17,20,28,0.45)',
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
              {k === 'all' && `${t(lang, 'all')} (${filtered.length})`}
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
          {activeFilterBar && (
            <button type="button" className="tag-chip active" onClick={onClearFilters}>
              {selectedDate ? `${selectedDate}` : `#${selectedTag}`} ×
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Timeline */}
      <div className="stream-scroll">
        <div className="stream-inner">
          {grouped.length === 0 ? (
            <div className="empty-state">
              <Sparkles size={26} style={{ opacity: 0.45 }} />
              <div style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>
                {t(lang, 'emptyTitle')}
              </div>
              <div style={{ fontSize: 12.5 }}>{t(lang, 'emptyDesc')}</div>
            </div>
          ) : (
            grouped.map((group) => (
              <React.Fragment key={group.date}>
                <div className="date-divider">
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
                              setHlTargetId(memo.id);
                              setHlQuote(sel);
                              setHlNote('');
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
                                let host = u;
                                try {
                                  host = new URL(u).hostname;
                                } catch {}
                                return (
                                  <a key={u} href={u} target="_blank" rel="noreferrer" className="url-card">
                                    <ExternalLink size={13} style={{ flexShrink: 0 }} />
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      <strong style={{ color: 'var(--text-primary)', marginRight: 6 }}>{host}</strong>
                                      {u}
                                    </span>
                                  </a>
                                );
                              })}
                            </div>
                          )}

                          {hlTargetId === memo.id && (
                            <div className="hl-editor" style={{ marginTop: 8 }}>
                              <textarea
                                autoFocus
                                rows={2}
                                className="field-textarea"
                                placeholder={t(lang, 'highlightQuotePh')}
                                value={hlQuote}
                                onChange={(e) => setHlQuote(e.target.value)}
                              />
                              <div className="hl-editor-row">
                                <input
                                  className="field-input"
                                  style={{ flex: 1, fontSize: 12.5 }}
                                  placeholder={t(lang, 'whyResonatedPh')}
                                  value={hlNote}
                                  onChange={(e) => setHlNote(e.target.value)}
                                />
                                <button type="button" className="btn btn-ghost" style={{ height: 30 }} onClick={() => setHlTargetId(null)}>
                                  {t(lang, 'cancel')}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-primary"
                                  style={{ height: 30 }}
                                  disabled={!hlQuote.trim()}
                                  onClick={() => {
                                    const hl = {
                                      id: `hl_${Date.now()}`,
                                      quote: hlQuote.trim(),
                                      note: hlNote.trim() || undefined,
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
            ))
          )}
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
                title={`Active voice mode: ${voiceEngineBadge(activeVoiceEngine, whisper)} (change in Settings)`}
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
                title="Whisper dictation language (click to cycle Auto EN/BG -> EN -> BG)"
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
                title="Attach image or file"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={14} />
              </button>

              <button
                type="button"
                className="comp-btn"
                title="Insert checklist item"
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
