import React from 'react';

/** The language to read a text in: the first known one that is written in the same letters. */
export function speechLanguage(text: string, langs: (string | null | undefined)[] = []): string {
  const cyrillic = /[\u0400-\u04FF]/.test(text);
  if (cyrillic && /[ыэё]/i.test(text)) return 'ru';
  const known = langs.map((l) => (l || '').toLowerCase()).filter((l) => /^[a-z]{2}(-|$)/.test(l)).map((l) => l.slice(0, 2));
  return known.find((l) => ['bg', 'ru', 'uk', 'sr', 'mk', 'be'].includes(l) === cyrillic) || (cyrillic ? 'bg' : 'en');
}

export function useTTS() {
  const [speakingId, setSpeakingId] = React.useState<string | null>(null);

  const stop = React.useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingId(null);
  }, []);

  const speak = React.useCallback(
    (id: string, rawText: string, opts?: { rate?: number; voiceName?: string; langs?: (string | null | undefined)[] }) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      if (speakingId === id) {
        stop();
        return;
      }
      window.speechSynthesis.cancel();
      // Strip markdown noise so speech sounds natural
      const clean = rawText
        .replace(/```[\s\S]*?```/g, ' code block ')
        .replace(/\[\[([^\]|]{1,500})\|([^\]]{1,500})\]\]/g, '$2')
        .replace(/\[\[([^\]]{1,500})\]\]/g, '$1')
        .replace(/<\/?u>/g, ' ')
        .replace(/[#*_`>~|]/g, ' ')
        .replace(/https?:\/\/\S+/g, ' link ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!clean) return;

      const utter = new SpeechSynthesisUtterance(clean);
      const spoken = speechLanguage(clean, opts?.langs);
      const voices = window.speechSynthesis.getVoices();
      let chosen = opts?.voiceName ? voices.find((v) => v.name === opts.voiceName) : undefined;
      if (!chosen) {
        chosen = voices.find((v) => v.lang.toLowerCase().startsWith(spoken)) || voices.find((v) => v.default);
      }
      if (chosen) {
        utter.voice = chosen;
        utter.lang = chosen.lang;
      } else {
        utter.lang = spoken;
      }
      utter.rate = opts?.rate || 1.0;
      utter.onend = () => setSpeakingId((cur) => (cur === id ? null : cur));
      utter.onerror = () => setSpeakingId((cur) => (cur === id ? null : cur));
      setSpeakingId(id);
      window.speechSynthesis.speak(utter);
    },
    [speakingId, stop]
  );

  React.useEffect(() => () => stop(), [stop]);

  return { speakingId, speak, stop };
}

export function formatTimeShort(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function formatDateHeading(dateStr: string, locale?: string, todayLabel = 'Today', yesterdayLabel = 'Yesterday'): string {
  const today = new Date();
  const isoToday = toIsoDate(today);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (dateStr === isoToday) return `${todayLabel} · ${dateStr}`;
  if (dateStr === toIsoDate(yesterday)) return `${yesterdayLabel} · ${dateStr}`;
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
