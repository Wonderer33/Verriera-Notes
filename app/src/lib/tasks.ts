// Tasks are plain Markdown checkboxes inside entries. This file reads and changes those lines:
// the #hot, #daily and #horizon tags, lists with a title, daily tasks and tasks per section.
import type { Category, Channel, Memo } from '../types';

export type TaskTag = 'hot' | 'daily' | 'horizon';
export const TASK_TAGS: TaskTag[] = ['hot', 'daily', 'horizon'];

export interface TaskLine {
  line: number;
  done: boolean;
  /** The task without its box, its tag and its daily date. */
  text: string;
  tag: TaskTag | null;
  /** The text line right above a group of tasks: the title of that list. */
  heading: string;
  headingLine: number | null;
}

export interface TaskRow extends TaskLine { memo: Memo }

const BOX = /^(\s*[-*]\s+)\[([ xX])\](\s+|$)(.*)$/;
const TAG = /(^|\s)#(hot|daily|horizon)(?![\p{L}\p{N}_/-])/iu;
const TAGS = new RegExp(TAG.source, 'giu');
// A ticked daily task keeps the day it was done, so it is open again the next day.
// Same mark as the Obsidian Tasks plugin uses.
export const DAY_MARK = /\s*✅ (\d{4}-\d{2}-\d{2})\s*$/;

