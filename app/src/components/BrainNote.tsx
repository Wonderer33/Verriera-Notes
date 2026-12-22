import React from 'react';
import { ArrowLeft, BookOpen, Eye, MoreHorizontal, Pencil, Printer, Share2, Trash2, Volume2, VolumeX } from 'lucide-react';
import type { Channel, Note, Settings } from '../types';
import { api } from '../api';
import { appConfirm } from './AppDialog';
import { EntryContextMenu, type MenuEntry } from './EntryContextMenu';
import { MarkdownView } from './MarkdownView';
import { downloadSharePack } from './SharePackModal';
import { t } from '../lib/i18n';
import { useTTS } from '../lib/tts';

type Draft = { title: string; body: string; channel: string; base: string };

interface BrainNoteProps {
  /** Null writes a new note. */
  note: Note | null;
  raw?: Note;
  channels: Channel[];
  settings: Settings;
  scopeId: string;
  /** Saves waiting changes now. Used before something else changes the note. */
  flushRef: React.MutableRefObject<(() => Promise<void>) | null>;
  onBack: () => void;
  onChanged: () => Promise<void>;
  onCreated: (id: string) => void;
  onWikilink: (target: string) => void;
  onTag: (tag: string) => void;
  onOpenChannel: (slug: string) => void;
  onToast: (msg: string) => void;
  children?: React.ReactNode;
}

// One save at a time and in order, also when the editor closes while an earlier save is on its way.
let queue: Promise<unknown> = Promise.resolve();
const inOrder = <T,>(job: () => Promise<T>): Promise<T> => {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
};

const readDraft = (key: string): Draft | null => {
  try {
    const d = JSON.parse(localStorage.getItem(key) || 'null');
    return d && typeof d.body === 'string' && typeof d.title === 'string' ? d : null;
  } catch { return null; }
};
const writeDraft = (key: string, draft: Draft | null) => {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch { /* the note still saves on its own */ }
};

