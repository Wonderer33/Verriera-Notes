/** How times are shown and typed. Files always keep the 24-hour form. */
let ampm = false;

/** Called while the app draws, so everything drawn after it uses the same clock. */
export function setClockFormat(format: 'auto' | '12' | '24' | undefined, locale: string) {
  ampm = clockIs12(format, locale);
}
export function clockIs12(format: 'auto' | '12' | '24' | undefined, locale: string): boolean {
  if (format === '12' || format === '24') return format === '12';
  return Boolean(new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12);
}
/** For toLocaleString. */
export const clockCycle = (): { hourCycle: 'h12' | 'h23' } => ({ hourCycle: ampm ? 'h12' : 'h23' });

/** 19:44, or 7:44 PM. */
export function clockTime(time: string): string {
  const match = /^(\d\d):(\d\d)$/.exec(time);
  if (!ampm || !match) return time;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}
export const clockOf = (date: Date) =>
  clockTime(String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0'));
export const clockHour = (time: string) => ampm ? clockTime(time).replace(':00', '') : time;
export const clockRange = (item: { start: string; end: string }) =>
  clockTime(item.start) + (item.end ? '–' + clockTime(item.end) : '');
/** The times at the start of a saved summary, such as "+2 · 10:00–11:00 Meeting". */
export const clockSummary = (text: string) => text.replace(/^(\+\d+ · )?(\d\d:\d\d)(?:–(\d\d:\d\d))?(?= )/,
  (_, count, start, end) => (count || '') + clockRange({ start, end: end || '' }));

/** Reads 10:22, 1022, 10.22, 10, 10:22 pm. Without AM or PM, a 12-hour clock takes the one closest to `before`. */
export function readClock(text: string, before = '12:00'): string | null {
  const match = /^(\d{1,2})(?:[:. ]?(\d\d))?\s*([ap])?\.?(?:m\.?)?$/i.exec(text.trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  const half = match[3]?.toLowerCase();
  if (hour > 23 || minute > 59 || (half && (hour < 1 || hour > 12))) return null;
  if (half) hour = hour % 12 + (half === 'p' ? 12 : 0);
  else if (ampm && hour > 0 && hour < 12) {
    const near = Number(before.slice(0, 2)) * 60 + Number(before.slice(3));
    const at = hour * 60 + minute;
    if (Math.abs(at + 720 - near) < Math.abs(at - near)) hour += 12;
  }
  return String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
}

/** Calls `tick` as each minute starts, and when the window is shown again. Returns the stop function. */
export function onMinute(tick: () => void): () => void {
  let timer = 0;
  const next = () => { timer = window.setTimeout(run, 60_000 - (Date.now() % 60_000)); };
  const run = () => { window.clearTimeout(timer); tick(); next(); };
  // Timers can stop while the PC sleeps or the window is hidden.
  const shown = () => { if (!document.hidden) run(); };
  document.addEventListener('visibilitychange', shown);
  window.addEventListener('focus', shown);
  next();
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', shown);
    window.removeEventListener('focus', shown);
  };
}
