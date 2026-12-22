import React from 'react';
import { Copy, Download, FolderOpen, Sparkles } from 'lucide-react';
import type { Category, UILanguage } from '../types';
import { api } from '../api';
import { copyToClipboard } from './EntryContextMenu';
import { Modal } from './SendToDialogs';
import { MicField } from './MicButton';
import { t } from '../lib/i18n';

interface AiContextModalProps {
  lang: UILanguage;
  categories: Category[];
  scopeId: string;
  /** Set only on the computer that holds the notes. */
  vaultPath: string;
  onClose: () => void;
  onToast: (msg: string) => void;
}

type Choice = { skip: string[]; docs: boolean; calendar: boolean; days: number };
const START: Choice = { skip: [], docs: true, calendar: false, days: 0 };

/** What an AI gets to read: a page about the user, and notes from the sections they pick. */
export const AiContextModal: React.FC<AiContextModalProps> = ({ lang, categories, scopeId, vaultPath, onClose, onToast }) => {
  const key = `verriera.aiChoice:${scopeId}`;
  const [choice, setChoice] = React.useState<Choice>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) || '{}') || {};
      return {
        skip: Array.isArray(v.skip) ? v.skip.filter((x: unknown) => typeof x === 'string') : [],
        docs: v.docs !== false, calendar: v.calendar === true, days: [30, 90].includes(v.days) ? v.days : 0,
      };
    } catch { return START; }
  });
  const [about, setAbout] = React.useState<string | null>(null);
  const savedAbout = React.useRef('');
  const [bundle, setBundle] = React.useState<{ words: number; entries: number } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const picked = categories.filter((c) => !choice.skip.includes(c.id)).map((c) => c.id);
  const query = {
    // Every section picked: also take entries whose section was deleted.
    sections: picked.length === categories.length ? [...picked, 'other'] : picked,
    docs: choice.docs, calendar: choice.calendar, days: choice.days,
  };

  React.useEffect(() => {
    api.getAboutMe().then((r) => { savedAbout.current = r.text; setAbout(r.text); }).catch((e) => onToast(e.message));
  }, []);

  React.useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(choice)); } catch { /* only this time */ }
    let on = true;
    setBundle(null);
    api.llmBundle(query).then((r) => { if (on) setBundle(r); }).catch((e) => { if (on) onToast(e.message); });
    return () => { on = false; };
  }, [JSON.stringify(query)]);

  const saveAbout = async () => {
    if (about === null || about.trim() === savedAbout.current) return;
    savedAbout.current = (await api.saveAboutMe(about)).text;
    warned.current = false;
  };
  // Saves while typing, so closing the app can't lose the text.
  React.useEffect(() => {
    const timer = window.setTimeout(() => { saveAbout().catch(() => { /* tried again on close */ }); }, 1000);
    return () => window.clearTimeout(timer);
  }, [about]);

  // If it can't be saved, the first try to close says so and the second one closes.
  const warned = React.useRef(false);
  const close = () => {
    saveAbout().then(onClose).catch((e) => {
      if (warned.current) onClose();
      else { warned.current = true; onToast(e.message); }
    });
  };

  const give = async (how: 'copy' | 'file') => {
    setBusy(true);
    try {
      await saveAbout();
      const { markdown } = await api.llmBundle(query);
      if (how === 'copy') {
        onToast(t(lang, await copyToClipboard(markdown) ? 'llmCopied' : 'aiCopyFailed'));
      } else {
        const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'my-notes-for-ai.md';
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (e: any) { onToast(e.message); } finally { setBusy(false); }
  };

  const toggle = (id: string) => setChoice((c) => ({ ...c, skip: c.skip.includes(id) ? c.skip.filter((x) => x !== id) : [...c.skip, id] }));
  const check = (id: string, label: string, on: boolean, run: () => void) => (
    <label key={id} className="ai-check"><input type="checkbox" checked={on} onChange={run} />{label}</label>
  );

  return (
    <Modal title={t(lang, 'forYourAi')} context={<><Sparkles size={15} aria-hidden />{t(lang, 'secondBrain')}</>} lang={lang} onClose={close}>
      <p className="ai-text">{t(lang, 'aiIntro')}</p>
      <div className="field-label">
        <span>{t(lang, 'aboutMe')}</span>
        <MicField value={about ?? ''} onChange={(text) => setAbout(text.slice(0, 20000))} disabled={about === null}>
          <textarea className="field-textarea ai-about" rows={5} maxLength={20000} disabled={about === null} aria-label={t(lang, 'aboutMe')}
            placeholder={t(lang, 'aboutMePh')} value={about ?? ''} onChange={(e) => setAbout(e.target.value)} />
        </MicField>
      </div>
      <fieldset className="ai-group">
        <legend>{t(lang, 'aiInclude')}</legend>
        {categories.map((c) => check(c.id, c.name, !choice.skip.includes(c.id), () => toggle(c.id)))}
        {check('docs', t(lang, 'docs'), choice.docs, () => setChoice((c) => ({ ...c, docs: !c.docs })))}
        {check('calendar', t(lang, 'aiCalendar'), choice.calendar, () => setChoice((c) => ({ ...c, calendar: !c.calendar })))}
      </fieldset>
      <label className="ai-range">
        <span>{t(lang, 'aiEntries')}</span>
        <select className="field-select" value={choice.days} onChange={(e) => setChoice((c) => ({ ...c, days: Number(e.target.value) }))}>
          <option value={0}>{t(lang, 'aiAll')}</option>
          <option value={90}>{t(lang, 'aiDays').replace('{n}', '90')}</option>
          <option value={30}>{t(lang, 'aiDays').replace('{n}', '30')}</option>
        </select>
        <span className="ai-size" role="status">
          {bundle ? t(lang, 'aiSize').replace('{entries}', String(bundle.entries)).replace('{words}', bundle.words.toLocaleString(lang)) : '…'}
        </span>
      </label>
      <div className="ai-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void give('copy')}><Copy size={13} /> {t(lang, 'copyForAi')}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void give('file')}><Download size={13} /> {t(lang, 'aiFile')}</button>
      </div>
      <p className="ai-text ai-note">{t(lang, 'aiPrivacy')}</p>
      {vaultPath && (
        <div className="ai-local">
          <p className="ai-text">{t(lang, 'aiLocal')}</p>
          <button type="button" className="btn" onClick={() => api.openVault().catch((e) => onToast(e.message))}><FolderOpen size={13} /> {t(lang, 'openVaultBtn')}</button>
        </div>
      )}
    </Modal>
  );
};
