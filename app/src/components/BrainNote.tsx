import React from 'react';
import { ArrowLeft, BookOpen, Eye, MoreHorizontal, Pencil, Printer, Share2, Trash2, Volume2, VolumeX } from 'lucide-react';
import type { Channel, Note, Settings } from '../types';
import { api } from '../api';
import { appConfirm } from './AppDialog';
import { EntryContextMenu, type MenuEntry } from './EntryContextMenu';
import { MarkdownView } from './MarkdownView';
import { downloadSharePack } from './SharePackModal';
import { MicButton } from './MicButton';
import { SaveConflict } from './SaveConflict';
import { noteBase, saveNoteEdit, type NoteBase } from '../lib/noteSaves';
import { t } from '../lib/i18n';
import { useTTS } from '../lib/tts';
import { keyLetter } from '../lib/keys';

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

const isNewer = (a: string, b: string) => Date.parse(a) > Date.parse(b);
/** What to open: a draft kept on this device, and the saved note when that changed after the draft was written. */
const openDraft = (key: string, note: Note | null, raw?: Note): { draft: Draft | null; conflict: Note | null } => {
  const draft = readDraft(key);
  if (!draft || !note || (draft.base && !isNewer(note.updated, draft.base))) return { draft, conflict: null };
  if (draft.title.trim() === note.title.trim() && draft.body.trim() === note.body.trim() && draft.channel === note.channel) {
    writeDraft(key, null);
    return { draft: null, conflict: null };
  }
  return { draft, conflict: raw || note };
};

