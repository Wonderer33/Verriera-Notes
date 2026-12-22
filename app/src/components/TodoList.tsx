import React from 'react';
import { CalendarSync, ChevronDown, ChevronRight, Circle, Flame, MoreHorizontal, Pencil, Plus, Telescope, Trash2 } from 'lucide-react';
import type { Category, Channel, Memo, UILanguage } from '../types';
import { t, type MessageKey } from '../lib/i18n';
import {
  TASK_TAGS, addTaskUnder, editTaskText, newTaskBody, plainText, removeTaskLine, setTaskTag, toggleTaskLine,
  type TaskRow, type TaskTag,
} from '../lib/tasks';
import { appConfirm } from './AppDialog';
import { EntryContextMenu, type MenuEntry } from './EntryContextMenu';
import { renderInline } from './MarkdownView';
import { MicButton } from './MicButton';

const TAG_LABEL: Record<TaskTag, MessageKey> = { hot: 'tagHot', daily: 'tagDaily', horizon: 'tagHorizon' };
const TAG_HINT: Record<TaskTag, MessageKey> = { hot: 'tagHotHint', daily: 'tagDailyHint', horizon: 'tagHorizonHint' };
const TAG_ICON = { hot: Flame, daily: CalendarSync, horizon: Telescope };

export function HotBadge({ lang }: { lang: UILanguage }) {
  return <span className="todo-hot" title={t(lang, 'tagHotHint')}>{t(lang, 'tagHot')}</span>;
}

/** The writing line for tasks. More than one line makes a list with a title. */
export function TaskInput({ lang, onAdd, children }: {
  lang: UILanguage;
  onAdd: (body: string) => Promise<boolean>;
  children?: React.ReactNode;
}) {
  const [text, setText] = React.useState('');
  const [tag, setTag] = React.useState<TaskTag | ''>('');
  const [busy, setBusy] = React.useState(false);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const many = text.trim().includes('\n');
  React.useLayoutEffect(() => {
    const el = input.current!;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 180) + 'px';
  }, [text]);
  const add = async () => {
    const body = newTaskBody(text, tag || null);
    if (!body || busy) return;
    setBusy(true);
    try {
      if (await onAdd(body)) { setText(''); setTag(''); }
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };
  return (
    <form className="todo-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <div className="todo-write">
        <textarea ref={input} rows={1} value={text} aria-label={t(lang, 'addTaskPh')} placeholder={t(lang, 'addTaskPh')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void add(); }
          }} />
        <MicButton value={text} onChange={setText} field={input} line disabled={busy} />
      </div>
      <div className="todo-add-opts">
        {children}
        <select className="todo-pick" aria-label={t(lang, 'taskTag')} title={t(lang, 'taskTag')} value={tag}
          onChange={(e) => setTag(e.target.value as TaskTag | '')}>
          <option value="">{t(lang, 'tagNone')}</option>
          {TASK_TAGS.map((k) => <option key={k} value={k}>{t(lang, TAG_LABEL[k])} · {t(lang, TAG_HINT[k])}</option>)}
        </select>
        <button type="submit" className="btn" disabled={busy || !text.trim()}>{t(lang, 'addTask')}</button>
      </div>
      {(many || (text && !text.includes('\n'))) && (
        <div className={`todo-tip ${many ? '' : 'keys'}`}>{t(lang, many ? 'todoListTip' : 'todoEnterTip')}</div>
      )}
    </form>
  );
}

