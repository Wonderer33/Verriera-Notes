import React from 'react';
import { CalendarPlus, FileText } from 'lucide-react';
import type { DocSummary, DocsLibrary, Memo, UILanguage } from '../types';
import { api, ApiError, saveCalendarItems } from '../api';
import { emptyItem, readItems, type CalendarItem } from '../lib/calendar';
import { toIsoDate } from '../lib/tts';
import { dateText } from '../lib/clock';
import { t } from '../lib/i18n';
import { TimeInput } from './TimeInput';
import { streamToDocMarkdown } from '../lib/textFormat';
import { DialogHeading } from './AppDialog';
import { MicField } from './MicButton';

/** The words of an entry: what was typed, or else the (corrected) transcript of a voice entry. */
export function entryText(memo: Memo): string {
  const body = memo.body.trim();
  const transcript = (memo.transcriptCorrection || memo.transcript || '').trim();
  if (!body) return transcript;
  if (!transcript || body.includes(transcript)) return body;
  return `${body}\n\n${transcript}`;
}

/**
 * The entry as Markdown for a doc or a calendar item: its text plus links to its pictures and files.
 * For a doc, the stream's own marks (__underline__, ||spoiler||, -# small text) are turned into doc Markdown.
 */
export function entryMarkdown(memo: Memo, forDoc = false): string {
  const files = (memo.attachments || []).map((a) =>
    `${(a.mime || '').startsWith('image/') ? '!' : ''}[${a.name.replace(/[\[\]]/g, '')}](${a.url})`);
  const text = entryText(memo);
  return [forDoc ? streamToDocMarkdown(text) : text, ...files].filter(Boolean).join('\n\n');
}

