import React from 'react';
import { ArrowDown, ArrowUp, Check, ChartNoAxesColumn, Minus, Plus, Repeat2, SlidersHorizontal, Trash2, X, Zap } from 'lucide-react';
import { appConfirm } from './AppDialog';
import { api } from '../api';
import { cacheHabitStats } from '../lib/offlineStore';
import { queueHabit } from '../lib/habits';
import { clockKey, dateText, weekOrder, weekPosition } from '../lib/clock';
import { t, weekdaysShort, type MessageKey } from '../lib/i18n';
import { toIsoDate } from '../lib/tts';
import type { Channel, Habit, HabitData, Memo, StatsData, UILanguage } from '../types';
import './habits.css';
import { MicButton } from './MicButton';

interface Props {
  data?: HabitData;
  today: string;
  scopeId: string;
  lang: UILanguage;
  channels: Channel[];
  onMemo: (memo: Partial<Memo> & { body: string }) => Promise<boolean>;
  onStats: (stats: StatsData) => void;
  onQueue: () => void;
  toast: (message: string) => void;
}

const allDays = [0, 1, 2, 3, 4, 5, 6];
const sources: Record<Habit['source'], MessageKey> = {
  '': 'habitManual', docs: 'docs', notes: 'brain', memos: 'stream', daily: 'dailyNote', canvases: 'canvas',
};
const fresh: Habit = { id: '', name: '', days: allDays, weekly: 0, target: 1, source: '', archived: false, start: '' };