export function isoToday(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const tagOf = (text: string) => (TAG.exec(text)?.[2].toLowerCase() as TaskTag | undefined) ?? null;
const withoutTags = (text: string) => text.replace(TAGS, '$1').replace(/\s{2,}/g, ' ').trim();

export function parseTasks(body: string, today = isoToday()): TaskLine[] {
  const lines = (body || '').split('\n');
  const out: TaskLine[] = [];
  let title: number | null = null;
  let blanks = 0;
  lines.forEach((line, i) => {
    const box = BOX.exec(line);
    if (!box) {
      if (!line.trim()) { if (++blanks > 1) title = null; }
      else { title = /^\s*(```|---+\s*$)/.test(line) ? null : i; blanks = 0; }
      return;
    }
    blanks = 0;
    const heading = title === null ? '' : lines[title];
    const tag = tagOf(box[4]) ?? tagOf(heading);
    const stamp = tag === 'daily' ? DAY_MARK.exec(box[4])?.[1] : undefined;
    out.push({
      line: i,
      done: box[2] !== ' ' && (!stamp || stamp === today),
      text: withoutTags(tag === 'daily' ? box[4].replace(DAY_MARK, '') : box[4]),
      tag,
      heading: withoutTags(heading.replace(/^\s*(#{1,3}|>|-#|[-*])\s+/, '')),
      headingLine: title,
    });
  });
  return out;
}

/** Text without Markdown marks, for small places such as the boxes on Home. */
export function plainText(text: string) {
  return text
    .replace(/!?\[\[([^\]|]{1,500})(?:\|([^\]]{1,500}))?\]\]/g, (_, target, label) => label || target)
    .replace(/!?\[([^\]]{0,500})\]\([^)\s]{0,4000}\)/g, '$1')
    .replace(/\*\*|__|~~|\|\||`/g, '')
    .trim();
}

function setLine(body: string, line: number, change: (box: RegExpExecArray) => string) {
  const lines = body.split('\n');
  const box = BOX.exec(lines[line] ?? '');
  if (!box) return body;
  lines[line] = change(box);
  return lines.join('\n');
}

export function toggleTaskLine(body: string, line: number, today = isoToday()): string {
  const task = parseTasks(body, today).find((x) => x.line === line);
  if (!task) return body;
  return setLine(body, line, ([, start, , gap, text]) => {
    if (task.tag !== 'daily') return `${start}[${task.done ? ' ' : 'x'}]${gap}${text}`;
    const clean = text.replace(DAY_MARK, '');
    return task.done ? `${start}[ ]${gap}${clean}` : `${start}[x]${gap}${clean} ✅ ${today}`;
  });
}

/** Give a task, or the title of a list, one tag or none. */
export function setTaskTag(body: string, line: number, tag: TaskTag | null, today = isoToday()): string {
  const lines = body.split('\n');
  if (lines[line] === undefined) return body;
  const before = new Map(parseTasks(body, today).map((x) => [x.line, x]));
  const stamp = DAY_MARK.exec(lines[line])?.[0] ?? '';
  const indent = /^\s*/.exec(lines[line])![0];
  lines[line] = indent + withoutTags(lines[line].replace(DAY_MARK, '')) + (tag ? ` #${tag}` : '') + stamp;
  // Keep each task ticked or open as it looked, now that "daily" may have come or gone.
  let next = lines.join('\n');
  for (const task of parseTasks(next, today)) {
    const old = before.get(task.line);
    if (!old || (old.tag === 'daily') === (task.tag === 'daily')) continue;
    next = setLine(next, task.line, ([, start, , gap, text]) => {
      const clean = text.replace(DAY_MARK, '');
      return `${start}[${old.done ? 'x' : ' '}]${gap}${clean}${old.done && task.tag === 'daily' ? ` ✅ ${today}` : ''}`;
    });
  }
  return next;
}

/** Change the words of a task and keep its box, tag and date. */
export function editTaskText(body: string, line: number, text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return body;
  return setLine(body, line, ([, start, mark, gap, old]) => {
    const own = tagOf(old);
    return `${start}[${mark}]${gap}${clean}${own && !tagOf(clean) ? ` #${own}` : ''}${DAY_MARK.exec(old)?.[0] ?? ''}`;
  });
}

/** Add a task to the same list. A single task becomes the title of a new list. */
export function addTaskUnder(body: string, line: number, text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const tasks = parseTasks(body);
  const task = tasks.find((x) => x.line === line);
  if (!clean || !task) return body;
  const lines = body.split('\n');
  if (task.headingLine === null) {
    const old = BOX.exec(lines[line])![4].replace(DAY_MARK, '');
    const alone = tasks.length === 1;
    lines.splice(line, 1, ...(line && lines[line - 1].trim() ? [''] : []), old, `- [ ] ${clean}`, ...(alone ? [] : ['', '']));
    return lines.join('\n').trimEnd();
  }
  const last = tasks.filter((x) => x.headingLine === task.headingLine).pop()!;
  lines.splice(last.line + 1, 0, `- [ ] ${clean}`);
  return lines.join('\n');
}

/** Take one task out. Returns '' when nothing but the title of its list would be left. */
export function removeTaskLine(body: string, line: number): string {
  const tasks = parseTasks(body);
  const task = tasks.find((x) => x.line === line);
  if (!task) return body;
  const lines = body.split('\n');
  const lastOfList = task.headingLine !== null && tasks.filter((x) => x.headingLine === task.headingLine).length === 1;
  const rest = lines.filter((_, i) => i !== line && !(lastOfList && i === task.headingLine));
  if (!rest.join('').trim()) return '';
  // A title can be a whole paragraph of the user's text: drop it only when the entry is otherwise empty.
  return lines.filter((_, i) => i !== line).join('\n').trimEnd();
}

/** One line is one task. With more lines, the first is the title of the list and the rest are its tasks. */
export function newTaskBody(input: string, tag: TaskTag | null = null): string {
  const raw = input.split('\n').map((x) => x.trim()).filter(Boolean);
  const isItem = (x: string) => /^([-*]\s|\d{1,3}[.)]\s|\[[ xX]?\]\s)/.test(x);
  const clean = (x: string) => x.replace(/^([-*]|\d{1,3}[.)])\s+/, '').replace(/^\[[ xX]?\]\s+/, '').trim();
  const tagged = (x: string) => (tag && !tagOf(x) ? `${x} #${tag}` : x);
  if (!raw.length) return '';
  if (raw.length === 1 || isItem(raw[0])) return raw.map((x) => `- [ ] ${tagged(clean(x))}`).join('\n');
  return [tagged(raw[0]), ...raw.slice(1).map((x) => `- [ ] ${clean(x)}`)].join('\n');
}

/** A room used as a section's to-do list: chosen in the room editor, or recognized by its name. */
export function isTodoRoom(room?: Channel | null): boolean {
  if (!room) return false;
  if (typeof room.todo === 'boolean') return room.todo;
  return /^to[\s-]?do([\s-]?lists?)?(-\d+)?$/i.test((room.literalName ? room.name : room.id).trim());
}

export function todoRoomOf(channels: Channel[], category: string) {
  return channels.find((c) => c.category === category && !c.archived && isTodoRoom(c));
}

/** Where "Send to > To-do list" puts a task: the section's list, the only list there is, or the entry's own room. */
export function todoTarget(channels: Channel[], from: string): string {
  const category = channels.find((c) => c.id === from)?.category;
  const own = category === undefined ? undefined : todoRoomOf(channels, category);
  if (own) return own.id;
  const all = channels.filter((c) => !c.archived && isTodoRoom(c));
  return all.length === 1 ? all[0].id : from;
}

/** Tasks of these entries: hot first, then the newest entry first, in the order they were written. */
export function taskRows(memos: Memo[], today = isoToday()): TaskRow[] {
  const rows = [...memos]
    .sort((a, b) => b.created.localeCompare(a.created))
    .flatMap((memo) => (memo.body.includes('[') ? parseTasks(memo.body, today).map((x) => ({ ...x, memo })) : []));
  return [...rows.filter((x) => x.tag === 'hot'), ...rows.filter((x) => x.tag !== 'hot')];
}

export interface TaskSection {
  id: string;
  category?: Category;
  room?: Channel;
  rows: TaskRow[];
}

/** Tasks by section, in sidebar order. Tasks from a room that is gone go into a last section with no category. */
export function taskSections(memos: Memo[], channels: Channel[], categories: Category[], today = isoToday()): TaskSection[] {
  const known = new Set(categories.map((c) => c.id));
  const byRoom = new Map(channels.map((c) => [c.id, known.has(c.category) ? c.category : '']));
  const groups = new Map<string, TaskRow[]>();
  for (const row of taskRows(memos, today)) {
    const id = byRoom.get(row.memo.channel) ?? '';
    groups.set(id, [...(groups.get(id) || []), row]);
  }
  const out: TaskSection[] = categories.map((category) => ({
    id: category.id, category, room: todoRoomOf(channels, category.id), rows: groups.get(category.id) || [],
  }));
  if (groups.has('')) out.push({ id: '', rows: groups.get('')! });
  return out;
}
