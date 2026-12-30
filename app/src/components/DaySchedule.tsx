import React from 'react';
import { CalendarDays, ChevronDown, ChevronUp, FileText, Plus, X } from 'lucide-react';
import type { UILanguage } from '../types';
import { dayBlocks, toMinutes, toTime, type CalendarItem, type DayBlock } from '../lib/calendar';
import { clockHour, clockRange, clockTime, onMinute } from '../lib/clock';
import { t } from '../lib/i18n';
import { MicField } from './MicButton';
import { TimeInput } from './TimeInput';
import './calendar.css';

const HOUR = 44;
/** The hour at the top of the box when a day opens. calendar.css shows 12 hours from there. */
const FIRST = 8;

/** What is being written in the schedule. No start means all day. */
export interface PlanDraft { start: string; title: string; kind: CalendarItem['kind'] }

interface DayScheduleProps {
  lang: UILanguage;
  heading: string;
  items: CalendarItem[];
  isToday: boolean;
  disabled: boolean;
  plan: PlanDraft | null;
  selected: number | null;
  onPlan: (plan: PlanDraft | null) => void;
  /** Saves what is written and closes the form. */
  onAdd: () => void;
  onToggle: (index: number) => void;
  onSelect: (index: number) => void;
  /** Left out while an item cannot be deleted. */
  onRemove?: (index: number) => void;
}

const minutesNow = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

