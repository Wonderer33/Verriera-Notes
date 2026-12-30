import { starterDaily, starterFocus } from '../lib/starter';
import { appConfirm, DialogHeading } from './AppDialog';
import { clockKey, clockRange, clockSummary, clockTime, dateText, weekOrder, weekPosition } from '../lib/clock';
import { emptyItem, readItems, toMinutes, toTime, type CalendarItem } from '../lib/calendar';
import React from 'react';
import { CalendarDays, Pencil, Plus, CheckSquare, ChevronLeft, ChevronRight, Eraser, FileText, Mic, MoreHorizontal, Network, Save, Share2, Trash2, X } from 'lucide-react';
import type { Channel, DailyNote, DayHeat, Memo, StatsData, UILanguage } from '../types';
import { api, saveCalendarItems } from '../api';
import { formatDateHeading, formatTimeShort, toIsoDate } from '../lib/tts';
import { plainText, taskRows, toggleTaskLine } from '../lib/tasks';
import { MarkdownView } from './MarkdownView';
import { useColumnResize } from '../lib/useColumnResize';
import { localeOf, t, weekdaysShort } from '../lib/i18n';
import { keyLetter } from '../lib/keys';
import { downloadSharePack } from './SharePackModal';
import { MicField } from './MicButton';
import { TimeInput } from './TimeInput';
import { DaySchedule, type PlanDraft } from './DaySchedule';
import { EntryContextMenu } from './EntryContextMenu';

type PlannedTask = { date: string; title: string; start: string; end: string };

/** What an entry says: its text, the words of a voice note, and its files. */
function EntryBody({ memo, lang, children }: { memo: Memo; lang: UILanguage; children: React.ReactNode }) {
  const spoken = (memo.transcriptCorrection || memo.transcript || '').trim();
  const status = memo.transcriptStatus;
  const waiting = status === 'queued' || status === 'transcribing';
  const note = waiting ? t(lang, 'transcribingLabel') : status === 'empty' ? t(lang, 'transcriptEmpty') : memo.transcriptError;
  return (
    <>
      {memo.body.trim() && children}
      {(memo.audio || spoken) && !(spoken && memo.body.includes(spoken)) && (
        <div className="cal-voice">
          <Mic size={12} aria-label={t(lang, 'transcriptLabel')} />
          {spoken ? <div className="transcript-text">{spoken}</div> : (
            <div>
              {note && <div className="cal-status">{note}</div>}
              {memo.audio && !waiting && <audio controls src={memo.audio} preload="none" />}
            </div>
          )}
        </div>
      )}
      {memo.attachments?.length > 0 && (
        <div className="cal-files">
          {memo.attachments.map((file, i) => (
            <a key={i} href={file.url} target="_blank" rel="noreferrer">
              {file.mime?.startsWith('image/') ? <img src={file.url} alt={file.name} loading="lazy" /> : file.name}
            </a>
          ))}
        </div>
      )}
    </>
  );
}

interface CalendarViewProps {
  lang: UILanguage;
  heatmap: Record<string, DayHeat>;
  memos: Memo[];
  channels: Channel[];
  selectedDate: string;
  initialKind?: CalendarItem['kind'];
  onSelectDate: (date: string) => void;
  onOpenChannel: (slug: string) => void;
  onUpdateMemo: (id: string, patch: Partial<Memo>) => Promise<void>;
  onStatsChange?: (stats: StatsData) => void;
  onClearDates: (dates: string[], includeEntries: boolean) => Promise<{ clearedEntries: number }>;
  onWikilink: (target: string) => void;
  onTag: (tag: string) => void;
  onToast: (msg: string) => void;
}

