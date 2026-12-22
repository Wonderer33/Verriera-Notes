import React from 'react';
import type { UILanguage } from '../types';
import { localeOf, t } from '../lib/i18n';

interface SaveConflictProps {
  lang: UILanguage;
  message: string;
  updated?: string;
  preview: string;
  onMine: () => void;
  onOther: () => void;
}

/** Shown when a canvas was also changed on another device. Nothing is replaced until the user chooses. */
export const SaveConflict: React.FC<SaveConflictProps> = ({ lang, message, updated, preview, onMine, onOther }) => (
  <div className="doc-conflict save-conflict" role="alert">
    <span>{message}</span>
    <div className="conflict-server-preview">
      <strong>
        {t(lang, 'otherVersion')}
        {updated && ` · ${new Date(updated).toLocaleString(localeOf(lang), { dateStyle: 'medium', timeStyle: 'short' })}`}
      </strong>
      {'\n' + preview}
    </div>
    <div className="conflict-actions">
      <button type="button" className="btn" onClick={onMine}>{t(lang, 'keepMine')}</button>
      <button type="button" className="btn" onClick={onOther}>{t(lang, 'keepOther')}</button>
    </div>
  </div>
);