/** A short title from the first line of an entry, and the rest of it as details. */
export function splitTitle(text: string, max = 80): { title: string; rest: string } {
  const lines = text.trim().split('\n');
  const first = lines[0].replace(/^(?:-#|#+)\s*|[*_`~]+|\|\||<\/?u>/g, '').replace(/^- \[[ xX]\]\s*/, '').trim().replace(/:$/, '');
  if (first.length <= max) return { title: first, rest: lines.slice(1).join('\n').trim() };
  const cut = first.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return { title: (space > max / 2 ? cut.slice(0, space) : cut) + '…', rest: text.trim() };
}

export function Modal({ title, context, lang, onClose, children }: {
  title: string; context: React.ReactNode; lang: UILanguage; onClose: () => void; children: React.ReactNode;
}) {
  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 1050 }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="modal-card context-confirm send-to-dialog" role="dialog" aria-modal="true" aria-label={title}
        style={{ width: 'min(460px, 100%)' }}>
        <DialogHeading context={context} title={title} cancelText={t(lang, 'cancel')} onCancel={onClose} />
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function SendToCalendarDialog({ memo, lang, onClose, onToast }: {
  memo: Memo; lang: UILanguage; onClose: () => void; onToast: (msg: string) => void;
}) {
  const [draft, setDraft] = React.useState<CalendarItem>(() => {
    const { title, rest } = splitTitle(entryText(memo));
    const files = entryMarkdown(memo).slice(entryText(memo).length).trim();
    return { ...emptyItem, kind: 'task', title, body: [rest, files].filter(Boolean).join('\n\n') };
  });
  const [date, setDate] = React.useState(() => toIsoDate(new Date()));
  const [allDay, setAllDay] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const invalidTime = Boolean(draft.start && draft.end && draft.end <= draft.start);
  const canSave = !saving && !invalidTime && /^\d{4}-\d{2}-\d{2}$/.test(date) && (allDay || draft.start !== '') &&
    Boolean(draft.title.trim() || (draft.kind === 'note' && draft.body.trim()));

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    const item = { ...draft, title: draft.title.trim(), body: draft.body.trimEnd() };
    try {
      // Read the day fresh and add to the end; try once more if it changed in between.
      for (let attempt = 0; attempt < 2; attempt++) {
        const day = await api.getDaily(date);
        if (await saveCalendarItems(day, [...readItems(day), item])) {
          onToast(t(lang, 'sentToCalendar').replace('{date}', dateText(date)));
          onClose();
          return;
        }
      }
      onToast(t(lang, 'calChanged'));
    } catch (err: any) {
      onToast(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal lang={lang} onClose={onClose} title={t(lang, 'sendToCalendarTitle')}
      context={<><CalendarPlus size={14} /> {t(lang, 'calendar')}</>}>
      <form className="cal-editor" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <fieldset disabled={saving}>
          <div className="cal-row">
            {(['note', 'task', 'event'] as const).map((kind) => (
              <button key={kind} type="button" aria-pressed={draft.kind === kind}
                className={`pill-tab ${draft.kind === kind ? 'active' : ''}`}
                onClick={() => {
                  if (kind === 'note') setAllDay(true);
                  setDraft({ ...draft, kind, start: kind === 'note' ? '' : draft.start, end: kind === 'note' ? '' : draft.end });
                }}>{t(lang, kind)}</button>
            ))}
          </div>
          <label className="field-label">{t(lang, 'sendDate')}
            <input type="date" className="field-input" value={date} required
              onChange={(e) => setDate(e.target.value)} />
          </label>
          <MicField value={draft.title} onChange={(title) => setDraft((d) => ({ ...d, title }))} line>
            <input className="field-input" aria-label={t(lang, 'calTitle')} placeholder={t(lang, 'calTitle')}
              value={draft.title} autoFocus onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          </MicField>
          {draft.kind !== 'note' && (
            <>
              <label className="cal-row">
                <input type="checkbox" checked={allDay}
                  onChange={(e) => {
                    setAllDay(e.target.checked);
                    setDraft({ ...draft, start: e.target.checked ? '' : '09:00', end: '' });
                  }} />
                {t(lang, 'calAllDay')}
              </label>
              {!allDay && (
                <div className="cal-row">
                  <label className="field-label">{t(lang, 'calStart')}
                    <TimeInput lang={lang} className="field-input" value={draft.start}
                      onChange={(start) => setDraft({ ...draft, start })} />
                  </label>
                  <label className="field-label">{t(lang, 'calEnd')}
                    <TimeInput lang={lang} className="field-input" value={draft.end}
                      onChange={(end) => setDraft({ ...draft, end })} />
                  </label>
                </div>
              )}
              {invalidTime && <span role="alert">{t(lang, 'calInvalid')}</span>}
            </>
          )}
          <MicField value={draft.body} onChange={(body) => setDraft((d) => ({ ...d, body }))}>
            <textarea className="field-textarea" rows={4} aria-label={t(lang, 'calDetails')}
              placeholder={t(lang, 'calDetails')} value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          </MicField>
          <div className="cal-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>{t(lang, 'cancel')}</button>
            <button type="submit" className="btn btn-primary" disabled={!canSave}>
              <CalendarPlus size={14} /> {saving ? t(lang, 'saving') : t(lang, 'calAdd')}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

export function SendToDocDialog({ memo, lang, onClose, onToast }: {
  memo: Memo; lang: UILanguage; onClose: () => void; onToast: (msg: string) => void;
}) {
  const text = entryMarkdown(memo, true);
  const [mode, setMode] = React.useState<'new' | 'append'>('new');
  const [title, setTitle] = React.useState(() => splitTitle(entryText(memo)).title);
  const [folder, setFolder] = React.useState('');
  const [lib, setLib] = React.useState<DocsLibrary | null>(null);
  const [query, setQuery] = React.useState('');
  const [pick, setPick] = React.useState<string>('');
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let live = true;
    api.listDocs().then((l) => { if (live) setLib(l); }).catch((err) => { if (live) onToast(err.message || t(lang, 'docsOffline')); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const docs = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...(lib?.docs || [])]
      .sort((a, b) => b.updated.localeCompare(a.updated))
      .filter((d) => !q || d.title.toLowerCase().includes(q) || d.folder.toLowerCase().includes(q));
  }, [lib, query]);

  const canSave = !saving && Boolean(lib) && (mode === 'new' ? Boolean(title.trim()) : Boolean(pick));

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      if (mode === 'new') {
        const res = await api.createDoc({ title: title.trim(), folder, body: text + '\n' });
        onToast(t(lang, 'sentToDoc').replace('{title}', () => res.doc.title));
        onClose();
        return;
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        const { doc } = await api.getDoc(pick);
        const body = doc.body.trimEnd() ? `${doc.body.trimEnd()}\n\n${text}\n` : `${text}\n`;
        try {
          await api.saveDoc(pick, { body, expectedUpdated: doc.updated });
          onToast(t(lang, 'sentToDoc').replace('{title}', () => doc.title));
          onClose();
          return;
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 409)) throw err;
        }
      }
      onToast(t(lang, 'docConflictShort'));
    } catch (err: any) {
      onToast(err.message);
    } finally {
      setSaving(false);
    }
  };

  const docLabel = (d: DocSummary) => (d.folder ? `${d.folder} / ` : '') + (d.title || t(lang, 'untitledDoc'));

  return (
    <Modal lang={lang} onClose={onClose} title={t(lang, 'sendToDocTitle')}
      context={<><FileText size={14} /> {t(lang, 'docs')}</>}>
      <form className="cal-editor" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <fieldset disabled={saving}>
          <div className="cal-row">
            {(['new', 'append'] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m}
                className={`pill-tab ${mode === m ? 'active' : ''}`}
                onClick={() => setMode(m)}>{t(lang, m === 'new' ? 'newDoc' : 'docAppendTarget')}</button>
            ))}
          </div>
          {!lib ? (
            <span className="send-to-muted">{t(lang, 'loadingDots')}</span>
          ) : mode === 'new' ? (
            <>
              <label className="field-label">{t(lang, 'docTitle')}
                <input className="field-input" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="field-label">{t(lang, 'docFolder')}
                <select className="field-select" value={folder} onChange={(e) => setFolder(e.target.value)}>
                  <option value="">{t(lang, 'docFolderTop')}</option>
                  {lib.folders.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
              </label>
            </>
          ) : (
            <>
              <input className="field-input" placeholder={t(lang, 'searchDocs')} aria-label={t(lang, 'searchDocs')}
                value={query} autoFocus onChange={(e) => setQuery(e.target.value)} />
              <div className="send-to-list" role="listbox" aria-label={t(lang, 'docs')}>
                {docs.length === 0 && <span className="send-to-muted">{t(lang, 'docsEmpty')}</span>}
                {docs.map((d) => (
                  <button key={d.id} type="button" role="option" aria-selected={pick === d.id}
                    className={`send-to-option ${pick === d.id ? 'active' : ''}`}
                    onClick={() => setPick(d.id)}>
                    <FileText size={13} aria-hidden="true" />
                    <span>{docLabel(d)}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="confirm-preview send-to-preview">{text}</div>
          <div className="cal-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>{t(lang, 'cancel')}</button>
            <button type="submit" className="btn btn-primary" disabled={!canSave}>
              <FileText size={14} /> {saving ? t(lang, 'saving') : t(lang, mode === 'new' ? 'createBtn' : 'calAdd')}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
