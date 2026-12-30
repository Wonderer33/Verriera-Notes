/** How times and dates are shown. Files always keep the 24-hour form and YYYY-MM-DD. */
export const DATE_FORMATS = ['dmy', 'mdy', 'DD.MM.YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'] as const;
export type DateFormat = typeof DATE_FORMATS[number];
export interface ClockSettings { timeFormat?: 'auto' | '12' | '24'; dateFormat?: 'auto' | DateFormat; weekStart?: 'monday' | 'sunday' }

let ampm = false;
let dates: DateFormat = 'mdy';
let language = 'en-US';
let sunday = false;

/** Called while the app draws, so everything drawn after it uses the same clock. */
export function setClockFormat(settings: ClockSettings, locale: string) {
  ampm = clockIs12(settings.timeFormat, locale);
  dates = dateFormatOf(settings.dateFormat, locale);
  language = locale;
  sunday = settings.weekStart === 'sunday';
}
/** For lists that are kept between drawings: changes when a choice above does. */
export const clockKey = () => [ampm, dates, language, sunday].join();

export const dateFormatOf = (format: ClockSettings['dateFormat'], locale: string): DateFormat =>
  DATE_FORMATS.find(known => known === format) || (locale === 'en-US' ? 'mdy' : 'dmy');

interface DateParts { weekday?: 'long' | 'short'; month?: 'long' | 'short'; /** False leaves the year out where words make the date clear. */ year?: boolean }

/** A date in the format of Settings. Takes a Date, or a day such as 2026-12-30. */
export function dateText(day: Date | string, { weekday, month = 'short', year = true }: DateParts = {}, format = dates, locale = language): string {
  const date = typeof day === 'string' ? new Date(day + 'T12:00:00') : day;
  if (Number.isNaN(date.getTime())) return String(day);
  if (format === 'dmy' && locale !== 'en-US' || format === 'mdy' && locale === 'en-US') {
    return date.toLocaleDateString(locale, { weekday, day: 'numeric', month, year: year ? 'numeric' : undefined });
  }
  const start = weekday ? date.toLocaleDateString(locale, { weekday }) + ', ' : '';
  const two = (n: number) => String(n).padStart(2, '0');
  if (format !== 'dmy' && format !== 'mdy') {
    return start + format.replace('YYYY', String(date.getFullYear())).replace('MM', two(date.getMonth() + 1)).replace('DD', two(date.getDate()));
  }
  // The month as it is written beside a day number, which differs from its name in some languages.
  const name = new Intl.DateTimeFormat(locale, { day: 'numeric', month }).formatToParts(date).find(part => part.type === 'month')!.value;
  const end = year ? date.getFullYear() : '';
  return start + (format === 'dmy' ? `${date.getDate()} ${name}${end && ' ' + end}` : `${name} ${date.getDate()}${end && ', ' + end}`);
}

/** Days since the week began, from 0 to 6. */
export const weekPosition = (date: Date) => (date.getDay() + (sunday ? 0 : 6)) % 7;
/** The days of a week in order, where 0 is Monday. */
export const weekOrder = () => sunday ? [6, 0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];

export function clockIs12(format: 'auto' | '12' | '24' | undefined, locale: string): boolean {
  if (format === '12' || format === '24') return format === '12';
  return Boolean(new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12);
}
/** 19:44, or 7:44 PM. */
export function clockTime(time: string): string {
  const match = /^(\d\d):(\d\d)$/.exec(time);
  if (!ampm || !match) return time;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}
export const clockOf = (date: Date) =>
  clockTime(String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0'));
export const dateTimeText = (date: Date) => `${dateText(date)}, ${clockOf(date)}`;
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