/** The selected day by hour. Click an hour to write there, or an item to see its details. */
export const DaySchedule: React.FC<DayScheduleProps> = ({
  lang, heading, items, isToday, disabled, plan, selected, onPlan, onAdd, onToggle, onSelect, onRemove,
}) => {
  const [now, setNow] = React.useState(minutesNow);
  // The kind picked last is offered again for the next one.
  const [kind, setKind] = React.useState<PlanDraft['kind']>('task');
  const field = React.useRef<HTMLInputElement>(null);
  const form = React.useRef<HTMLFormElement>(null);
  const box = React.useRef<HTMLDivElement>(null);
  const [view, setView] = React.useState<[number, number]>([0, 24 * 60]);
  // Where the form is. It stays there when its time changes, so its buttons do not move away under the pointer.
  const [at, setAt] = React.useState('');
  const [opened, setOpened] = React.useState(0);

  React.useEffect(() => {
    if (!isToday) return;
    setNow(minutesNow());
    return onMinute(() => setNow(minutesNow()));
  }, [isToday]);
  React.useEffect(() => {
    if (!opened) return;
    field.current?.focus({ preventScroll: true });
    form.current?.scrollIntoView({ block: 'nearest' });
  }, [opened]);

  const blocks = React.useMemo(() => dayBlocks(items), [items]);
  const allDay = items.map((item, index) => ({ item, index })).filter(({ item }) => item.kind !== 'note' && !item.start);
  const y = (minutes: number) => minutes * HOUR / 60;
  // Speech that is not text yet belongs to this form, so the form stays until the text is there.
  const listening = () => !!form.current?.querySelector('.mic-btn.recording, .mic-btn.busy');
  const write = (start: string) => {
    if (listening()) return;
    if (plan) onAdd();
    setAt(start);
    setOpened((n) => n + 1);
    onPlan({ start, title: '', kind: plan?.kind ?? kind });
  };

  // A click anywhere else saves too. The hours do that themselves, because they open the next form.
  const add = React.useRef(onAdd);
  add.current = onAdd;
  const writing = plan !== null;
  React.useEffect(() => {
    if (!writing) return;
    let inside = false; // selecting text can end outside the form
    const down = (e: PointerEvent) => { inside = !!form.current?.contains(e.target as Node); };
    const click = (e: MouseEvent) => {
      const target = e.target as Element;
      const stay = inside || form.current?.contains(target) || target.closest?.('.cal-hour, .cal-allday-add') || listening();
      inside = false;
      // After the click has done its own work: saving disables buttons for a moment.
      if (!stay) window.setTimeout(() => add.current());
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('click', click, true);
    };
  }, [writing]);

  const measure = () => {
    const el = box.current;
    if (el) setView([el.scrollTop * 60 / HOUR, (el.scrollTop + el.clientHeight) * 60 / HOUR]);
  };
  // A day opens at the usual hours, or earlier when something is planned before them.
  const placed = React.useRef(false);
  React.useLayoutEffect(() => {
    if (placed.current || !box.current) return;
    placed.current = !disabled;
    box.current.scrollTop = Math.min(FIRST, ...blocks.map((block) => Math.floor(block.top / 60))) * HOUR;
    measure();
  }, [blocks, disabled]);
  React.useEffect(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  // What is planned outside the visible hours must not go unnoticed.
  const above = blocks.filter((block) => block.top + block.height <= view[0] + 1).pop();
  const below = blocks.find((block) => block.top >= view[1] - 1);
  const jump = (block: DayBlock, Icon: typeof ChevronUp, side: string) => (
    <button type="button" className={`cal-more ${side}`} title={`${clockRange(block.item)} ${block.item.title}`}
      onClick={() => box.current?.scrollTo({ top: y(block.top) - HOUR, behavior: 'smooth' })}>
      <Icon size={12} aria-hidden /><time>{clockTime(block.item.start)}</time><span>{block.item.title || t(lang, block.item.kind)}</span>
    </button>
  );

  const row = (item: CalendarItem, index: number, style?: React.CSSProperties) => (
    <div key={index} style={style}
      className={`cal-plan ${item.kind} ${item.done ? 'done' : ''} ${selected === index ? 'selected' : ''}`}>
      {item.kind === 'task'
        ? <input type="checkbox" checked={item.done} disabled={disabled} aria-label={item.title} onChange={() => onToggle(index)} />
        : item.kind === 'event' ? <CalendarDays size={12} aria-label={t(lang, 'event')} />
          : <FileText size={12} aria-label={t(lang, 'note')} />}
      <button type="button" aria-pressed={selected === index} title={[clockRange(item), item.title].filter(Boolean).join(' ')}
        onClick={() => onSelect(index)}>
        {item.start && <time>{clockRange(item)}</time>}
        <span>{item.title || t(lang, item.kind)}</span>
      </button>
      <button type="button" className="cal-plan-x" disabled={disabled || !onRemove} title={t(lang, 'delete')}
        aria-label={`${t(lang, 'delete')} · ${item.title || t(lang, item.kind)}`} onClick={() => onRemove?.(index)}><X size={13} /></button>
    </div>
  );

  const editor = plan && (
    <form key={opened} ref={form} className="cal-plan-form" style={plan.start ? { top: y(toMinutes(at || plan.start)) } : undefined}
      onSubmit={(e) => { e.preventDefault(); onAdd(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onPlan(null); } }}>
      {plan.start && (
        <TimeInput lang={lang} className="cal-plan-time" value={plan.start} disabled={disabled} aria-label={t(lang, 'calStart')}
          onChange={(start) => { if (start) onPlan({ ...plan, start }); }} />
      )}
      <MicField value={plan.title} onChange={(title) => onPlan({ ...plan, title })} field={field} line disabled={disabled}>
        <input ref={field} className="field-input" value={plan.title} aria-label={t(lang, 'calPlanPh')}
          placeholder={t(lang, 'calPlanPh')} onChange={(e) => onPlan({ ...plan, title: e.target.value })} />
      </MicField>
      <div className="cal-plan-kind">
        {(['task', 'event', 'note'] as const).map((k) => (
          <button key={k} type="button" className={`pill-tab ${plan.kind === k ? 'active' : ''}`} aria-pressed={plan.kind === k}
            onClick={() => { setKind(k); onPlan({ ...plan, kind: k }); field.current?.focus(); }}>{t(lang, k)}</button>
        ))}
        <button type="submit" className="icon-btn" title={t(lang, 'calAdd')} aria-label={t(lang, 'calAdd')}
          disabled={disabled || !plan.title.trim()}><Plus size={15} /></button>
        <button type="button" className="icon-btn" title={t(lang, 'cancel')} aria-label={t(lang, 'cancel')}
          onClick={() => onPlan(null)}><X size={15} /></button>
      </div>
    </form>
  );

  return (
    <section className="cal-schedule" aria-label={heading}>
      <div className="cal-schedule-head">
        <h3>{heading}</h3>
      </div>
      <div className="cal-allday">
        <span>{t(lang, 'calAllDay')}</span>
        <div>
          {allDay.map(({ item, index }) => row(item, index))}
          {plan && !plan.start ? editor : (
            <button type="button" className="cal-allday-add" disabled={disabled} title={t(lang, 'calAdd')}
              aria-label={`${t(lang, 'calAdd')} · ${t(lang, 'calAllDay')}`} onClick={() => write('')}><Plus size={13} /></button>
          )}
        </div>
      </div>
      <div className="cal-hours-frame">
      {above && jump(above, ChevronUp, 'above')}
      {below && jump(below, ChevronDown, 'below')}
      <div ref={box} className="cal-hours-box" onScroll={measure}>
      <div className="cal-hours" style={{ height: 24 * HOUR }}>
        {Array.from({ length: 24 }, (_, i) => {
          const time = toTime(i * 60);
          return (
            <button key={time} type="button" className="cal-hour" style={{ top: i * HOUR, height: HOUR }} disabled={disabled}
              aria-label={t(lang, 'calAddAt').replace('{time}', clockTime(time))}
              onClick={(e) => {
                // The lower half of a row is half past. A key press has no position and means the full hour.
                const half = e.detail > 0 && e.clientY - e.currentTarget.getBoundingClientRect().top >= HOUR / 2;
                write(toTime(i * 60 + (half ? 30 : 0)));
              }}><span>{clockHour(time)}</span></button>
          );
        })}
        {isToday && <div className="cal-now" style={{ top: y(now) }} aria-hidden />}
        <div className="cal-blocks">
          {blocks.map(({ item, index, top, height, column, columns }) => row(item, index, {
            top: y(top) + 1, height: height * HOUR / 60 - 2,
            left: `${column * 100 / columns}%`, width: `calc(${100 / columns}% - ${column < columns - 1 ? 3 : 0}px)`,
          }))}
          {plan?.start && editor}
        </div>
      </div>
      </div>
      </div>
    </section>
  );
};
