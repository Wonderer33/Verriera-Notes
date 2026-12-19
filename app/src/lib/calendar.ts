import type { DailyNote } from '../types';

export interface CalendarItem {
  kind: 'note' | 'task' | 'event';
  title: string;
  body: string;
  start: string;
  end: string;
  done: boolean;
}

export const emptyItem: CalendarItem = {
  kind: 'note', title: '', body: '', start: '', end: '', done: false,
};

export function timeLabel(item: CalendarItem) {
  return item.start + (item.end ? '–' + item.end : '');
}

// Keep the existing daily API, Markdown export and link indexing. Each section
// has a machine-readable boundary and a normal heading or Markdown checkbox.
const boundary = /^<!-- verriera:(note|task|event)(?: (\d\d:\d\d)(?:-(\d\d:\d\d))?)? -->\n(##|- \[[ x]\])(?: (.*))?$/gm;

export function readItems(day: Pick<DailyNote, 'focus' | 'body'>): CalendarItem[] {
  const matches = Array.from(day.body.matchAll(boundary));
  if (!matches.length) {
    return day.focus.trim() || day.body.trim()
      ? [{ ...emptyItem, title: day.focus, body: day.body.trimEnd() }] : [];
  }
  const items = matches.map((match, i): CalendarItem => {
    const [, kind, start = '', end = '', heading, title = ''] = match;
    const body = day.body.slice(match.index! + match[0].length, matches[i + 1]?.index)
      .replace(/^\n\n?/, '').trimEnd().replace(/^\\(?=\\*<!-- verriera:)/gm, '');
    return { kind: kind as CalendarItem['kind'], start, end, title, body, done: heading === '- [x]' };
  });
  // A shared pack can append sections after a plain legacy journal.
  const prefix = day.body.slice(0, matches[0].index).trimEnd();
  if (prefix) items.unshift({ ...emptyItem, title: day.focus, body: prefix });
  return items;
}

export function writeItems(items: CalendarItem[]) {
  const body = items.map(item => {
    const time = item.start ? ' ' + item.start + (item.end ? '-' + item.end : '') : '';
    const heading = item.kind === 'task' ? (item.done ? '- [x]' : '- [ ]') : '##';
    const text = item.body.replace(/^(?=\\*<!-- verriera:)/gm, '\\');
    return ('<!-- verriera:' + item.kind + time + ' -->\n' + heading + ' ' + item.title + '\n\n' + text).trimEnd();
  }).join('\n\n');
  // Surface the earliest scheduled time even when a long note came first.
  const first = items.filter(item => item.start && !item.done)
    .sort((a, b) => a.start.localeCompare(b.start))[0] ?? items[0];
  const preview = first && [timeLabel(first), first.title || first.body.trim().split('\n')[0]].filter(Boolean).join(' ');
  const focus = first ? (items.length > 1 ? '+' + (items.length - 1) + ' · ' : '') + preview : '';
  return { focus: focus.slice(0, 80), body };
}

// Keep the original position so a sorted task toggles the right Markdown section.
export function scheduleRows(items: CalendarItem[]) {
  return items.map((item, index) => ({ item, index }))
    .filter(({ item }) => item.kind !== 'note')
    .sort((a, b) => a.item.start.localeCompare(b.item.start));
}