/** Reads and writes one note. Give it a key per note: closing it saves what is waiting. */
export const BrainNote: React.FC<BrainNoteProps> = ({
  note, raw, channels, settings, scopeId, flushRef, onBack, onChanged, onCreated, onWikilink, onTag, onOpenChannel, onToast, children,
}) => {
  const lang = settings.uiLanguage || 'en';
  const draftKey = `verriera.noteDraft:${scopeId}:${note?.id || 'new'}`;
  const [start] = React.useState(() => readDraft(draftKey));
  const [title, setTitle] = React.useState(start?.title ?? note?.title ?? '');
  const [body, setBody] = React.useState(start?.body ?? note?.body ?? '');
  const [channel, setChannel] = React.useState(start?.channel || note?.channel || channels[0]?.id || 'ideas');
  const [state, setState] = React.useState<'saved' | 'waiting' | 'failed'>(start ? 'waiting' : 'saved');
  const [reading, setReading] = React.useState(!start && !!note?.body.trim());
  const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null);
  const { speakingId, speak } = useTTS();

  // What is on screen now, for saves that finish later or run after closing.
  const live = React.useRef({ title, body, channel, note, raw, dirty: !!start, gone: false,
    /** A draft from an older version of the note waits for the user to press Save or go on writing. */
    hold: !!start && !!note && start.base !== note.updated });
  Object.assign(live.current, { title, body, channel, note, raw });

  const save = React.useCallback(async () => {
    const now = live.current;
    if (!now.dirty || now.gone) return;
    const sent = { title: now.title, body: now.body, channel: now.channel };
    if (!now.note && !sent.title.trim() && !sent.body.trim()) {
      writeDraft(draftKey, null);
      now.dirty = false;
      return;
    }
    const { note: before, raw: source } = now;
    const heading = sent.body.trim().split('\n')[0].replace(/^#+\s*|[*_`[\]]+/g, '').trim().slice(0, 60);
    now.dirty = false;
    now.hold = false;
    try {
      const res = await inOrder(() => api.saveNote(before?.id || null, {
        // An untouched starter text is stored in its original language.
        title: source && sent.title === before?.title ? source.title : sent.title.trim() || heading || t(lang, 'newConcept'),
        body: source && sent.body === before?.body ? source.body : sent.body,
        channel: sent.channel,
      }));
      if (!now.dirty) { writeDraft(draftKey, null); setState('saved'); }
      await onChanged().catch(() => {});
      if (!before && !now.gone) { now.gone = true; writeDraft(draftKey, null); onCreated(res.note.id); }
    } catch (err: any) {
      now.dirty = true;
      writeDraft(draftKey, { ...sent, base: before?.updated || '' });
      setState('failed');
      onToast(t(lang, 'brainSaveFailed'));
    }
  }, [draftKey, lang, onChanged, onCreated, onToast]);
  const saveRef = React.useRef(save);
  saveRef.current = save;

  React.useEffect(() => {
    flushRef.current = async () => { if (!live.current.hold) await saveRef.current(); };
    const mine = flushRef.current;
    if (live.current.hold) onToast(t(lang, 'brainDraftBack'));
    return () => {
      if (flushRef.current === mine) flushRef.current = null;
      // Closing: a note that was never saved is created without opening it.
      const now = live.current;
      if (!now.note && now.dirty) {
        writeDraft(draftKey, null);
        void saveRef.current();
        now.gone = true;
      } else if (!now.hold) void saveRef.current();
    };
  }, []);

  const change = (patch: Partial<{ title: string; body: string; channel: string }>) => {
    const next = { title, body, channel, ...patch };
    if (patch.title !== undefined) setTitle(patch.title);
    if (patch.body !== undefined) setBody(patch.body);
    if (patch.channel !== undefined) setChannel(patch.channel);
    live.current.dirty = true;
    live.current.hold = false;
    setState('waiting');
    writeDraft(draftKey, { ...next, base: note?.updated || '' });
  };

  // An existing note saves itself shortly after the last change.
  React.useEffect(() => {
    if (!note || state !== 'waiting' || live.current.hold) return;
    const timer = window.setTimeout(() => void saveRef.current(), 1200);
    return () => window.clearTimeout(timer);
  }, [title, body, channel, state, note]);

  // The note changed elsewhere, or the language did, and nothing here is waiting.
  React.useEffect(() => {
    if (!note || live.current.dirty) return;
    if (note.title.trim() !== title.trim()) setTitle(note.title);
    if (note.body.trim() !== body.trim()) setBody(note.body);
    if (note.channel !== channel) setChannel(note.channel);
  }, [note]);

  const remove = async () => {
    if (!note) return;
    const ok = await appConfirm({
      context: <><BookOpen size={16} aria-hidden />{t(lang, 'brain')}</>,
      title: t(lang, 'deleteNamed').replace('{name}', () => note.title),
      message: t(lang, 'brainDeleteImpact'),
      confirmText: t(lang, 'delete'),
      cancelText: t(lang, 'cancel'),
      danger: true,
    });
    if (!ok) return;
    live.current.gone = true;
    try {
      await inOrder(() => api.deleteNote(note.id));
      writeDraft(draftKey, null);
      onBack();
      await onChanged();
    } catch (err: any) {
      live.current.gone = false;
      onToast(err.message);
    }
  };

  const share = async () => {
    if (!note) return;
    try {
      await saveRef.current();
      const res = await api.shareExport({ title: note.title, notes: [note.id] });
      if (await downloadSharePack(res, lang)) onToast(`Downloaded ${res.filename}`);
    } catch (err: any) { onToast(err.message); }
  };

  const talking = speakingId === 'note_studio';
  const items: MenuEntry[] = [
    { key: 'read', label: t(lang, 'readAloud'), icon: talking ? <VolumeX size={14} /> : <Volume2 size={14} />, run: () => speak('note_studio', body, { rate: settings.ttsRate, voiceName: settings.ttsVoice }) },
    { key: 'print', label: t(lang, 'printNote'), icon: <Printer size={14} />, run: () => { setReading(true); window.setTimeout(() => window.print(), 80); } },
    ...(note ? [
      { key: 'share', label: t(lang, 'shareBtn'), icon: <Share2 size={14} />, run: () => void share() },
      'sep' as const,
      { key: 'delete', label: t(lang, 'delete'), icon: <Trash2 size={14} />, danger: true, run: () => void remove() },
    ] : []),
  ];

  return (
    <>
      <div className="brain-head">
        <button type="button" className="icon-btn" title={t(lang, 'brainBack')} aria-label={t(lang, 'brainBack')} onClick={onBack}><ArrowLeft size={15} /></button>
        <span className="brain-kind">{t(lang, note ? 'brainNote' : 'newNote')}</span>
        <span className="brain-state" role="status">
          {state === 'saved' ? (note ? t(lang, 'saved') : '') : state === 'failed' ? t(lang, 'brainNotSaved') : note ? '…' : ''}
        </span>
        {(!note || state === 'failed' || (start && state === 'waiting')) && (
          <button type="button" className="btn btn-primary brain-small" onClick={() => void save()}>{t(lang, 'save')}</button>
        )}
        {body.trim() && (
          <button type="button" className="icon-btn" title={t(lang, reading ? 'brainEdit' : 'brainRead')} aria-label={t(lang, reading ? 'brainEdit' : 'brainRead')} onClick={() => setReading((r) => !r)}>
            {reading ? <Pencil size={14} /> : <Eye size={14} />}
          </button>
        )}
        <button type="button" className={`icon-btn ${talking ? 'active' : ''}`} title={t(lang, 'brainMore')} aria-label={t(lang, 'brainMore')} aria-haspopup="menu"
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 190, y: r.bottom + 4 }); }}>
          <MoreHorizontal size={15} />
        </button>
      </div>
      <div className="brain-title">
        <input className="brain-title-input" placeholder={t(lang, 'noteTitlePh')} aria-label={t(lang, 'noteTitlePh')} value={title} autoFocus={!note}
          onChange={(e) => change({ title: e.target.value })} />
        <select className="todo-pick" aria-label={t(lang, 'assignChannel')} value={channel} onChange={(e) => change({ channel: e.target.value })}>
          {channels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
      </div>
      {reading ? (
        <div className="note-preview">
          <MarkdownView text={body} onWikilink={onWikilink} onTag={onTag} onChannel={onOpenChannel} />
        </div>
      ) : (
        <textarea className="note-editor-area" placeholder={t(lang, 'brainNotePh')} aria-label={t(lang, 'brainNotePh')} value={body}
          onChange={(e) => change({ body: e.target.value })}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); }
          }} />
      )}
      {children}
      {menu && <EntryContextMenu x={menu.x} y={menu.y} items={items} label={t(lang, 'brainMore')} backLabel={t(lang, 'brainBack')} onClose={() => setMenu(null)} />}
    </>
  );
};
