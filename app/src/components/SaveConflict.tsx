import React from 'react';
import type { UILanguage } from '../types';
import { clockCycle } from '../lib/clock';
import { localeOf, t } from '../lib/i18n';

interface SaveConflictProps {
  lang: UILanguage;
  message: string;
  updated?: string;
  preview: string;
  busy?: boolean;
  onMine: () => void;
  onOther: () => void;
  onBoth?: () => void;
}

/** Shown when a note or canvas was also changed on another device. Nothing is replaced until the user chooses. */
export const SaveConflict: React.FC<SaveConflictProps> = ({ lang, message, updated, preview, busy, onMine, onOther, onBoth }) => (
  <div className="doc-conflict save-conflict" role="alert">
    <span>{message}</span>
    <div className="conflict-server-preview">
      <strong>
        {t(lang, 'otherVersion')}
        {updated && ` · ${new Date(updated).toLocaleString(localeOf(lang), { dateStyle: 'medium', timeStyle: 'short', ...clockCycle() })}`}
      </strong>
      {'\n' + preview}
    </div>
    <div className="conflict-actions">
      <button type="button" className="btn" disabled={busy} onClick={onMine}>{t(lang, 'keepMine')}</button>
      <button type="button" className="btn" disabled={busy} onClick={onOther}>{t(lang, 'keepOther')}</button>
      {onBoth && <button type="button" className="btn" disabled={busy} onClick={onBoth}>{t(lang, 'saveBoth')}</button>}
    </div>
  </div>
);
