import React from 'react';
import { CalendarDays, CheckSquare, ChevronLeft, ChevronRight, Eraser, Mic, Network, Save, Share2, Trash2, X } from 'lucide-react';
import type { Channel, DailyNote, DayHeat, Memo, UILanguage } from '../types';
import { api } from '../api';
import { formatDateHeading, formatTimeShort, toIsoDate, toggleTaskLine } from '../lib/tts';
import { MarkdownView } from './MarkdownView';
import { useColumnResize } from '../lib/useColumnResize';
import { localeOf, t, weekdaysShort } from '../lib/i18n';
import { triggerDownload } from './SharePackModal';

interface CalendarViewProps {
  lang: UILanguage;
  heatmap: Record<string, DayHeat>;
  memos: Memo[];
  channels: Channel[];
  selectedDate: string;
  onSelectDate: (date: string) => void;
  onOpenChannel: (slug: string) => void;
  onUpdateMemo: (id: string, patch: Partial<Memo>) => Promise<void>;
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
  onSelectDate,
  onOpenChannel,
  onUpdateMemo,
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
  const [focus, setFocus] = React.useState('');
  const [body, setBody] = React.useState('');
  const [includeEntries, setIncludeEntries] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [clearModal, setClearModal] = React.useState<'day' | 'week' | null>(null);
  const [clearing, setClearing] = React.useState(false);
  const calResize = useColumnResize({
    storageKey: 'atrium.calRightWidth',
    defaultSize: 400,
    min: 280,
    max: () => Math.max(420, Math.round(window.innerWidth * 0.58)),
    direction: 'right',
  });

  const today = toIsoDate(new Date());
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const ready = daily?.date === selectedDate;
  React.useEffect(() => {
    let current = true;
    setDaily(null);
    setIncludeEntries(false);
    api
      .getDaily(selectedDate)
      .then((d) => {
        if (!current) return;
        setDaily(d);
        setFocus(d.focus);
        setBody(d.body);
      })
      .catch((err) => { if (current) onToast(err.message); });
    return () => { current = false; };
  }, [selectedDate]);

  const handleSaveDaily = async () => {
    if (!ready || saving) return;
    setSaving(true);
    try {
      const saved = await api.saveDaily(selectedDate, { focus, mood: daily?.mood || 'focused', body });
      setDaily((prev) => prev?.date === saved.date ? saved : prev);
      onToast(`Saved daily note ${selectedDate}`);
    } catch (err: any) {
      onToast(err.message);
    } finally {
      setSaving(false);
    }
  };

  const dayMemos = React.useMemo(
    () => memos.filter((m) => m.date === selectedDate),
    [memos, selectedDate]
  );