export const CalendarView: React.FC<CalendarViewProps> = ({
  lang,
  heatmap,
  memos,
  channels,
  selectedDate,
  initialKind,
  onSelectDate,
  onOpenChannel,
  onUpdateMemo,
  onStatsChange,
  onClearDates,
  onWikilink,
  onTag,
  onToast,
}) => {
  const [cursor, setCursor] = React.useState(() => {
    const d = new Date(`${selectedDate}T12:00:00`);
    return Number.isNaN(d.getTime()) ? new Date() : new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [daily, setDaily] = React.useState<DailyNote | null>(null);
  const [draft, setDraft] = React.useState(emptyItem);
  const [editing, setEditing] = React.useState<number | null>(null);
  const [allDay, setAllDay] = React.useState(true);
  const pendingKind = React.useRef(initialKind);
  const titleRef = React.useRef<HTMLInputElement>(null);
  const [plan, showPlan] = React.useState<PlanDraft | null>(null);
  const planNow = React.useRef<PlanDraft | null>(null);
  const setPlan = (next: PlanDraft | null) => { planNow.current = next; showPlan(next); };
  // The open day as last saved. Saves run one after the other, each on the result of the one before.
  const book = React.useRef<{ day: DailyNote | null }>({ day: null });
  const queue = React.useRef<Promise<unknown>>(Promise.resolve());
  const waiting = React.useRef(0);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null);
  const closeMenu = React.useCallback(() => setMenu(null), []);
  const detailsRef = React.useRef<HTMLDivElement>(null);
  const resetDraft = () => {
    setAllDay(true);
    setDraft(emptyItem);
    setEditing(null);
  };
  const [includeEntries, setIncludeEntries] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [clearModal, setClearModal] = React.useState<'day' | 'week' | null>(null);
  const [clearing, setClearing] = React.useState(false);
  const layoutRef = React.useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    const layout = layoutRef.current!;
    const measure = () => setLayoutWidth(layout.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);
  const maxNotesWidth = Math.max(280, Math.min(layoutWidth - 321, Math.round(window.innerWidth * 0.58)));
  const calResize = useColumnResize({
    storageKey: 'atrium.calRightWidth',
    defaultSize: Math.max(280, Math.round(layoutWidth * 0.423)),
    min: 280,
    max: maxNotesWidth,
    direction: 'right',
  });

  const today = toIsoDate(new Date());
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDow = weekPosition(new Date(year, month, 1));
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const ready = daily?.date === selectedDate;
  React.useEffect(() => {
    let current = true;
    const mine = book.current = { day: null as DailyNote | null };
    setDaily(null);
    setIncludeEntries(false);
    api
      .getDaily(selectedDate)
      .then((d) => {
        if (!current) return;
        mine.day = d;
        setDaily(d);
        resetDraft();
        setPlan(null);
        setSelected(null);
        if (pendingKind.current) {
          setDraft({ ...emptyItem, kind: pendingKind.current });
          pendingKind.current = undefined;
          requestAnimationFrame(() => titleRef.current?.focus());
        }
      })
      .catch((err) => { if (current) onToast(err.message); });
    return () => {
      current = false;
      void addPlanNow.current(); // another day or another page: keep what was written here
    };
  }, [selectedDate]);

  const items = React.useMemo(() => ready ? readItems(daily) : [], [daily, ready]);
  const displayItems = React.useMemo(() => items.map(item => item.kind === 'note'
    ? { ...item, ...starterDaily(lang, selectedDate, item.title, item.body) } : item), [items, selectedDate, lang]);
  const original = editing === null ? emptyItem : displayItems[editing];
  const draftDirty = Object.keys(emptyItem).some(key => {
    const field = key as keyof CalendarItem;
    return draft[field] !== original?.[field];
  });
  const canDiscard = async (unsaved = draftDirty) => !unsaved || appConfirm({
    title: t(lang, 'calDiscard'), message: dateText(selectedDate), cancelText: t(lang, 'cancel'),
  });
  const selectDay = async (date: string) => {
    if (date !== selectedDate && !saving && await canDiscard()) onSelectDate(date);
  };
  const invalidTime = Boolean(draft.start && draft.end && draft.end <= draft.start);
  const canSave = ready && !saving && !invalidTime && (allDay || draft.start !== '') &&
    Boolean(draft.title.trim() || (draft.kind === 'note' && draft.body.trim()));

  const persist = (change: (items: CalendarItem[]) => CalendarItem[], reset = true): Promise<boolean> => {
    const mine = book.current;
    waiting.current++;
    setSaving(true);
    const run = queue.current.then(() => saveChange(mine, change, reset)).finally(() => { if (!--waiting.current) setSaving(false); });
    queue.current = run;
    return run;
  };
  const saveChange = async (mine: { day: DailyNote | null }, change: (items: CalendarItem[]) => CalendarItem[], reset: boolean) => {
    if (!mine.day) return false;
    try {
      const saved = await saveCalendarItems(mine.day, change(readItems(mine.day)));
      if (!saved) {
        onToast(t(lang, 'calChanged'));
        return false;
      }
      const { stats, ...data } = saved;
      mine.day = data;
      if (book.current === mine) setDaily(data);
      if (reset) resetDraft();
      if (stats) onStatsChange?.(stats);
      return true;
    } catch (err: any) {
      onToast(err.message);
      return false;
    }
  };

  const toggle = async (index: number) => {
    const done = !items[index].done;
    // Keep an open edit of the same task in step, so saving it does not undo the tick.
    if (await persist((list) => list.map((x, i) => i === index ? { ...x, done } : x), false) && editing === index) setDraft((d) => ({ ...d, done }));
  };

  const addPlan = async () => {
    const plan = planNow.current;
    const title = plan?.title.trim();
    setPlan(null);
    if (!plan || !title) return;
    const mine = book.current;
    const end = plan.kind === 'event' && plan.start ? toTime(toMinutes(plan.start) + 60) : '';
    const saved = await persist((list) => [...list, { ...emptyItem, kind: plan.kind, title, start: plan.start, end }], false);
    // Not saved: show the text again, unless something else is being written by now.
    if (!saved && book.current === mine && !planNow.current?.title.trim()) setPlan(plan);
  };
  const addPlanNow = React.useRef(addPlan);
  addPlanNow.current = addPlan;

  const select = (index: number) => {
    setSelected(selected === index ? null : index);
    // On a phone the details are below the schedule.
    if (selected !== index) requestAnimationFrame(() => detailsRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };

  const confirmDelete = (date: string, item: Pick<CalendarItem, 'kind' | 'title' | 'start' | 'end'> & { body?: string }) => {
    const body = item.body ?? '';
    return appConfirm({
      context: <><CalendarDays size={16} aria-hidden />{t(lang, item.kind)} · {dateText(date)} {clockRange(item)}</>,
      title: item.title ? t(lang, 'deleteNamed').replace('{name}', () => item.title) : t(lang, 'confirmDeleteMemo'),
      preview: !item.title ? body.slice(0, 120) + (body.length > 120 ? '…' : '') : undefined,
      message: t(lang, 'calendarDeleteImpact'),
      danger: true, confirmText: t(lang, 'delete'), cancelText: t(lang, 'cancel') });
  };
  const removeItem = async (index: number) => {
    if (await confirmDelete(selectedDate, displayItems[index]) && await persist((list) => list.filter((_, i) => i !== index), false)) setSelected(null);
  };

  /** Ticks or deletes a task of the open-tasks list, which can be on another day. */
  const changePlanned = async (task: PlannedTask, remove = false) => {
    if (saving) return;
    const same = (x: CalendarItem) => x.kind === 'task' && !x.done && x.title.trim() === task.title && x.start === task.start && x.end === task.end;
    if (task.date === selectedDate) {
      const index = items.findIndex(same);
      if (index >= 0) await (remove ? removeItem(index) : toggle(index));
      return;
    }
    if (remove && !await confirmDelete(task.date, { ...task, kind: 'task' })) return;
    setSaving(true);
    try {
      const day = await api.getDaily(task.date);
      const list = readItems(day);
      const index = list.findIndex(same);
      const saved = index >= 0 && await saveCalendarItems(day, remove
        ? list.filter((_, i) => i !== index) : list.map((x, i) => i === index ? { ...x, done: true } : x));
      if (!saved) onToast(t(lang, 'calChanged'));
      else if (saved.stats) onStatsChange?.(saved.stats);
    } catch (err: any) {
      onToast(err.message);
    } finally {
      setSaving(false);
    }
  };

  const submit = () => {
    if (!canSave) return;
    const item = { ...draft, title: draft.title.trim(), body: draft.body.trimEnd() };
    if (editing !== null) {
      if (item.title === original.title) item.title = items[editing].title;
      if (item.body === original.body) item.body = items[editing].body;
    }
    void persist((list) => editing === null ? [...list, item] : list.map((x, i) => i === editing ? item : x));
  };

  const dayMemos = React.useMemo(
    () => memos.filter((m) => m.date === selectedDate),
    [memos, selectedDate]
  );

  // The dates of the week containing selectedDate
  const weekDates = React.useMemo(() => {
    const base = new Date(`${selectedDate}T12:00:00`);
    if (Number.isNaN(base.getTime())) return [selectedDate];
    const first = new Date(base);
    first.setDate(base.getDate() - weekPosition(base));
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(first);
      d.setDate(first.getDate() + i);
      return toIsoDate(d);
    });
  }, [selectedDate, clockKey()]);

  const weekMemosCount = React.useMemo(() => {
    const set = new Set(weekDates);
    return memos.filter((m) => !m.offline && set.has(m.date)).length;
  }, [memos, weekDates]);

  const handleConfirmClear = async (includeEntries: boolean) => {
    if (!clearModal) return;
    const dates = clearModal === 'day' ? [selectedDate] : weekDates;
    setClearing(true);
    try {
      const res = await onClearDates(dates, includeEntries);
      if (dates.includes(selectedDate)) {
        resetDraft();
        setPlan(null);
        setSelected(null);
        if (book.current.day) setDaily(book.current.day = { ...book.current.day, focus: '', body: '' });
      }
      const label = clearModal === 'day' ? dateText(selectedDate) : `${dateText(weekDates[0])} – ${dateText(weekDates[6])}`;
      onToast(
        includeEntries
          ? `${t(lang, 'clearedSchedule')} (${label} · ${res.clearedEntries} ${t(lang, 'memos').toLowerCase()})`
          : `${t(lang, 'clearedSchedule')} (${label})`
      );
      setClearModal(null);
    } catch (err: any) {
      onToast(err.message || t(lang, 'actionFailed'));
    } finally {
      setClearing(false);
    }
  };

  const openTasks = React.useMemo(() => taskRows(memos).filter((x) => !x.done), [memos]);
  const plannedTasks = React.useMemo(() => Object.entries(heatmap)
    .flatMap(([date, day]) => (day.openTasks || []).map((task): PlannedTask => ({ ...task, date })))
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)), [heatmap]);
  const taskCount = openTasks.length + plannedTasks.length;

  const chMap = Object.fromEntries(channels.map((c) => [c.id, c]));
  const monthLabel = cursor.toLocaleDateString(localeOf(lang), { month: 'long', year: 'numeric' });
  const dow = weekOrder().map((day) => weekdaysShort(lang)[day]);

  const itemCard = (item: CalendarItem, index: number) => (
    <article className="memo-card cal-item" key={index}>
      <div className="cal-row">
        {item.kind === 'task' && (
          <input type="checkbox" checked={item.done} aria-label={item.title}
            disabled={saving || editing === index}
            onChange={() => toggle(index)} />
        )}
        <span style={{ flex: 1, color: 'var(--accent)' }}>
          {t(lang, item.kind)} {clockRange(item) || (item.kind !== 'note' && t(lang, 'calAllDay'))}
        </span>
        <button className="icon-btn" title={t(lang, 'edit')} disabled={saving}
          onClick={async () => {
            if (!await canDiscard(draftDirty)) return;
            setAllDay(!item.start);
            setDraft(item);
            setEditing(index);
            titleRef.current?.focus();
          }}><Pencil size={14} /></button>
        <button className="icon-btn" title={t(lang, 'delete')} disabled={saving || editing !== null}
          onClick={() => void removeItem(index)}><Trash2 size={14} /></button>
      </div>
      {item.title && <strong style={{ textDecoration: item.done ? 'line-through' : undefined }}>{item.title}</strong>}
      {item.body && <MarkdownView text={item.body} onWikilink={onWikilink} onTag={onTag} onChannel={onOpenChannel} />}
    </article>
  );

  const cells: (number | null)[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  return (
    <div ref={layoutRef} className="cal-layout">
      {/* Left: Month Calendar Grid */}
      <div className="cal-left">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CalendarDays size={18} style={{ color: 'var(--accent)' }} />
            <h2 style={{ margin: 0, fontSize: 18, letterSpacing: '-0.02em' }}>{monthLabel}</h2>
          </div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button type="button" className="btn" style={{ height: 28 }} onClick={() => {
              const now = new Date();
              setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
              selectDay(toIsoDate(now));
            }}>
              {t(lang, 'today')}
            </button>
            <button type="button" className="icon-btn" onClick={() => setCursor(new Date(year, month - 1, 1))}>
              <ChevronLeft size={16} />
            </button>
            <button type="button" className="icon-btn" onClick={() => setCursor(new Date(year, month + 1, 1))}>
              <ChevronRight size={16} />
            </button>
            <button type="button" className="icon-btn" title={t(lang, 'more')} aria-label={t(lang, 'more')} aria-haspopup="menu"
              disabled={saving} onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setMenu({ x: box.right - 214, y: box.bottom + 4 });
              }}>
              <MoreHorizontal size={16} />
            </button>
            {menu && <EntryContextMenu x={menu.x} y={menu.y} label={t(lang, 'more')} backLabel={t(lang, 'menuBack')} onClose={closeMenu}
              items={(['day', 'week'] as const).map((span) => ({
                key: span, label: t(lang, span === 'day' ? 'clearDay' : 'clearWeek'), icon: <Eraser size={14} />, danger: true,
                run: async () => { if (await canDiscard()) setClearModal(span); },
              }))} />}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6, marginTop: 14 }}>
          {dow.map((d) => (
            <div key={d} style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', fontWeight: 600 }}>
              {d}
            </div>
          ))}
        </div>

        <div className="cal-month-grid">
          {cells.map((day, i) => {
            if (day === null) return <div key={`e_${i}`} />;
            const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            const heat = heatmap[iso];
            const preview = clockSummary(starterFocus(lang, heat?.dailyFocus || ''));
            const isToday = iso === today;
            const isSel = iso === selectedDate;
            return (
              <button
                key={iso}
                type="button"
                className={`cal-day-card ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}`}
                aria-label={iso} aria-pressed={isSel} onClick={() => selectDay(iso)}
              >
                <div style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: isToday ? 700 : 500, color: isToday ? 'var(--accent)' : 'var(--text-primary)' }}>
                    {day}
                  </span>
                  {heat?.count ? (
                    <span style={{ fontSize: 10, padding: '0 5px', borderRadius: 99, background: 'var(--accent-soft)', color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
                      {heat.count}
                    </span>
                  ) : null}
                </div>
                {heat?.hasDaily && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 10.2,
                      color: 'var(--accent)',
                      marginTop: 2,
                      maxWidth: '100%',
                      overflow: 'hidden',
                    }}
                    title={preview || t(lang, 'dailyNote')}
                  >
                    <FileText size={10} style={{ flexShrink: 0 }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {preview || t(lang, 'dailyNote')}
                    </span>
                  </div>
                )}
                {heat && (heat.voice > 0 || heat.sketch > 0 || heat.tasks > 0) && (
                  <div style={{ display: 'flex', gap: 4, marginTop: 'auto' }}>
                    {heat.voice > 0 && <span className="memo-badge voice" style={{ fontSize: 9.5 }}><Mic size={9} />{heat.voice}</span>}
                    {heat.sketch > 0 && <span className="memo-badge sketch" style={{ fontSize: 9.5 }}><Network size={9} />{heat.sketch}</span>}
                    {heat.tasks > 0 && <span className="memo-badge pin" style={{ fontSize: 9.5 }}><CheckSquare size={9} />{heat.tasks}</span>}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        <DaySchedule
          key={selectedDate}
          lang={lang}
          heading={dateText(selectedDate, { weekday: 'long', month: 'long', year: false })}
          items={items}
          isToday={selectedDate === today}
          disabled={!ready || saving}
          plan={plan}
          selected={selected}
          onPlan={setPlan}
          onAdd={addPlan}
          onToggle={toggle}
          onSelect={select}
          onRemove={editing === null ? (index) => void removeItem(index) : undefined}
        />

        {/* Open tasks from the calendar and from every room */}
        <div className="cal-open-tasks">
          <h3 style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-muted)', marginBottom: 8 }}>
            {t(lang, 'openTasksAll')} ({taskCount})
          </h3>
          {taskCount === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{t(lang, 'allCaughtUp')}</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {plannedTasks.map((task, idx) => (
                <div key={`${task.date}_${task.start}_${idx}`} className="cal-open-task">
                  <input type="checkbox" checked={false} disabled={saving} aria-label={task.title}
                    style={{ accentColor: 'var(--accent)', cursor: 'pointer' }} onChange={() => void changePlanned(task)} />
                  <span style={{ flex: 1 }}>{task.title}</span>
                  <button type="button" className="memo-badge" style={{ border: 0, cursor: 'pointer' }} onClick={() => {
                    const day = new Date(`${task.date}T12:00:00`);
                    setCursor(new Date(day.getFullYear(), day.getMonth(), 1));
                    void selectDay(task.date);
                  }}>
                    <CalendarDays size={10} /> {dateText(task.date)} {clockTime(task.start)}
                  </button>
                  <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} title={t(lang, 'delete')} aria-label={`${t(lang, 'delete')} · ${task.title}`}
                    disabled={saving || (task.date === selectedDate && editing !== null)} onClick={() => void changePlanned(task, true)}><X size={13} /></button>
                </div>
              ))}
              {openTasks.map((t, idx) => (
                <div key={`${t.memo.id}_${t.line}_${idx}`} className="cal-open-task">
                  <input
                    type="checkbox"
                    style={{ accentColor: 'var(--accent)', cursor: 'pointer' }}
                    onChange={() => onUpdateMemo(t.memo.id, { body: toggleTaskLine(t.memo.body, t.line) })}
                  />
                  <span style={{ flex: 1 }}>{plainText(t.text)}</span>
                  <button
                    type="button"
                    className="memo-badge"
                    style={{ border: 0, cursor: 'pointer', color: chMap[t.memo.channel]?.color }}
                    onClick={() => onOpenChannel(t.memo.channel)}
                  >
                    #{chMap[t.memo.channel]?.name || t.memo.channel}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Draggable Split Handle */}
      <div
        className={`split-handle ${calResize.dragging ? 'dragging' : ''}`}
        title={t(lang, 'tipResize')}
        onPointerDown={calResize.onPointerDown}
        onDoubleClick={calResize.reset}
      />

      {/* Right: Selected Day Journal & Memos */}
      <div className="cal-right" style={{ width: Math.min(calResize.size, maxNotesWidth) }}>
        <div>
          <div style={{ fontSize: 11, color: 'var(--accent)', fontFamily: 'var(--font-mono)', marginBottom: 2 }}>
            {t(lang, 'dailyNote')} · vault/daily/{selectedDate}.md
          </div>
          <h3 style={{ margin: 0, fontSize: 17 }}>
            {formatDateHeading(selectedDate, t(lang, 'today'), t(lang, 'yesterday'))}
          </h3>
        </div>

        {!!heatmap[selectedDate]?.habits?.length && (
          <div className="habit-calendar">
            <span>{t(lang, 'widgetHabits')}</span>
            {heatmap[selectedDate].habits!.map((name, i) => <div key={i}>✓ {name}</div>)}
          </div>
        )}
        {selected !== null && displayItems[selected] && (displayItems[selected].kind !== 'note' || displayItems[selected].start) && (
          <div ref={detailsRef}>{itemCard(displayItems[selected], selected)}</div>
        )}
        <form className="cal-editor" onSubmit={e => { e.preventDefault(); submit(); }}
          onKeyDown={e => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && keyLetter(e) === 's') {
              e.preventDefault();
              submit();
            }
          }}>
          <fieldset disabled={!ready || saving}>
            <div className="cal-row">
              {editing !== null && <strong>{t(lang, 'edit')}</strong>}
              {(['note', 'task', 'event'] as const).map(kind => (
                <button key={kind} type="button" aria-pressed={draft.kind === kind}
                  className={`pill-tab ${draft.kind === kind ? 'active' : ''}`}
                  onClick={() => {
                    if (kind === 'note') setAllDay(true);
                    setDraft({ ...draft, kind,
                      start: kind === 'note' ? '' : draft.start,
                      end: kind === 'note' ? '' : draft.end,
                      done: kind === 'task' && draft.done,
                    });
                  }}>{t(lang, kind)}</button>
              ))}
            </div>
            <MicField value={draft.title} onChange={(title) => setDraft((d) => ({ ...d, title }))} field={titleRef} line>
              <input ref={titleRef} className="field-input" aria-label={t(lang, 'calTitle')}
                placeholder={t(lang, 'calTitle')} value={draft.title}
                onChange={e => setDraft({ ...draft, title: e.target.value })} />
            </MicField>
            {draft.kind !== 'note' && (
              <>
                <label className="cal-row">
                  <input type="checkbox" checked={allDay}
                    onChange={e => {
                      setAllDay(e.target.checked);
                      setDraft({ ...draft, start: e.target.checked ? '' : '09:00', end: '' });
                    }} />
                  {t(lang, 'calAllDay')}
                </label>
                {!allDay && (
                  <div className="cal-row">
                    <label className="field-label">{t(lang, 'calStart')}
                      <TimeInput lang={lang} className="field-input" value={draft.start}
                        onChange={(start) => setDraft({ ...draft, start })} />
                    </label>
                    <label className="field-label">{t(lang, 'calEnd')}
                      <TimeInput lang={lang} className="field-input" value={draft.end}
                        onChange={(end) => setDraft({ ...draft, end })} />
                    </label>
                  </div>
                )}
                {invalidTime && <span role="alert">{t(lang, 'calInvalid')}</span>}
              </>
            )}
            <MicField value={draft.body} onChange={(body) => setDraft((d) => ({ ...d, body }))}>
              <textarea className="field-textarea" rows={3} aria-label={t(lang, 'calDetails')}
                placeholder={t(lang, 'calDetails') + ' · Markdown, [[…]]'} value={draft.body}
                onChange={e => setDraft({ ...draft, body: e.target.value })} />
            </MicField>
            <div className="cal-row" style={{ justifyContent: 'flex-end' }}>
              {(editing !== null || draftDirty) && (
                <button type="button" className="btn btn-ghost" onClick={resetDraft}>{t(lang, 'cancel')}</button>
              )}
              <button type="submit" className="btn btn-primary" disabled={!canSave}>
                {editing === null ? <Plus size={14} /> : <Save size={14} />}
                {saving ? t(lang, 'saving') : editing === null ? t(lang, 'calAdd') : t(lang, 'save')}
              </button>
            </div>
          </fieldset>
        </form>

        {displayItems.map((item, index) => item.kind === 'note' && !(item.start && index === selected) && itemCard(item, index))}

        <div className="cal-row">
          <label style={{ flex: 1, minWidth: 140 }}>
            <input type="checkbox" checked={includeEntries} onChange={(e) => setIncludeEntries(e.target.checked)} />
            {t(lang, 'shareDayEntries')}
          </label>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              try {
                const res = await api.shareExport({
                  title: `day-${selectedDate}`,
                  dailies: [selectedDate],
                  dailyWithMemos: includeEntries ? [selectedDate] : [],
                  includeAttachments: includeEntries,
                });
                if (!await downloadSharePack(res, lang)) return;
                onToast(t(lang, 'toastDownloaded').replace('{name}', () => res.filename));
              } catch (err: any) {
                onToast(err.message);
              }
            }}
          >
            <Share2 size={13} /> {t(lang, 'shareBtn')}
          </button>
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-muted)', marginBottom: 8 }}>
            {t(lang, 'entriesOn')} {dateText(selectedDate)} ({dayMemos.length})
          </div>
          {dayMemos.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{t(lang, 'noMemosDate')}</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {dayMemos.map((m) => (
                <div key={m.id} className="memo-card" style={{ padding: '10px 12px' }}>
                  <div className="memo-meta">
                    <button
                      type="button"
                      className="memo-badge"
                      style={{ border: 0, cursor: 'pointer', color: chMap[m.channel]?.color }}
                      onClick={() => onOpenChannel(m.channel)}
                    >
                      #{chMap[m.channel]?.name || m.channel}
                    </button>
                    <span className="memo-time">{formatTimeShort(m.created)}</span>
                  </div>
                  <EntryBody memo={m} lang={lang}>
                    <MarkdownView
                      text={m.body}
                      onWikilink={onWikilink}
                      onTag={onTag}
                      onChannel={onOpenChannel}
                      onToggleTask={(lineIdx) => onUpdateMemo(m.id, { body: toggleTaskLine(m.body, lineIdx) })}
                    />
                  </EntryBody>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Native Clear Schedule Modal (Day / Week) */}
      {clearModal && (
        <div className="modal-backdrop" onClick={() => !clearing && setClearModal(null)}>
          <div className="modal-card context-confirm bulk-confirm" role="alertdialog" aria-modal="true" aria-label={t(lang, 'clearSchedule')} style={{ width: 'min(450px, 100%)' }} onClick={e => e.stopPropagation()}
            onKeyDown={e => { if (!clearing && e.key === 'Escape') setClearModal(null); }}>
            <DialogHeading context={<><CalendarDays size={16} aria-hidden />
              {clearModal === 'day' ? dateText(selectedDate) : dateText(weekDates[0]) + ' – ' + dateText(weekDates[6])}</>}
              title={t(lang, 'clearSchedule')} cancelText={t(lang, 'cancel')} onCancel={() => !clearing && setClearModal(null)} />
            <div className="modal-body">
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`pill-tab ${clearModal === 'day' ? 'active' : ''}`}
                  onClick={() => setClearModal('day')}
                >
                  {t(lang, 'clearDay')}
                </button>
                <button
                  type="button"
                  className={`pill-tab ${clearModal === 'week' ? 'active' : ''}`}
                  onClick={() => setClearModal('week')}
                >
                  {t(lang, 'clearWeek')}
                </button>
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {t(lang, 'clearScheduleImpact').replace('{count}', String(clearModal === 'day'
                  ? dayMemos.filter(m => !m.offline).length : weekMemosCount))}
              </div>
              <div className="bulk-confirm-actions">
                <button type="button" className="btn btn-ghost" autoFocus disabled={clearing} onClick={() => setClearModal(null)}>
                  {t(lang, 'cancel')}
                </button>
                <button type="button" className="btn" disabled={clearing} onClick={() => handleConfirmClear(false)}>
                  {t(lang, 'calClear')}
                </button>
                <button type="button" className="btn btn-danger" disabled={clearing} onClick={() => handleConfirmClear(true)}>
                  <Trash2 size={13} /> {t(lang, 'calClearAll')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