/** The list at the top of a to-do room: this section's tasks, grouped by tag. */
export function TodoList({ lang, room, category, channels, rows, onAdd, onUpdateMemo, onDeleteMemo, onShowHome, onOpenChannel, onWikilink, onTag }: {
  lang: UILanguage;
  room: Channel;
  category?: Category;
  channels: Channel[];
  rows: TaskRow[];
  onAdd: (body: string) => Promise<boolean>;
  onUpdateMemo: (id: string, patch: Partial<Memo>) => Promise<void>;
  onDeleteMemo: (id: string) => Promise<void>;
  onShowHome: (show: boolean) => void;
  onOpenChannel: (id: string) => void;
  onWikilink: (target: string) => void;
  onTag: (tag: string) => void;
}) {
  const [menu, setMenu] = React.useState<{ x: number; y: number; row: TaskRow; title: boolean } | null>(null);
  const closeMenu = React.useCallback(() => setMenu(null), []);
  // The row being rewritten, or the row a new task is being added under.
  type Typing = { key: string; mode: 'edit' | 'add'; text: string } | null;
  const [typing, showTyping] = React.useState<Typing>(null);
  // Also in a ref: Enter closes the field, and the blur that follows must not save a second time.
  const typingNow = React.useRef<Typing>(null);
  const setTyping = (next: Typing) => { typingNow.current = next; showTyping(next); };
  const [showDone, setShowDone] = React.useState(false);
  const keyOf = (row: TaskRow) => `${row.memo.id}:${row.line}`;
  const change = (row: TaskRow, body: string) => {
    if (body !== row.memo.body) void onUpdateMemo(row.memo.id, { body });
  };

  const finishTyping = (row: TaskRow, save: boolean) => {
    const now = typingNow.current;
    setTyping(null);
    if (!save || !now?.text.trim()) return;
    change(row, now.mode === 'edit' ? editTaskText(row.memo.body, row.line, now.text) : addTaskUnder(row.memo.body, row.line, now.text));
  };

  const remove = async (row: TaskRow) => {
    const rest = removeTaskLine(row.memo.body, row.line);
    // The last task takes its entry with it, with the usual confirmation or Undo.
    if (!rest && !row.memo.attachments.length && !row.memo.audio) { await onDeleteMemo(row.memo.id); return; }
    if (await appConfirm({
      title: t(lang, 'deleteNamed').replace('{name}', () => plainText(row.text)), message: t(lang, 'taskDeleteImpact'),
      danger: true, confirmText: t(lang, 'delete'), cancelText: t(lang, 'cancel'),
    })) change(row, rest);
  };

  const menuItems = ({ row, title }: { row: TaskRow; title: boolean }): MenuEntry[] => {
    const line = title ? row.headingLine! : row.line;
    const items: MenuEntry[] = TASK_TAGS.map((tag) => {
      const Icon = TAG_ICON[tag];
      return {
        key: tag, label: `${t(lang, TAG_LABEL[tag])} · ${t(lang, TAG_HINT[tag])}`, icon: <Icon size={14} />,
        disabled: !title && row.tag === tag, run: () => change(row, setTaskTag(row.memo.body, line, tag)),
      };
    });
    items.push(
      { key: 'none', label: t(lang, 'tagNone'), icon: <Circle size={14} />, run: () => change(row, setTaskTag(row.memo.body, line, null)) },
      'sep',
      { key: 'add', label: t(lang, 'todoAddUnder'), icon: <Plus size={14} />, run: () => setTyping({ key: keyOf(row), mode: 'add', text: '' }) },
    );
    if (!title) items.push(
      { key: 'edit', label: t(lang, 'edit'), icon: <Pencil size={14} />, run: () => setTyping({ key: keyOf(row), mode: 'edit', text: row.text }) },
      'sep',
      { key: 'delete', label: t(lang, 'delete'), icon: <Trash2 size={14} />, danger: true, run: () => void remove(row) },
    );
    return items;
  };
  const menuButton = (row: TaskRow, title: boolean) => (
    <button type="button" className="icon-btn todo-more" title={t(lang, 'taskOptions')}
      aria-label={`${t(lang, 'taskOptions')}: ${plainText(title ? row.heading : row.text)}`}
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        setMenu({ row, title, x: box.right - 210, y: box.bottom + 4 });
      }}><MoreHorizontal size={14} /></button>
  );
  const field = (row: TaskRow) => (
    <input className="todo-edit" autoFocus value={typing!.text} aria-label={t(lang, 'addTaskPh')} placeholder={t(lang, 'addTaskPh')}
      onChange={(e) => setTyping({ ...typing!, text: e.target.value })}
      onBlur={() => finishTyping(row, true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); finishTyping(row, true); }
        if (e.key === 'Escape') { e.preventDefault(); finishTyping(row, false); }
      }} />
  );
  const inline = (text: string, key: string) => renderInline(text, { onWikilink, onTag, onChannel: onOpenChannel }, key);

  const renderRows = (list: TaskRow[]) => list.map((row, i) => {
    const key = keyOf(row);
    const before = list[i - 1];
    const newList = row.headingLine !== null && (before?.memo.id !== row.memo.id || before.headingLine !== row.headingLine);
    const writing = typing?.key === key ? typing.mode : null;
    const from = row.memo.channel === room.id ? null : channels.find((c) => c.id === row.memo.channel);
    return (
      <React.Fragment key={key}>
        {newList && <div className="todo-title"><span>{inline(row.heading, key + '_h')}</span>{menuButton(row, true)}</div>}
        <div className={`todo-row ${row.headingLine !== null ? 'nested' : ''} ${row.done ? 'done' : ''}`}>
          <input type="checkbox" checked={row.done} aria-label={plainText(row.text)}
            onChange={() => change(row, toggleTaskLine(row.memo.body, row.line))} />
          {writing === 'edit' ? field(row) : <span className="todo-text">{inline(row.text, key)}</span>}
          {from && <button type="button" className="hm-ch-link" onClick={() => onOpenChannel(from.id)}>#{from.name}</button>}
          {menuButton(row, false)}
        </div>
        {writing === 'add' && <div className="todo-row nested"><Plus size={13} />{field(row)}</div>}
      </React.Fragment>
    );
  });
  // A list keeps its tasks together, whatever order the rows came in.
  const together = (list: TaskRow[]) => {
    const seen = new Map<string, TaskRow[]>();
    for (const row of list) {
      const id = row.headingLine === null ? keyOf(row) : `${row.memo.id}/${row.headingLine}`;
      seen.set(id, [...(seen.get(id) || []), row]);
    }
    return [...seen.values()].flat();
  };
  const open = rows.filter((x) => !x.done);
  const done = rows.filter((x) => x.done && x.tag !== 'daily');
  const groups: { key: string; label: string; hint?: string; list: TaskRow[] }[] = [
    { key: 'hot', label: t(lang, 'tagHot'), hint: t(lang, 'tagHotHint'), list: open.filter((x) => x.tag === 'hot') },
    { key: 'open', label: t(lang, 'todoOpen'), list: open.filter((x) => !x.tag) },
    // Today's ticked daily tasks stay in view, like the Daily Routine on Home.
    { key: 'daily', label: t(lang, 'tagDaily'), hint: t(lang, 'tagDailyHint'), list: rows.filter((x) => x.tag === 'daily') },
    { key: 'horizon', label: t(lang, 'tagHorizon'), hint: t(lang, 'tagHorizonHint'), list: open.filter((x) => x.tag === 'horizon') },
  ].filter((g) => g.list.length);

  return (
    <section className="todo-list" aria-label={room.name}>
      <TaskInput lang={lang} onAdd={onAdd} />
      {!groups.length && <div className="hm-muted">{t(lang, done.length ? 'allCaughtUp' : 'todoEmpty')}</div>}
      {groups.map((g) => (
        <div key={g.key} className="todo-group">
          <h3>{g.label}{g.hint && <small>{g.hint}</small>}</h3>
          {renderRows(together(g.list))}
        </div>
      ))}
      <div className="todo-foot">
        {done.length > 0 && (
          <button type="button" className="pill-tab" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            {showDone ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{t(lang, 'todoDone')} ({done.length})
          </button>
        )}
        {category && (
          <label className="todo-home">
            <input type="checkbox" checked={category.tasksHome !== false} onChange={(e) => onShowHome(e.target.checked)} />
            {t(lang, 'todoShowHome')}
          </label>
        )}
      </div>
      {showDone && done.length > 0 && <div className="todo-group">{renderRows(together(done))}</div>}
      {menu && <EntryContextMenu x={menu.x} y={menu.y} items={menuItems(menu)} label={t(lang, 'taskOptions')}
        backLabel={t(lang, 'menuBack')} onClose={closeMenu} />}
    </section>
  );
}
