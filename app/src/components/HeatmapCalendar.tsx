import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { DayHeat, UILanguage } from '../types';
import { dateText, weekOrder, weekPosition } from '../lib/clock';
import { toIsoDate } from '../lib/tts';
import { localeOf, t, weekdaysNarrow } from '../lib/i18n';

interface HeatmapCalendarProps {
  lang: UILanguage;
  heatmap: Record<string, Pick<DayHeat, 'count'>>;
  streamMode?: 'jump' | 'filter';
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
}

export const HeatmapCalendar: React.FC<HeatmapCalendarProps> = ({
  lang,
  heatmap,
  streamMode,
  selectedDate,
  onSelectDate,
}) => {
  const [cursor, setCursor] = React.useState(() => {
    const d = selectedDate ? new Date(selectedDate + 'T12:00:00') : new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const today = toIsoDate(new Date());
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDow = weekPosition(new Date(year, month, 1));
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const cells: (number | null)[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const monthLabel = cursor.toLocaleDateString(localeOf(lang), { month: 'long', year: 'numeric' });
  const dow = weekOrder().map((day) => weekdaysNarrow(lang)[day]);

  return (
    <div>
      <div className="heat-header">
        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
          {monthLabel}
          {streamMode && (
            <span style={{ color: 'var(--text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>
              {' · '}{t(lang, 'streamNotes')}
            </span>
          )}
        </span>
        <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            onClick={() => setCursor(new Date(year, month - 1, 1))}
            title={t(lang, 'tipPrevMonth')}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            onClick={() => setCursor(new Date(year, month + 1, 1))}
            title={t(lang, 'tipNextMonth')}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      <div className="heat-grid">
        {dow.map((d, i) => (
          <div key={i} className="heat-dow">
            {d}
          </div>
        ))}
        {cells.map((day, i) => {
          if (day === null) return <div key={`e_${i}`} className="heat-cell empty" />;
          const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const info = heatmap[iso];
          const count = info?.count || 0;
          const dayLabel = `${dateText(iso)} · ${t(lang, 'tipEntries')} · ${count}`;
          const isToday = iso === today;
          const isSel = iso === selectedDate;
          return (
            <button
              key={iso}
              type="button"
              className={`heat-cell ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}`}
              data-has-entries={streamMode && count > 0 ? true : undefined}
              aria-pressed={isSel}
              aria-label={dayLabel}
              title={dayLabel}
              onClick={() => onSelectDate(isSel && streamMode !== 'jump' ? null : iso)}
            >
              {day}
            </button>
          );
        })}
      </div>

      {streamMode && (
        <div className="stream-day-key">
          <span>{t(lang, 'datesWithEntries')}</span>
          <span title={t(lang, streamMode === 'jump' ? 'jumpHelp' : 'filterHelp')}>
            {t(lang, streamMode === 'jump' ? 'jumpDay' : 'filterDay')}
          </span>
        </div>
      )}
      {selectedDate && streamMode !== 'jump' && (
        <button
          type="button"
          className="pill-tab"
          style={{ marginTop: 8, width: '100%', justifyContent: 'center', fontSize: 11.5 }}
          onClick={() => onSelectDate(null)}
        >
          {t(lang, streamMode ? 'showDates' : 'clearFilter')}
        </button>
      )}
    </div>
  );
};
