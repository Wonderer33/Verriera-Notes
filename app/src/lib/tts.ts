import React from 'react';

export function useTTS() {
  const [speakingId, setSpeakingId] = React.useState<string | null>(null);

  const stop = React.useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingId(null);
  }, []);

  const speak = React.useCallback(
    (id: string, rawText: string, opts?: { rate?: number; voiceName?: string }) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      if (speakingId === id) {
        stop();
        return;
      }
      window.speechSynthesis.cancel();
      // Strip markdown noise so speech sounds natural
      const clean = rawText
        .replace(/```[\s\S]*?```/g, ' code block ')
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        .replace(/<\/?u>/g, ' ')
        .replace(/[#*_`>~|]/g, ' ')
        .replace(/https?:\/\/\S+/g, ' link ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!clean) return;

      const utter = new SpeechSynthesisUtterance(clean);
      const isCyrillic = /[\u0400-\u04FF]/.test(clean);
      const voices = window.speechSynthesis.getVoices();
      let chosen = opts?.voiceName ? voices.find((v) => v.name === opts.voiceName) : undefined;
      if (!chosen) {
        const prefix = isCyrillic ? 'bg' : 'en';
        chosen = voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) || voices.find((v) => v.default);
      }
      if (chosen) {
        utter.voice = chosen;
        utter.lang = chosen.lang;
      } else {
        utter.lang = isCyrillic ? 'bg-BG' : 'en-US';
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

export function toggleTaskLine(body: string, lineIndex: number): string {
  const lines = body.split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return body;
  const line = lines[lineIndex];
  if (/^\s*[-*]\s+\[ \]/.test(line)) {
    lines[lineIndex] = line.replace(/\[ \]/, '[x]');
  } else if (/^\s*[-*]\s+\[[xX]\]/.test(line)) {
    lines[lineIndex] = line.replace(/\[[xX]\]/, '[ ]');
  }
  return lines.join('\n');
}