export function Habits({ data, today, scopeId, lang, channels, onStats, onQueue, onMemo, toast }: Props) {
  const tr = (key: MessageKey) => t(lang, key);
  const items = data?.items || [];
  const rooms = channels.filter(c => !c.archived);
  const [history, setHistory] = React.useState(0);
  const [draft, setDraft] = React.useState<Habit>();
  const [limited, setLimited] = React.useState(false);
  const [mode, setMode] = React.useState('daily');
  const [reflect, setReflect] = React.useState<Habit>();
  const [note, setNote] = React.useState('');
  const noteRef = React.useRef<HTMLInputElement | null>(null);
  const [room, setRoom] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(false);
  const version = React.useRef(0);
  const modal = React.useRef<HTMLDialogElement>(null);
  const dates = React.useMemo(() => Array.from({ length: 90 }, (_, i) => {
    const d = new Date(today + 'T12:00:00');
    d.setDate(d.getDate() - 89 + i);
    return { day: toIsoDate(d), weekday: (d.getDay() + 6) % 7,
      title: dateText(d, { year: false }) };
  }), [today, clockKey()]);

  // Docs saves don't return a stats payload. Refresh on returning Home and at midnight.
  React.useEffect(() => {
    if (!scopeId) return;
    let active = true;
    const current = version.current;
    api.habits(scopeId).then(r => {
      if (active && current === version.current) {
        onStats(r.stats);
        void cacheHabitStats(scopeId, r.stats).catch(() => {});
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [scopeId, today, onStats]);

  function open(h?: Habit, reflection = false) {
    setError(false);
    setDraft(reflection ? undefined : h);
    setLimited(!!h?.duration);
    setReflect(reflection ? h : undefined);
    setMode(h?.weekly ? 'weekly' : h && h.days.length < 7 ? 'days' : 'daily');
    setNote(h ? data?.logs[today]?.[h.id]?.note || '' : '');
    setRoom(rooms[0]?.id || '');
    modal.current?.showModal();
  }
  async function save(payload: object, method = 'POST', id = '', keepOpen = false) {
    setBusy(true);
    setError(false);
    try {
      version.current++;
      const result = await api.habits(scopeId, method, id ? '/' + id : '', payload);
      onStats(result.stats);
      await cacheHabitStats(scopeId, result.stats).catch(() => toast(tr("queueError")));
      setDraft(undefined);
      if (!keepOpen && (id || 'name' in payload)) modal.current?.close();
      onQueue();
    } catch {
      if (modal.current?.open) setError(true);
      else toast(tr('habitError'));
    } finally { setBusy(false); }
  }
  async function check(h: Habit, change: { value?: number; note?: string }, send = false) {
    setBusy(true);
    setError(false);
    try {
      version.current++;
      await queueHabit(scopeId, h.id, today, change);
      onQueue();
      if (send && !await onMemo({ channel: room, body: h.name + ' · ' + note.trim() })) {
        setError(true);
        return;
      }
      if ('note' in change) modal.current?.close();
    } catch {
      if (modal.current?.open) setError(true);
      else toast(tr('habitError'));
    } finally { setBusy(false); }
  }
  async function remove(h: Habit, keepOpen = false) {
    // The editor is a modal dialog in the browser's top layer. Suspend it
    // while the shared confirmation is open, preserving any unsaved fields.
    const editor = modal.current;
    const wasOpen = editor?.open;
    if (wasOpen) editor.close();
    const confirmed = await appConfirm({
      context: <><Repeat2 size={16} aria-hidden />{tr('widgetHabits')}</>,
      title: tr('deleteNamed').replace('{name}', () => h.name),
      message: tr('habitRemove'),
      confirmText: tr('habitDelete'), cancelText: tr('habitKeep'), danger: true,
    });
    if (!editor?.isConnected) return;
    if (wasOpen) editor.showModal();
    if (confirmed) await save({}, 'DELETE', h.id, keepOpen);
  }
  function deleteButton(h: Habit, keepOpen = false) {
    const label = tr('delete') + ' · ' + h.name;
    return <button type="button" className="hb-remove" disabled={busy}
      title={label} aria-label={label} onClick={() => remove(h, keepOpen)}><Trash2 size={14}/></button>;
  }
  function endLabel(h: Habit) {
    if (!h.duration || h.duration < 1 || h.duration > 9999) return '';
    const end = new Date(today + 'T12:00:00');
    end.setDate(end.getDate() + h.duration - 1);
    const unchanged = h.until && items.find(item => item.id === h.id)?.duration === h.duration;
    const date = unchanged ? new Date(h.until + 'T12:00:00') : end;
    return tr('habitUntil') + ' ' + dateText(date);
  }
  function move(i: number, offset: number) {
    const order = items.map(h => h.id);
    order.splice(i + offset, 0, order.splice(i, 1)[0]);
    void save({ order });
  }

  const starters = [tr('habitWrite'), tr('habitMove'), tr('habitPause')];
  const starter = data && !items.length && !data.dismissed;
  const active = items.filter(h => !h.archived && (!h.until || h.until >= today));
  const visible = active.filter(h => history || h.days.includes(dates[89].weekday));
  const log = (h: Habit, day = today) => data?.logs[day]?.[h.id];
  const weekCount = (h: Habit) => dates.slice(-1 - weekPosition(new Date(today + 'T12:00:00'))).filter(d => log(h, d.day)?.completed).length;

  if (!data) return <span className="hm-muted">{tr('widgetHabits')} · {tr('offlineNow')}</span>;
  return <>
    <div className="hb-bar">
      <span className="hm-card-label">{tr('widgetHabits')}</span>
      {starter && <span className="hb-suggestions">{starters.join('   ·   ')}</span>}
      <div className="hb-tools">
        {starter && <>
          <button disabled={busy} className="hb-primary" onClick={() => save({ items: starters.map((name, i) =>
            ({ name, source: i ? '' : 'docs' })) })}>{tr('habitStarter')}</button>
          <button disabled={busy} title={tr('habitSkip')} onClick={() => save({ dismiss: true })}><X size={15}/></button>
        </>}
        {!starter && !!active.length && <button title={tr('habitHistory')} aria-pressed={!!history}
          onClick={() => setHistory(history ? 0 : 30)}><ChartNoAxesColumn size={17}/></button>}
        <button title={tr('habitNew')} onClick={() => open(fresh)}><Plus size={16}/>{!items.length && tr('habitNew')}</button>
        {!!items.length && <button title={tr('habitManage')} onClick={() => open()}><SlidersHorizontal size={15}/></button>}
      </div>
    </div>
    {!!history && <div className="hb-tools">{[30, 90].map(n =>
      <button key={n} aria-pressed={history === n} onClick={() => setHistory(n)}>{n} {tr('habitPeriod')}</button>)}</div>}
    {!visible.length && !!active.length && <span className="hm-muted">{tr('habitRest')}</span>}
    <div className="hb-list">
      {visible.map(h => {
        const entry = log(h);
        const value = entry?.value || 0;
        const done = !!entry?.completed;
        const weekly = weekCount(h);
        const period = dates.slice(-(history || 7));
        const count = period.filter(d => log(h, d.day)?.completed).length;
        return <div key={h.id} className="hb-item">
          <div className="hb-line">
            <button className="hb-check" aria-pressed={done} aria-label={h.name} disabled={busy || !scopeId}
              onClick={() => check(h, { value: done ? 0 : value + 1 })}>
              {done ? <Check size={17}/> : h.target > 1 ? <Plus size={16}/> : null}
            </button>
            <button className="hb-name" title={tr('habitReflect')} onClick={() => open(h, true)}>
              <span>{h.name} {h.source && <Zap size={11} aria-label={tr(sources[h.source])}/>}</span>
            </button>
            {h.target > 1 && <button className="hb-count" disabled={busy || !value} title={'−1 · ' + h.name}
              onClick={() => check(h, { value: value - 1 })}><Minus size={12}/>{value}/{h.target}</button>}
            {history ? <small>✓ {count}</small> :
              <button className="hb-dots" aria-label={tr('habitHistory') + " · " + h.name} onClick={() => setHistory(30)}>
                {period.map(d => <i key={d.day} title={d.title} className={log(h, d.day)?.completed ? 'filled' : ''}/>)}
              </button>}
            {deleteButton(h)}
          </div>
          {(h.weekly > 0 || h.until || entry?.note) && <small className="hb-detail">
            {[h.weekly ? weekly + '/' + h.weekly + ' · ' + tr('habitWeek') : '', endLabel(h), entry?.note]
              .filter(Boolean).join(' · ')}
          </small>}
          {!!history && <div className="hb-map">
            {period.map(d => {
              const past = log(h, d.day);
              return <i key={d.day} title={[d.title, past?.value, past?.note].filter(Boolean).join(' · ')}
                className={past?.completed ? 'filled' : past?.value ? 'partial' :
                  d.day < h.start || !h.days.includes(d.weekday) ? 'rest' : ''}/>;
            })}
          </div>}
        </div>;
      })}
    </div>
    <dialog className="hb-dialog" ref={modal} onClick={e => { if (e.target === e.currentTarget) modal.current?.close(); }}>
      <div>
        <div className="hb-bar"><strong>{reflect?.name || tr(draft ? draft.id ? 'edit' : 'habitNew' : 'habitManage')}</strong>
          <button title={tr('cancel')} onClick={() => modal.current?.close()}><X size={17}/></button>
        </div>
        {reflect ? <form onSubmit={e => { e.preventDefault(); void check(reflect, { note }); }}>
          <label>{tr('habitReflect')}<input ref={noteRef} maxLength={280} value={note} onChange={e => setNote(e.target.value)}/></label>
          <MicButton value={note} onChange={text => setNote(text.slice(0, 280))} field={noteRef} line/>
          <button className="hb-primary" disabled={busy}>{tr('save')}</button>
          {!!rooms.length && <div className="hb-line">
            <select aria-label={tr('stream')} value={room} onChange={e => setRoom(e.target.value)}>
              {rooms.map(r => <option key={r.id} value={r.id}>#{r.name}</option>)}
            </select>
            <button type="button" disabled={busy || !note.trim()} onClick={() => check(reflect, { note }, true)}>{tr('habitSend')}</button>
          </div>}
          <div className="hb-tools">
            <button type="button" onClick={() => open(reflect)}>{tr('edit')}</button>
            <button type="button" disabled={busy} onClick={() => remove(reflect)}>{tr('delete')}</button>
          </div>
        </form> : draft ? <form onSubmit={e => {
          e.preventDefault();
          void save(draft, draft.id ? 'PATCH' : 'POST', draft.id);
        }}>
          <label>{tr('habitName')}<input required maxLength={80} value={draft.name}
            onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
          <div className="hb-line">
            <label>{tr('habitGoal')}<input required type="number" min={1} max={9999} value={draft.target || ''}
              onChange={e => setDraft({ ...draft, target: +e.target.value })}/></label>
            <label>{tr('habitSchedule')}<select value={mode} onChange={e => {
              const m = e.target.value;
              setMode(m);
              setDraft({ ...draft, weekly: m === 'weekly' ? 3 : 0, days: m === 'days' ? allDays.slice(0, 5) : allDays });
            }}>
              <option value="daily">{tr('daily')}</option><option value="days">{tr('habitDays')}</option>
              <option value="weekly">{tr('habitWeekly')}</option>
            </select></label>
          </div>
          {mode === 'days' && <div className="hb-tools">{weekOrder().map((i) =>
            <button type="button" key={i} aria-pressed={draft.days.includes(i)} onClick={() => setDraft({ ...draft,
              days: draft.days.includes(i) ? draft.days.filter(d => d !== i) : [...draft.days, i] })}>{weekdaysShort(lang)[i]}</button>)}</div>}
          {mode === 'weekly' && <label>{tr('habitWeekly')}<input type="number" required min={1} max={7}
            value={draft.weekly || ''} onChange={e => setDraft({ ...draft, weekly: +e.target.value })}/></label>}
          <label className="hb-limit">
            <input type="checkbox" checked={limited} onChange={e => {
              setLimited(e.target.checked);
              setDraft({ ...draft, duration: e.target.checked ? 30 : 0 });
            }}/>
            {tr('habitLimit')}
          </label>
          {limited && <label>{tr('habitPeriod')}
            <input type="number" required min={1} max={9999} value={draft.duration || ''}
              onChange={e => setDraft({ ...draft, duration: +e.target.value })}/>
            <small>{endLabel(draft)}</small>
          </label>}
          <label>{tr('habitSource')}<select value={draft.source}
            onChange={e => setDraft({ ...draft, source: e.target.value as Habit['source'] })}>
            {Object.entries(sources).map(([id, key]) => <option key={id} value={id}>{tr(key)}</option>)}
          </select></label>
          <div className="hb-tools">
            <button className="hb-primary" disabled={busy || !draft.name.trim() || !draft.days.length}>{tr('save')}</button>
            {draft.id && <>
              <button disabled={busy} type="button" onClick={() => save({ archived: !draft.archived }, 'PATCH', draft.id)}>
                {tr(draft.archived ? 'restore' : 'archive')}</button>
              <button disabled={busy} type="button" onClick={() => remove(draft)}>{tr('delete')}</button>
            </>}
          </div>
        </form> : <>
          {items.map((h, i) => <div className="hb-line" key={h.id}>
            <button className="hb-name" onClick={() => open(h)}>{h.name}{h.until && <small>{endLabel(h)}</small>}{h.archived && <small>{tr('archive')}</small>}</button>
            <button disabled={busy || !i} title={tr('habitUp')} onClick={() => move(i, -1)}><ArrowUp size={15}/></button>
            <button disabled={busy || i === items.length - 1} title={tr('habitDown')} onClick={() => move(i, 1)}><ArrowDown size={15}/></button>
            {deleteButton(h, true)}
          </div>)}
          <button onClick={() => open(fresh)}><Plus size={15}/>{tr('habitNew')}</button>
        </>}
        {error && <p role="alert">{tr('habitError')}</p>}
      </div>
    </dialog>
  </>;
}
