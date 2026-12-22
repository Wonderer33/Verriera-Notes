import React from 'react';
import { CalendarDays, Plus, X } from 'lucide-react';
import type { UILanguage } from '../types';
import { dayBlocks, dayHours, timeLabel, toMinutes, toTime, type CalendarItem } from '../lib/calendar';
import { t } from '../lib/i18n';
import { MicField } from './MicButton';
import './calendar.css';

const HOUR = 44;

/** What is being written in the schedule. No start means all day. */
export interface PlanDraft { start: string; title: string; kind: 'task' | 'event' }

interface DayScheduleProps {
  lang: UILanguage;
  heading: string;
  items: CalendarItem[];
  isToday: boolean;
  disabled: boolean;
  plan: PlanDraft | null;
  selected: number | null;
  onPlan: (plan: PlanDraft | null) => void;
  onAdd: () => void;
  onToggle: (index: number) => void;
  onSelect: (index: number) => void;
}

const minutesNow = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

/** The selected day by hour. Click an hour to write there, or an item to see its details. */
export const DaySchedule: React.FC<DayScheduleProps> = ({
  lang, heading, items, isToday, disabled, plan, selected, onPlan, onAdd, onToggle, onSelect,
}) => {
  const [allHours, setAllHours] = React.useState(false);
  const [now, setNow] = React.useState(minutesNow);
  // The kind picked last is offered again for the next one.
  const [kind, setKind] = React.useState<PlanDraft['kind']>('task');
  const field = React.useRef<HTMLInputElement>(null);
  const open = plan !== null;

  React.useEffect(() => {
    if (!isToday) return;
    setNow(minutesNow());
    const timer = window.setInterval(() => setNow(minutesNow()), 30_000);
    return () => window.clearInterval(timer);
  }, [isToday]);
  React.useEffect(() => { if (open) field.current?.focus(); }, [open, plan?.start]);

  const blocks = React.useMemo(() => dayBlocks(items), [items]);
  const allDay = items.map((item, index) => ({ item, index })).filter(({ item }) => item.kind !== 'note' && !item.start);
  const [from, to] = allHours ? [0, 24] : dayHours(blocks);
  const y = (minutes: number) => (minutes - from * 60) * HOUR / 60;
  const write = (start: string) => onPlan({ start, title: plan?.title ?? '', kind: plan?.kind ?? kind });

  const row = (item: CalendarItem, index: number, style?: React.CSSProperties) => (
    <div key={index} style={style}
      className={`cal-plan ${item.kind} ${item.done ? 'done' : ''} ${selected === index ? 'selected' : ''}`}>
      {item.kind === 'task'
        ? <input type="checkbox" checked={item.done} disabled={disabled} aria-label={item.title} onChange={() => onToggle(index)} />
        : <CalendarDays size={12} aria-label={t(lang, 'event')} />}
      <button type="button" aria-pressed={selected === index} title={[timeLabel(item), item.title].filter(Boolean).join(' ')}
        onClick={() => onSelect(index)}>
        {item.start && <time>{timeLabel(item)}</time>}
        <span>{item.title || t(lang, item.kind)}</span>
      </button>
    </div>
  );

  const editor = plan && (
    <form className="cal-plan-form" style={plan.start ? { top: y(toMinutes(plan.start)) } : undefined}
      onSubmit={(e) => { e.preventDefault(); onAdd(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onPlan(null); } }}>
      {plan.start && <time>{plan.start}</time>}
      <MicField value={plan.title} onChange={(title) => onPlan({ ...plan, title })} field={field} line disabled={disabled}>
        <input ref={field} className="field-input" value={plan.title} aria-label={t(lang, 'calPlanPh')}
          placeholder={t(lang, 'calPlanPh')} onChange={(e) => onPlan({ ...plan, title: e.target.value })} />
      </MicField>
      <div className="cal-plan-kind">
        {(['task', 'event'] as const).map((k) => (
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
        <button type="button" className="pill-tab" aria-pressed={allHours} onClick={() => setAllHours((v) => !v)}>
          {t(lang, allHours ? 'calFewerHours' : 'calAllHours')}
        </button>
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
      <div className="cal-hours" style={{ height: (to - from) * HOUR }}>
        {Array.from({ length: to - from }, (_, i) => {
          const time = toTime((from + i) * 60);
          return (
            <button key={time} type="button" className="cal-hour" style={{ top: i * HOUR, height: HOUR }} disabled={disabled}
              aria-label={t(lang, 'calAddAt').replace('{time}', time)}
              onClick={(e) => {
                // The lower half of a row is half past. A key press has no position and means the full hour.
                const half = e.detail > 0 && e.clientY - e.currentTarget.getBoundingClientRect().top >= HOUR / 2;
                write(toTime((from + i) * 60 + (half ? 30 : 0)));
              }}><span>{time}</span></button>
          );
        })}
        {isToday && now >= from * 60 && now < to * 60 && <div className="cal-now" style={{ top: y(now) }} aria-hidden />}
        <div className="cal-blocks">
          {blocks.map(({ item, index, top, height, column, columns }) => row(item, index, {
            top: y(top) + 1, height: height * HOUR / 60 - 2,
            left: `${column * 100 / columns}%`, width: `calc(${100 / columns}% - ${column < columns - 1 ? 3 : 0}px)`,
          }))}
          {plan?.start && editor}
        </div>
      </div>
    </section>
  );
};