/** Reads and writes one note. Give it a key per note: closing it saves what is waiting. */
export const BrainNote: React.FC<BrainNoteProps> = ({
  note, raw, channels, settings, scopeId, flushRef, onBack, onChanged, onCreated, onWikilink, onTag, onOpenChannel, onToast, children,
}) => {
  const lang = settings.uiLanguage || 'en';
  const draftKey = `verriera.noteDraft:${scopeId}:${note?.id || 'new'}`;
  const [{ draft: start, conflict: startConflict }] = React.useState(() => openDraft(draftKey, note, raw));
  const [title, setTitle] = React.useState(start?.title ?? note?.title ?? '');
  const [body, setBody] = React.useState(start?.body ?? note?.body ?? '');
  const [channel, setChannel] = React.useState(start?.channel || note?.channel || (channels.find((c) => !c.archived) || channels[0])?.id || 'ideas');
  const [state, setState] = React.useState<'saved' | 'waiting' | 'failed'>(startConflict ? 'failed' : start ? 'waiting' : 'saved');
  // The other device's version, while the user has to choose. Nothing is saved until then.
  const [conflict, setConflict] = React.useState<Note | null>(startConflict);
  const [choosing, setChoosing] = React.useState(false);
  const [reading, setReading] = React.useState(!start && !!note?.body.trim());
  const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null);
  const bodyRef = React.useRef<HTMLTextAreaElement | null>(null);
  const { speakingId, speak } = useTTS();

  // What is on screen now, for saves that finish later or run after closing.
  const live = React.useRef({ title, body, channel, note, dirty: !!start, gone: false, closed: false, saving: 0, conflict: startConflict });
  Object.assign(live.current, { title, body, channel, note });
  // The version the text on screen started from. Each save sends it, so another device's edit is never silently replaced.
  const baseRef = React.useRef<NoteBase | null>(null);
  if (!baseRef.current && note) {
    baseRef.current = noteBase(raw || note, note);
    if (start?.base) baseRef.current.updated = start.base;
  }
  const keepDraft = (key = draftKey) => {
    const { title, body, channel } = live.current;
    writeDraft(key, { title, body, channel, base: baseRef.current?.updated || '' });
  };

  const save = React.useCallback(async () => {
    const now = live.current;
    if (!now.dirty || now.gone || now.conflict) return;
    const sent = { title: now.title, body: now.body, channel: now.channel };
    if (!now.note && !sent.title.trim() && !sent.body.trim()) {
      writeDraft(draftKey, null);
      now.dirty = false;
      return;
    }
    const before = now.note;
    const heading = sent.body.trim().split('\n')[0].replace(/^#+\s*|[*_`[\]]+/g, '').trim().slice(0, 60);
    now.dirty = false;
    now.saving++;
    try {
      const res = await inOrder(async () => {
        if (now.conflict) return null;
        const base = baseRef.current;
        // An untouched starter text is stored in its original language.
        const title = base && sent.title === base.shownTitle ? sent.title : sent.title.trim() || heading || t(lang, 'newConcept');
        const done = await saveNoteEdit(base, { ...sent, title }, api.saveNote);
        if ('conflict' in done) now.conflict = done.conflict;
        else baseRef.current = noteBase(done.note, sent);
        return done;
      }).finally(() => { now.saving--; });
      if (!res || 'conflict' in res) {
        // The text stays in the draft, also when the note was closed meanwhile.
        now.dirty = true;
        setConflict(now.conflict);
        setState('failed');
        if (res && now.closed) onToast(`${sent.title}: ${t(lang, 'noteConflict')}`);
        // Loads the other version, so opening the note again asks at once.
        if (res) await onChanged().catch(() => {});
        return;
      }
      if (!now.dirty) { writeDraft(draftKey, null); setState('saved'); }
      else if (before && !now.closed) keepDraft();
      await onChanged().catch(() => {});
      if (!before && !now.gone) {
        now.gone = true;
        writeDraft(draftKey, null);
        // Text typed while the new note was being created goes on in it.
        if (now.dirty) keepDraft(draftKey.replace(/new$/, res.note.id));
        onCreated(res.note.id);
      }
    } catch (err: any) {
      now.dirty = true;
      keepDraft();
      setState('failed');
      onToast(t(lang, 'brainSaveFailed'));
    }
  }, [draftKey, lang, onChanged, onCreated, onToast]);
  const saveRef = React.useRef(save);
  saveRef.current = save;

  React.useEffect(() => {
    flushRef.current = () => saveRef.current();
    const mine = flushRef.current;
    live.current.closed = false;
    return () => {
      if (flushRef.current === mine) flushRef.current = null;
      // Closing: a note that was never saved is created without opening it.
      const now = live.current;
      now.closed = true;
      if (!now.note && now.dirty) {
        writeDraft(draftKey, null);
        void saveRef.current();
        now.gone = true;
      } else void saveRef.current();
    };
  }, []);

  const change = (patch: Partial<{ title: string; body: string; channel: string }>) => {
    if (patch.title !== undefined) setTitle(patch.title);
    if (patch.body !== undefined) setBody(patch.body);
    if (patch.channel !== undefined) setChannel(patch.channel);
    Object.assign(live.current, patch, { dirty: true });
    setState(live.current.conflict ? 'failed' : 'waiting');
    keepDraft();
  };

  // An existing note saves itself shortly after the last change.
  React.useEffect(() => {
    if (!note || state !== 'waiting' || conflict) return;
    const timer = window.setTimeout(() => void saveRef.current(), 1200);
    return () => window.clearTimeout(timer);
  }, [title, body, channel, state, note, conflict]);

  // The note changed elsewhere, or the language did, and nothing here is waiting.
  React.useEffect(() => {
    if (!note || live.current.dirty || live.current.saving) return;
    // A list that was requested before the last save still has the older text.
    if (baseRef.current && isNewer(baseRef.current.updated, note.updated)) return;
    baseRef.current = noteBase(raw || note, note);
    if (note.title.trim() !== title.trim()) setTitle(note.title);
    if (note.body.trim() !== body.trim()) setBody(note.body);
    if (note.channel !== channel) setChannel(note.channel);
  }, [note]);

  const settle = () => { live.current.conflict = null; setConflict(null); };

  const keepMine = async () => {
    if (!conflict || !baseRef.current) return;
    baseRef.current = { ...baseRef.current, updated: conflict.updated, unconfirmed: [] };
    settle();
    live.current.dirty = true;
    setState('waiting');
    await save();
  };

  const keepOther = async () => {
    if (!conflict) return;
    const other = { title: conflict.title, body: conflict.body, channel: conflict.channel };
    baseRef.current = noteBase(conflict);
    Object.assign(live.current, other, { dirty: false });
    setTitle(other.title);
    setBody(other.body);
    setChannel(other.channel);
    settle();
    setState('saved');
    writeDraft(draftKey, null);
    await onChanged().catch(() => {});
  };

  const keepBoth = async () => {
    const mine = { ...live.current };
    await inOrder(() => api.saveNote(null, {
      title: t(lang, 'noteMyCopy').replace('{title}', () => mine.title.trim() || t(lang, 'newConcept')), body: mine.body, channel: mine.channel,
    }));
    await keepOther();
  };

  const choose = async (action: () => Promise<void>) => {
    if (choosing) return;
    setChoosing(true);
    try { await action(); } catch { onToast(t(lang, 'brainSaveFailed')); } finally { setChoosing(false); }
  };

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
      if (await downloadSharePack(res, lang)) onToast(t(lang, 'toastDownloaded').replace('{name}', () => res.filename));
    } catch (err: any) { onToast(err.message); }
  };

  const talking = speakingId === 'note_studio';
  const items: MenuEntry[] = [
    { key: 'read', label: t(lang, 'readAloud'), icon: talking ? <VolumeX size={14} /> : <Volume2 size={14} />, run: () => speak('note_studio', body, { rate: settings.ttsRate, voiceName: settings.ttsVoice, langs: [lang] }) },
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
        {!conflict && (!note || state === 'failed' || (start && state === 'waiting')) && (
          <button type="button" className="btn btn-primary brain-small" onClick={() => void save()}>{t(lang, 'save')}</button>
        )}
        {!reading && <MicButton value={body} onChange={(text) => change({ body: text })} field={bodyRef} />}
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
          {channels.filter((c) => !c.archived || c.id === channel).map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
      </div>
      {conflict && (
        <SaveConflict
          lang={lang}
          message={t(lang, 'noteConflict')}
          updated={conflict.updated}
          preview={[conflict.title !== title && conflict.title, conflict.body.slice(0, 220)].filter(Boolean).join('\n')}
          busy={choosing}
          onMine={() => void choose(keepMine)}
          onOther={() => void choose(keepOther)}
          onBoth={() => void choose(keepBoth)}
        />
      )}
      {reading ? (
        <div className="note-preview">
          <MarkdownView text={body} onWikilink={onWikilink} onTag={onTag} onChannel={onOpenChannel} />
        </div>
      ) : (
        <textarea ref={bodyRef} className="note-editor-area" placeholder={t(lang, 'brainNotePh')} aria-label={t(lang, 'brainNotePh')} value={body}
          onChange={(e) => change({ body: e.target.value })}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && keyLetter(e) === 's') { e.preventDefault(); void save(); }
          }} />
      )}
      {children}
      {menu && <EntryContextMenu x={menu.x} y={menu.y} items={items} label={t(lang, 'brainMore')} backLabel={t(lang, 'brainBack')} onClose={() => setMenu(null)} />}
    </>
  );
};
