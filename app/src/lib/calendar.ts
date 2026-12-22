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

const DAY = 24 * 60;
export const toMinutes = (time: string) => {
  const [h, m] = time.split(':').map(Number);
  return Math.min(DAY - 1, h * 60 + m);
};
export const toTime = (minutes: number) => {
  const at = Math.max(0, Math.min(DAY - 1, minutes));
  return String(Math.floor(at / 60)).padStart(2, '0') + ':' + String(at % 60).padStart(2, '0');
};

export interface DayBlock { item: CalendarItem; index: number; top: number; height: number; column: number; columns: number }

/** Where the timed items of a day go, in minutes. Items at the same time share the width. */
export function dayBlocks(items: CalendarItem[], shortest = 30): DayBlock[] {
  const blocks = scheduleRows(items).filter(({ item }) => item.start).map(({ item, index }): DayBlock => {
    const start = toMinutes(item.start);
    const end = item.end ? toMinutes(item.end) : start + 60;
    const top = Math.min(start, DAY - shortest);
    return { item, index, top, height: Math.max(shortest, Math.min(DAY, end) - top), column: 0, columns: 1 };
  });
  let group: DayBlock[] = [];
  let ends: number[] = [];
  const close = () => { for (const block of group) block.columns = ends.length; group = []; ends = []; };
  for (const block of blocks) {
    if (group.length && block.top >= Math.max(...ends)) close();
    const free = ends.findIndex(end => end <= block.top);
    block.column = free < 0 ? ends.length : free;
    ends[block.column] = block.top + block.height;
    group.push(block);
  }
  close();
  return blocks;
}

/** The hours to draw: the usual day, and longer when something is planned outside it. */
export function dayHours(blocks: DayBlock[], from = 8, to = 20): [number, number] {
  return [
    Math.min(from, ...blocks.map(block => Math.floor(block.top / 60))),
    Math.max(to, ...blocks.map(block => Math.ceil((block.top + block.height) / 60))),
  ];
}
