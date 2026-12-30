import React from 'react';
import type { UILanguage } from '../types';
import { clockTime, readClock } from '../lib/clock';
import { t } from '../lib/i18n';

interface TimeInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  lang: UILanguage;
  /** 24-hour HH:MM, or empty. */
  value: string;
  onChange: (value: string) => void;
}

/** A time in the clock format of Settings. The browser's own time field always follows Windows, so only phones use it. */
export const TimeInput: React.FC<TimeInputProps> = ({ lang, value, onChange, onFocus, onBlur, ...rest }) => {
  const [text, setText] = React.useState<string | null>(null);
  const before = React.useRef('');
  if (window.matchMedia('(pointer: coarse)').matches) {
    return <input {...rest} type="time" value={value} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.value)} />;
  }
  const help = t(lang, 'timeHelp').replace('{time}', clockTime('10:22'));
  return (
    <input {...rest} type="text" autoComplete="off" maxLength={8} placeholder={clockTime('10:22')} title={help}
      value={text ?? clockTime(value)}
      onFocus={(e) => { before.current = value; e.currentTarget.select(); onFocus?.(e); }}
      onChange={(e) => {
        setText(e.target.value);
        const time = e.target.value.trim() ? readClock(e.target.value, before.current || undefined) : '';
        e.target.setCustomValidity(time === null ? help : '');
        if (time !== null) onChange(time);
      }}
      onBlur={(e) => { setText(null); e.target.setCustomValidity(''); onBlur?.(e); }} />
  );
};
