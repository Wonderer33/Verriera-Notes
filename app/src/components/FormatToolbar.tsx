import React from 'react';
import {
  AArrowDown,
  AArrowUp,
  Bold,
  Code,
  EyeOff,
  Italic,
  List,
  ListOrdered,
  Strikethrough,
  TextQuote,
  Underline,
} from 'lucide-react';
import type { UILanguage } from '../types';
import { t, type MessageKey } from '../lib/i18n';
import { applyFormat, type TextFormat } from '../lib/textFormat';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
const MOD = IS_MAC ? '⌘' : 'Ctrl';

const BUTTONS: { fmt: TextFormat; icon: React.ElementType; label: MessageKey; keys?: string; sep?: boolean }[] = [
  { fmt: 'bold', icon: Bold, label: 'fmtBold', keys: `${MOD}+B` },
  { fmt: 'italic', icon: Italic, label: 'fmtItalic', keys: `${MOD}+I` },
  { fmt: 'underline', icon: Underline, label: 'fmtUnderline', keys: `${MOD}+U` },
  { fmt: 'strike', icon: Strikethrough, label: 'fmtStrike', keys: `${MOD}+Shift+X` },
  { fmt: 'bigger', icon: AArrowUp, label: 'fmtBigger', keys: `${MOD}+Shift+.`, sep: true },
  { fmt: 'smaller', icon: AArrowDown, label: 'fmtSmaller', keys: `${MOD}+Shift+,` },
  { fmt: 'bullet', icon: List, label: 'fmtBullets', keys: `${MOD}+Shift+8`, sep: true },
  { fmt: 'numbered', icon: ListOrdered, label: 'fmtNumbers', keys: `${MOD}+Shift+7` },
  { fmt: 'quote', icon: TextQuote, label: 'fmtQuote', keys: `${MOD}+Shift+9` },
  { fmt: 'code', icon: Code, label: 'fmtCode', keys: `${MOD}+E`, sep: true },
  { fmt: 'spoiler', icon: EyeOff, label: 'fmtSpoiler' },
];

/** A row of formatting buttons for a text box: bold, italic, sizes, lists and so on. */
export const FormatToolbar: React.FC<{
  lang: UILanguage;
  target: React.RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}> = ({ lang, target, onChange, disabled, className }) => (
  <div className={`format-toolbar ${className || ''}`} role="toolbar" aria-label={t(lang, 'fmtToolbar')}>
    {BUTTONS.map(({ fmt, icon: Icon, label, keys, sep }) => {
      const name = t(lang, label);
      return (
        <React.Fragment key={fmt}>
          {sep && <span className="format-sep" aria-hidden="true" />}
          <button
            type="button"
            className="format-btn"
            title={keys ? `${name} (${keys})` : name}
            aria-label={name}
            disabled={disabled}
            // Keep the focus and the selection in the text box.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (target.current) applyFormat(target.current, fmt, onChange);
            }}
          >
            <Icon size={14} strokeWidth={2.1} />
          </button>
        </React.Fragment>
      );
    })}
  </div>
);
