import { useLayoutEffect, useState } from 'react';

// Background, rail, card, elevated surface, primary text, secondary text, muted text, accent.
export const themes = {
  Dark: ['#0c0e13', '#11141c', '#161a24', '#1c212e', '#eceef4', '#a2aabd', '#687287', '#e5a94c'],
  Light: ['#f3f5f9', '#e9edf4', '#ffffff', '#f7f9fc', '#192335', '#435068', '#56647a', '#2158ad'],
  Solarized: ['#002b36', '#073642', '#073d48', '#104955', '#fdf6e3', '#cbdfdb', '#acc6c5', '#ffcc66'],
  Nord: ['#242b39', '#2e3440', '#343d4d', '#404c60', '#eceff4', '#d8dee9', '#b5c3d6', '#88c0d0'],
  'Cactus Candy': ['#fff6f5', '#f6e8ed', '#ffffff', '#ffeff4', '#382530', '#634857', '#765666', '#08694e'],
  'Amber Ink': ['#211b16', '#2b221b', '#34291f', '#463627', '#fff1d2', '#e4ccb1', '#cab398', '#ffc069'],
  'High Contrast': ['#000000', '#000000', '#000000', '#141414', '#ffffff', '#ffffff', '#ffffff', '#ffee00'],
  'High Contrast Light': ['#ffffff', '#ffffff', '#ffffff', '#f1f1f1', '#000000', '#000000', '#000000', '#003399'],
  Neon: ['#100d21', '#19142e', '#231b40', '#302553', '#fbf7ff', '#ded5ff', '#bfb1ec', '#44ffe0'],
  'Moss & Slate': ['#151e1c', '#1c2926', '#23322f', '#31443e', '#eff5e9', '#d3e2d3', '#acbfb3', '#b4dc89'],
} as const;

export const fonts = {
  System: "'Inter', 'Segoe UI', system-ui, sans-serif",
  Georgia: 'Georgia, serif',
  Verdana: 'Verdana, sans-serif',
  Arial: 'Arial, sans-serif',
  'Trebuchet MS': "'Trebuchet MS', sans-serif",
};
export const monos = {
  'JetBrains Mono': "'JetBrains Mono', ui-monospace, 'Cascadia Code', monospace",
  'Noto Sans Mono': "'Noto Sans Mono', monospace",
  Consolas: 'Consolas, monospace',
  'Courier New': "'Courier New', monospace",
};
export const papers = { A4: [210, 297], A5: [148, 210], Letter: [216, 279], Legal: [216, 356] } as const;
export type Appearance = {
  theme: keyof typeof themes;
  scheduled: boolean;
  dayTheme: keyof typeof themes;
  nightTheme: keyof typeof themes;
  dayStart: string;
  nightStart: string;
  font: keyof typeof fonts;
  mono: keyof typeof monos;
  zoom: number;
  density: 'auto' | 'compact' | 'comfortable';
  page: boolean;
  paper: keyof typeof papers;
  landscape: boolean;
  margin: number;
};
export const defaults: Appearance = {
  scheduled: false, dayTheme: 'Light', nightTheme: 'Dark', dayStart: '07:00', nightStart: '19:00',
  theme: 'Dark', font: 'System', mono: 'JetBrains Mono', zoom: 100, density: 'auto',
  page: false, paper: 'A4', landscape: false, margin: 20,
};
const key = 'verriera.appearance.v1';

export function readAppearance(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    const result = { ...defaults };
    for (const k of Object.keys(defaults) as (keyof Appearance)[]) {
      const v = saved[k];
      const choices = { theme: themes, dayTheme: themes, nightTheme: themes, font: fonts, mono: monos, paper: papers,
        density: { auto: 1, compact: 1, comfortable: 1 } };
      if (k === 'zoom' || k === 'margin') {
        if (Number.isInteger(v)) result[k] = k === 'zoom' ? Math.min(175, Math.max(80, v)) : Math.min(35, Math.max(5, v));
      } else if (k === 'dayStart' || k === 'nightStart') {
        if (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) result[k] = v;
      } else if (k === 'landscape' || k === 'page' || k === 'scheduled') {
        if (typeof v === 'boolean') result[k] = v;
      } else if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(choices[k], v)) {
        Object.assign(result, { [k]: v });
      }
    }
    return result;
  } catch { return defaults; }
}

export function themeAt(a: Appearance, now: Date) {
  if (!a.scheduled || a.dayStart === a.nightStart) return a.theme;
  const time = now.toTimeString().slice(0, 5);
  const day = a.dayStart < a.nightStart
    ? time >= a.dayStart && time < a.nightStart
    : time >= a.dayStart || time < a.nightStart;
  return day ? a.dayTheme : a.nightTheme;
}

export function useAppearance() {
  const [value, setValue] = useState(readAppearance);
  const [sessionOnly, setSessionOnly] = useState(false);
  const [theme, setTheme] = useState(() => themeAt(value, new Date()));
  useLayoutEffect(() => {
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setTheme(themeAt(value, now));
      if (value.scheduled) timer = window.setTimeout(refresh, 60000 - now.getTime() % 60000);
    };
    refresh();
    if (!value.scheduled) return;
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [value]);
  useLayoutEffect(() => {
    const el = document.documentElement;
    const { font, mono, zoom, density, page, paper, landscape, margin } = value;
    const light = theme === 'Light' || theme === 'High Contrast Light' || theme === 'Cactus Candy';
    el.dataset.theme = theme;
    el.dataset.scheme = light ? 'light' : 'dark';
    el.dataset.density = density;
    el.dataset.page = String(page);
    const tokens = ['bg-app', 'bg-rail', 'bg-surface', 'bg-elevated', 'text-primary', 'text-secondary', 'text-muted', 'accent'];
    themes[theme].forEach((color, i) => el.style.setProperty('--' + tokens[i], color));
    const accent = themes[theme][7];
    el.style.setProperty('--accent-rgb', [1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16)).join(' '));
    el.style.setProperty('--font-sans', fonts[font]);
    el.style.setProperty('--font-mono', monos[mono]);
    el.style.setProperty('--reading-scale', String(zoom / 100));
    const [w, h] = papers[paper];
    const width = landscape ? h : w;
    el.style.setProperty('--paper-width', width + 'mm');
    el.style.setProperty('--paper-ratio', width + ' / ' + (landscape ? w : h));
    el.style.setProperty('--paper-margin', margin + 'mm');
    el.style.setProperty('--paper-inset', (100 * margin / width) + '%');
  }, [value, theme]);

  const { page, paper, landscape, margin } = value;
  useLayoutEffect(() => {
    if (!page) return;
    const print = document.createElement('style');
    print.textContent = '@media print { @page { size: ' + paper + (landscape ? ' landscape' : ' portrait') + '; margin: ' + margin + 'mm; } }';
    document.head.appendChild(print);
    return () => print.remove();
  }, [page, paper, landscape, margin]);

  const update = (patch: Partial<Appearance>) => {
    const next = { ...value, ...patch };
    setValue(next);
    try { localStorage.setItem(key, JSON.stringify(next)); setSessionOnly(false); }
    catch { setSessionOnly(true); }
  };
  return { value, update, sessionOnly, theme };
}