  // Compute Mon..Sun dates for the week containing selectedDate
  const weekDates = React.useMemo(() => {
    const base = new Date(`${selectedDate}T12:00:00`);
    if (Number.isNaN(base.getTime())) return [selectedDate];
    const diffToMon = (base.getDay() + 6) % 7;
    const mon = new Date(base);
    mon.setDate(base.getDate() - diffToMon);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(mon);
      d.setDate(mon.getDate() + i);
      return toIsoDate(d);
    });
  }, [selectedDate]);

  const weekMemosCount = React.useMemo(() => {
    const set = new Set(weekDates);
    return memos.filter((m) => set.has(m.date)).length;
  }, [memos, weekDates]);

  const handleConfirmClear = async (includeEntries: boolean) => {
    if (!clearModal) return;
    const dates = clearModal === 'day' ? [selectedDate] : weekDates;
    setClearing(true);
    try {
      const res = await onClearDates(dates, includeEntries);
      if (dates.includes(selectedDate)) {
        setFocus('');
        setBody('');
        setDaily((prev) => (prev ? { ...prev, focus: '', body: '' } : prev));
      }
      const label = clearModal === 'day' ? selectedDate : `${weekDates[0]} – ${weekDates[6]}`;
      onToast(
        includeEntries
          ? `${t(lang, 'clearedSchedule')} (${label} · ${res.clearedEntries} ${t(lang, 'memos').toLowerCase()})`
          : `${t(lang, 'clearedSchedule')} (${label})`
      );
      setClearModal(null);
    } catch (err: any) {
      onToast(err.message || 'Could not clear schedule');
    } finally {
      setClearing(false);
    }
  };

  const openTasks = React.useMemo(() => {
    const list: { memo: Memo; line: number; text: string }[] = [];
    for (const m of memos) {
      for (const t of m.tasks) {
        if (!t.done) list.push({ memo: m, line: t.line, text: t.text });
      }
    }
    return list;
  }, [memos]);

  const chMap = Object.fromEntries(channels.map((c) => [c.id, c]));
  const monthLabel = cursor.toLocaleDateString(localeOf(lang), { month: 'long', year: 'numeric' });
  const dow = weekdaysShort(lang);

  const cells: (number | null)[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  return (
    <div className="cal-layout">
      {/* Left: Month Calendar Grid */}
      <div className="cal-left">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CalendarDays size={18} style={{ color: 'var(--accent)' }} />
            <h2 style={{ margin: 0, fontSize: 18, letterSpacing: '-0.02em' }}>{monthLabel}</h2>
          </div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn"
              style={{ height: 28, fontSize: 12 }}
              title={t(lang, 'clearSchedule')}
              onClick={() => setClearModal('day')}
            >
              <Eraser size={13} /> {t(lang, 'clearDay')}
            </button>
            <button
              type="button"
              className="btn"
              style={{ height: 28, fontSize: 12 }}
              title={t(lang, 'clearWeekHint')}
              onClick={() => setClearModal('week')}
            >
              <Eraser size={13} /> {t(lang, 'clearWeek')}
            </button>
            <button type="button" className="btn" style={{ height: 28 }} onClick={() => {
              const now = new Date();
              setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
              onSelectDate(toIsoDate(now));
            }}>
              {t(lang, 'today')}
            </button>
            <button type="button" className="icon-btn" onClick={() => setCursor(new Date(year, month - 1, 1))}>
              <ChevronLeft size={16} />
            </button>
            <button type="button" className="icon-btn" onClick={() => setCursor(new Date(year, month + 1, 1))}>
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6, marginTop: 14 }}>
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
            const isToday = iso === today;
            const isSel = iso === selectedDate;
            return (
              <button
                key={iso}
                type="button"
                className={`cal-day-card ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}`}
                onClick={() => onSelectDate(iso)}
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
                {heat && (
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 'auto' }}>
                    {heat.voice > 0 && <span className="memo-badge voice" style={{ fontSize: 9.5 }}><Mic size={9} />{heat.voice}</span>}
                    {heat.sketch > 0 && <span className="memo-badge sketch" style={{ fontSize: 9.5 }}><Network size={9} />{heat.sketch}</span>}
                    {heat.tasks > 0 && <span className="memo-badge pin" style={{ fontSize: 9.5 }}><CheckSquare size={9} />{heat.tasks}</span>}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Cross-vault Open Tasks Roll-up */}
        <div style={{ marginTop: 22 }}>
          <h3 style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-muted)', marginBottom: 8 }}>
            {t(lang, 'openTasksAll')} ({openTasks.length})
          </h3>
          {openTasks.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{t(lang, 'allCaughtUp')}</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {openTasks.map((t, idx) => (
                <div
                  key={`${t.memo.id}_${t.line}_${idx}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 10px',
                    borderRadius: 9,
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border)',
                    fontSize: 12.5,
                  }}
                >
                  <input
                    type="checkbox"
                    style={{ accentColor: 'var(--accent)', cursor: 'pointer' }}
                    onChange={() => onUpdateMemo(t.memo.id, { body: toggleTaskLine(t.memo.body, t.line) })}
                  />
                  <span style={{ flex: 1 }}>{t.text}</span>
                  <button
                    type="button"
                    className="memo-badge"
                    style={{ border: 0, cursor: 'pointer', color: chMap[t.memo.channel]?.color }}
                    onClick={() => onOpenChannel(t.memo.channel)}
                  >
                    #{t.memo.channel}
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
        title="Drag to resize Daily Note panel (double-click to reset)"
        onPointerDown={calResize.onPointerDown}
        onDoubleClick={calResize.reset}
      />

      {/* Right: Selected Day Journal & Memos */}
      <div className="cal-right" style={{ width: calResize.size }}>
        <div>
          <div style={{ fontSize: 11, color: 'var(--accent)', fontFamily: 'var(--font-mono)', marginBottom: 2 }}>
            {t(lang, 'dailyNote')} · vault/daily/{selectedDate}.md
          </div>
          <h3 style={{ margin: 0, fontSize: 17 }}>
            {formatDateHeading(selectedDate, localeOf(lang), t(lang, 'today'), t(lang, 'yesterday'))}
          </h3>
        </div>

        <label className="field-label">
          {t(lang, 'mainFocus')}
          <input
            className="field-input"
            placeholder={t(lang, 'focusPh')}
            disabled={!ready} value={ready ? focus : ''}
            onChange={(e) => setFocus(e.target.value)}
          />
        </label>

        <label className="field-label">
          {t(lang, 'reflection')}
          <textarea
            className="field-textarea"
            rows={7}
            placeholder={t(lang, 'reflectionPh')}
            disabled={!ready} value={ready ? body : ''}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ marginRight: 'auto', color: 'var(--text-secondary)' }}
            onClick={() => setClearModal('day')}
          >
            <Eraser size={13} /> {t(lang, 'clearDay')}
          </button>
          <label style={{ fontSize: 12, width: '100%' }}>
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
                triggerDownload(res.filename, res.pack);
                onToast(`Downloaded ${res.filename}`);
              } catch (err: any) {
                onToast(err.message);
              }
            }}
          >
            <Share2 size={13} /> {t(lang, 'shareBtn')}
          </button>
          <button type="button" className="btn btn-primary" onClick={handleSaveDaily} disabled={!ready || saving}>
            <Save size={13} /> {saving ? t(lang, 'saving') : t(lang, 'saveDaily')}
          </button>
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-muted)', marginBottom: 8 }}>
            {t(lang, 'entriesOn')} {selectedDate} ({dayMemos.length})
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
                      #{m.channel}
                    </button>
                    <span className="memo-time">{formatTimeShort(m.created)}</span>
                  </div>
                  <MarkdownView
                    text={m.body}
                    onWikilink={onWikilink}
                    onTag={onTag}
                    onChannel={onOpenChannel}
                    onToggleTask={(lineIdx) => onUpdateMemo(m.id, { body: toggleTaskLine(m.body, lineIdx) })}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Native Clear Schedule Modal (Day / Week) */}
      {clearModal && (
        <div className="modal-backdrop" onClick={() => !clearing && setClearModal(null)}>
          <div className="modal-card" style={{ width: 'min(450px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>{t(lang, 'clearSchedule')}</span>
              <button type="button" className="icon-btn" onClick={() => !clearing && setClearModal(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`pill-tab ${clearModal === 'day' ? 'active' : ''}`}
                  onClick={() => setClearModal('day')}
                >
                  {t(lang, 'clearDay')} ({selectedDate})
                </button>
                <button
                  type="button"
                  className={`pill-tab ${clearModal === 'week' ? 'active' : ''}`}
                  onClick={() => setClearModal('week')}
                >
                  {t(lang, 'clearWeek')} ({weekDates[0].slice(5)} – {weekDates[6].slice(5)})
                </button>
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {clearModal === 'day'
                  ? `${t(lang, 'clearDayDesc')} (${dayMemos.length} ${t(lang, 'memos').toLowerCase()}).`
                  : `${t(lang, 'clearWeekDesc')} (${weekDates[0]} – ${weekDates[6]}, ${weekMemosCount} ${t(lang, 'memos').toLowerCase()}).`}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-ghost" disabled={clearing} onClick={() => setClearModal(null)}>
                  {t(lang, 'cancel')}
                </button>
                <button type="button" className="btn" disabled={clearing} onClick={() => handleConfirmClear(false)}>
                  {t(lang, 'clearDailyOnly')}
                </button>
                <button type="button" className="btn btn-danger" disabled={clearing} onClick={() => handleConfirmClear(true)}>
                  <Trash2 size={13} /> {t(lang, 'clearDailyAndEntries')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
