import React from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  CalendarDays,
  CheckSquare,
  ExternalLink,
  FileText,
  GripVertical,
  Link2,
  MessageSquareText,
  Network,
  Plus,
  RotateCcw,
  Search,
  Share2,
  SlidersHorizontal,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Category,
  Channel,
  CustomHomeWidget,
  CustomWidgetKind,
  DailyNote,
  UILanguage,
  HomeConfig,
  HomeWidgetId,
  Memo,
  Note,
  Settings,
  StatsData,
} from '../types';
import { api, saveCalendarItems, type HomeChecks } from '../api';
import { readItems, scheduleRows, timeLabel } from '../lib/calendar';
import { onMinute } from '../lib/clock';
import { appConfirm } from './AppDialog';
import { HeatmapCalendar } from './HeatmapCalendar';
import { buildTimestampUrl } from './RichLinkCard';
import { localeOf, t, type MessageKey } from '../lib/i18n';
import { toIsoDate } from '../lib/tts';
import { plainText, taskSections, toggleTaskLine, type TaskRow } from '../lib/tasks';
import { HotBadge, TaskInput } from './TodoList';
import { MicButton, MicField } from './MicButton';

/** The line that adds an item to a list on Home. */
function InlineAdd({ placeholder, value, onChange, onAdd }: {
  placeholder: string; value: string; onChange: (text: string) => void; onAdd: (item: string) => void;
}) {
  const field = React.useRef<HTMLInputElement | null>(null);
  const add = () => {
    if (!value.trim()) return;
    onAdd(value.trim());
    onChange('');
  };
  return (
    <div className="hm-inline-add">
      <input ref={field} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
      <MicButton value={value} onChange={onChange} field={field} line />
      <button type="button" aria-label={placeholder} onClick={add}><Plus size={13} /></button>
    </div>
  );
}

export const DEFAULT_HOME_CONFIG: HomeConfig = {
  title: 'Verriera Notes',
  widgets: ['stats', 'clock', 'routine', 'habits', 'calendar', 'tasks', 'highlights', 'schedule'],
  hidden: [],
  routine: [
    "Check today's focus & open tasks",
    'Capture raw ideas (text or voice)',
    'Review one linked note or visual map',
  ],
  customWidgets: [],
};

const CORE_WIDGETS: HomeWidgetId[] = ['stats', 'clock', 'routine', 'habits', 'calendar', 'tasks', 'highlights', 'schedule'];

const WIDGET_LABELS: Record<HomeWidgetId, MessageKey> = {
  stats: 'widgetStats',
  clock: 'widgetClock',
  habits: 'widgetHabits',
  routine: 'widgetRoutine',
  calendar: 'widgetCalendar',
  tasks: 'widgetTasks',
  highlights: 'widgetHighlights',
  schedule: 'widgetSchedule',
  quickLaunch: 'widgetQuickLaunch',
};

function sanitizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
    return '';
  } catch {
    return '';
  }
}

function computeStreak(heatmap: Record<string, { count: number }>): number {
  let streak = 0;
  const cursor = new Date();
  if (!heatmap[toIsoDate(cursor)]?.count) {
    cursor.setDate(cursor.getDate() - 1);
  }
  for (let i = 0; i < 365; i++) {
    if (heatmap[toIsoDate(cursor)]?.count) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    } else {
      break;
    }
  }
  return streak;
}

import { Habits } from './Habits';

interface HomeViewProps {
  scopeId: string;
  onHabitQueue: () => void;
  settings: Settings;
  channels: Channel[];
  categories: Category[];
  memos: Memo[];
  notes: Note[];
  stats: StatsData;
  onUpdateSettings: (patch: Partial<Settings>) => void;
  onOpenPalette: () => void;
  onOpenDocs: () => void;
  onOpenStream: (channelId?: string) => void;
  onOpenBrain: (noteId?: string) => void;
  onOpenCanvas: (canvasId?: string) => void;
  onOpenCalendar: (date?: string, kind?: 'task' | 'event') => void;
  syncVersion: number;
  onStatsChange: (stats: StatsData) => void;
  onOpenShare: () => void;
  /** Make a to-do room in a section that has none; resolves to its id. */
  onAddTodoList: (category: string) => Promise<string>;
  onCreateMemo: (payload: Partial<Memo> & { body: string }, draftKey?: string) => Promise<boolean>;
  onUpdateMemo: (id: string, patch: Partial<Memo>) => Promise<void>;
  onToast: (msg: string) => void;
}

type ScheduleProps = Pick<HomeViewProps, 'onOpenCalendar' | 'onStatsChange' | 'onToast'> & {
  date: string;
  lang: UILanguage;
};

function TodaySchedule({ date, lang, onOpenCalendar, onStatsChange, onToast }: ScheduleProps) {
  const [day, setDay] = React.useState<DailyNote | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let current = true;
    setDay(null);
    setFailed(false);
    api.getDaily(date).then(data => {
      if (current) setDay(data);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [date, attempt]);

  const items = React.useMemo(() => day ? readItems(day) : [], [day]);
  const rows = scheduleRows(items);
  const toggle = async (index: number) => {
    if (!day || saving) return;
    setSaving(true);
    try {
      const next = items.map((item, i) => i === index ? { ...item, done: !item.done } : item);
      const saved = await saveCalendarItems(day, next);
      if (!saved) {
        onToast(t(lang, 'scheduleChanged'));
        setAttempt(n => n + 1);
        return;
      }
      setDay(saved);
      if (saved.stats) onStatsChange(saved.stats);
    } catch (error) {
      onToast(error instanceof Error ? error.message : t(lang, 'scheduleError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="hm-schedule-header">
        <div className="hm-card-label">
          <CalendarDays size={15} />
          {t(lang, 'widgetSchedule')}
          {rows.length > 0 && <span className="hm-meta-num">{rows.length}</span>}
        </div>
        <div className="hm-schedule-actions">
          <button type="button" className="btn" disabled={saving} onClick={() => onOpenCalendar(date, 'task')}>
            <Plus size={13} /> {t(lang, 'scheduleTask')}
          </button>
          <button type="button" className="btn" disabled={saving} onClick={() => onOpenCalendar(date, 'event')}>
            <Plus size={13} /> {t(lang, 'scheduleEvent')}
          </button>
        </div>
      </div>
      {failed ? (
        <div className="hm-muted" role="alert">
          {t(lang, 'scheduleError')} <button type="button" className="btn" onClick={() => setAttempt(n => n + 1)}>{t(lang, 'retry')}</button>
        </div>
      ) : !day || !rows.length ? (
        <div className="hm-muted" role="status">{t(lang, day ? 'scheduleEmpty' : 'scheduleLoading')}</div>
      ) : (
        <div className="hm-list">
          {rows.map(({ item, index }) => (
            <div className="hm-row" key={index}>
              <span className="hm-schedule-time">{timeLabel(item) || t(lang, 'calAllDay')}</span>
              {item.kind === 'task' ? (
                <input type="checkbox" checked={item.done} disabled={saving} aria-label={item.title}
                  onChange={() => toggle(index)} />
              ) : <CalendarDays size={14} aria-label={t(lang, 'event')} />}
              <button type="button" disabled={saving} onClick={() => onOpenCalendar(date)} title={t(lang, 'calendar')}>
                <span className={item.done ? 'done' : ''}>{item.title}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function legacyChecks() {
  const history: Record<string, HomeChecks> = {};
  try {
    for (const key of Object.keys(localStorage)) {
      const match = /^atrium\.(routine|custom)Done\.(\d{4}-\d{2}-\d{2})$/.exec(key);
      if (!match) continue;
      try {
        const values = JSON.parse(localStorage.getItem(key) || '{}');
        if (values && typeof values === 'object' && !Array.isArray(values) &&
            Object.values(values).every(v => typeof v === 'boolean')) {
          (history[match[2]] ??= {})[match[1] as keyof HomeChecks] = values;
        }
      } catch { /* Leave unreadable legacy values untouched. */ }
    }
  } catch { /* The vault works without browser storage. */ }
  return history;
}

export const HomeView: React.FC<HomeViewProps> = ({
  scopeId, onHabitQueue,
  settings,
  channels,
  categories,
  memos,
  stats,
  onUpdateSettings,
  onOpenPalette,
  onOpenDocs,
  onOpenStream,
  onOpenBrain,
  onOpenCanvas,
  onOpenCalendar,
  syncVersion,
  onStatsChange,
  onOpenShare,
  onAddTodoList,
  onCreateMemo,
  onUpdateMemo,
  onToast,
}) => {
  const lang = settings.uiLanguage || 'en';
  const routineLabel = (item: string) => {
    const index = DEFAULT_HOME_CONFIG.routine.indexOf(item);
    const keys = ['routineFocus', 'routineIdeas', 'routineReview'] as const;
    return index < 0 || lang === 'en' ? item : t(lang, keys[index]);
  };
  const cfg: HomeConfig = React.useMemo(() => {
    const raw = settings.homeConfig;
    if (!raw) return DEFAULT_HOME_CONFIG;
    const customWidgets = Array.isArray(raw.customWidgets) ? raw.customWidgets : [];
    const customIds = new Set(customWidgets.map((w) => w.id));
    const coreSet = new Set<string>(CORE_WIDGETS);
    const hidden = Array.isArray(raw.hidden)
      ? raw.hidden.filter((id): id is HomeWidgetId => CORE_WIDGETS.includes(id))
      : [];
    const rawWidgets = Array.isArray(raw.widgets)
      ? raw.widgets.filter((id) => coreSet.has(id) || customIds.has(id))
      : [];
    if (!rawWidgets.includes('habits') && !hidden.includes('habits')) {
      rawWidgets.splice(Math.min(3, rawWidgets.length), 0, 'habits');
    }
    // Keep user ordering; append any core widgets not listed unless hidden
    const ordered = Array.from(new Set([
      ...rawWidgets,
      ...CORE_WIDGETS.filter((id) => !hidden.includes(id) && !rawWidgets.includes(id)),
      ...customWidgets.map((w) => w.id).filter((id) => !rawWidgets.includes(id)),
    ]));
    return {
      // Kept for older saved layouts; Home no longer shows a title.
      title: typeof raw.title === 'string' ? raw.title : 'Verriera Notes',
      widgets: ordered,
      hidden,
      routine: Array.isArray(raw.routine) ? raw.routine : DEFAULT_HOME_CONFIG.routine,
      customWidgets,
    };
  }, [settings.homeConfig]);

  const customMap = React.useMemo(() => {
    const m = new Map<string, CustomHomeWidget>();
    for (const w of cfg.customWidgets || []) m.set(w.id, w);
    return m;
  }, [cfg.customWidgets]);

  const [now, setNow] = React.useState(() => new Date());
  const [customizing, setCustomizing] = React.useState(false);
  const [quickOpen, setQuickOpen] = React.useState(false);
  const [quickDraft] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem('verriera.quickDraft') || 'null'); }
    catch { return null; }
  });
  const [quickText, setQuickText] = React.useState<string>(quickDraft?.text || '');
  const [quickCh, setQuickCh] = React.useState<string>(quickDraft?.channel || channels[0]?.id || 'inbox');
  const [quickSaving, setQuickSaving] = React.useState(false);
  React.useEffect(() => {
    try {
      if (quickText) localStorage.setItem('verriera.quickDraft', JSON.stringify({ text: quickText, channel: quickCh }));
      else localStorage.removeItem('verriera.quickDraft');
    } catch { if (quickText) onToast(t(lang, 'volatileDraft')); }
  }, [quickText, quickCh, onToast, lang]);
  const [pickedSection, setPickedSection] = React.useState(() => {
    try { return localStorage.getItem('verriera.taskSection') || ''; } catch { return ''; }
  });
  const [routineInput, setRoutineInput] = React.useState('');

  // Drag-and-drop state
  const [dragId, setDragId] = React.useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = React.useState<string | null>(null);

  // Add custom box form state
  const [newBoxKind, setNewBoxKind] = React.useState<CustomWidgetKind>('note');
  const [newBoxTitle, setNewBoxTitle] = React.useState('');

  // Per-custom-widget inline inputs
  const [customItemInputs, setCustomItemInputs] = React.useState<Record<string, string>>({});
  const [customLinkInputs, setCustomLinkInputs] = React.useState<Record<string, { label: string; url: string }>>({});

  const todayIso = toIsoDate(now);
  const [checks, setChecks] = React.useState<HomeChecks>({});
  const [checksBusy, setChecksBusy] = React.useState(true);
  const [checksFailed, setChecksFailed] = React.useState(false);
  const checksRequest = React.useRef(0);
  const imported = React.useRef(false);
  const { routine: routineDone = {}, custom: customDone = {} } = checks;

  React.useEffect(() => {
    const id = ++checksRequest.current;
    const legacy = imported.current ? {} : legacyChecks();
    setChecksBusy(true);
    if (!imported.current) setChecks(legacy[todayIso] || {});
    api.homeChecks(todayIso, Object.keys(legacy).length ? { legacy } : undefined)
      .then(data => {
        if (checksRequest.current !== id) return;
        imported.current = true;
        setChecks(data);
        setChecksFailed(false);
      })
      .catch(() => {
        if (checksRequest.current === id) setChecksFailed(true);
      })
      .finally(() => {
        if (checksRequest.current === id) setChecksBusy(false);
      });
    return () => { checksRequest.current++; };
  }, [todayIso, syncVersion]);

  React.useEffect(() => onMinute(() => setNow(new Date())), []);

  React.useEffect(() => {
    if (!channels.some((c) => c.id === quickCh) && channels[0]) setQuickCh(channels[0].id);
  }, [channels, quickCh]);

  const patchCfg = (next: Partial<HomeConfig>) => {
    onUpdateSettings({ homeConfig: { ...cfg, ...next } });
  };

  const toggleCoreWidget = (id: HomeWidgetId) => {
    const isHidden = cfg.hidden.includes(id);
    if (isHidden) {
      // Re-add to end of widgets list
      const widgets = cfg.widgets.includes(id) ? cfg.widgets : [...cfg.widgets, id];
      patchCfg({ hidden: cfg.hidden.filter((x) => x !== id), widgets });
    } else {
      patchCfg({ hidden: [...cfg.hidden, id] });
    }
  };

  const removeBox = async (id: string) => {
    const box = (cfg.customWidgets || []).find((w) => w.id === id);
    if (box && (box.content?.trim() || box.items?.length || box.links?.length) && !(await appConfirm({
      title: t(lang, 'deleteNamed').replace('{name}', () => box.title), message: t(lang, 'boxDeleteImpact'),
      confirmText: t(lang, 'delete'), cancelText: t(lang, 'cancel'), danger: true,
    }))) return;
    if (CORE_WIDGETS.includes(id as HomeWidgetId)) {
      const coreId = id as HomeWidgetId;
      patchCfg({ hidden: cfg.hidden.includes(coreId) ? cfg.hidden : [...cfg.hidden, coreId] });
    } else {
      patchCfg({
        widgets: cfg.widgets.filter((x) => x !== id),
        customWidgets: (cfg.customWidgets || []).filter((w) => w.id !== id),
      });
    }
  };

  // The user's own boxes and routine stay; only the order and the hidden boxes go back.
  const resetLayout = () => patchCfg({
    widgets: [...DEFAULT_HOME_CONFIG.widgets, ...(cfg.customWidgets || []).map((w) => w.id)],
    hidden: [],
  });

  const visibleWidgets = React.useMemo(
    () => cfg.widgets.filter((id) => !cfg.hidden.includes(id as HomeWidgetId)),
    [cfg.widgets, cfg.hidden]
  );

  const reorderVisible = (fromId: string, toId: string) => {
    if (!fromId || !toId || fromId === toId) return;
    const vis = [...visibleWidgets];
    const fromIdx = vis.indexOf(fromId);
    const toIdx = vis.indexOf(toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = vis.splice(fromIdx, 1);
    vis.splice(toIdx, 0, moved);
    const hiddenCores = cfg.widgets.filter((id) => cfg.hidden.includes(id as HomeWidgetId));
    patchCfg({ widgets: [...vis, ...hiddenCores] });
  };

  const nudgeWidget = (id: string, dir: -1 | 1) => {
    const i = visibleWidgets.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= visibleWidgets.length) return;
    reorderVisible(id, visibleWidgets[j]);
  };

  const handleAddCustomBox = () => {
    const fallbackTitle =
      newBoxKind === 'note'
        ? t(lang, 'boxKindNote')
        : newBoxKind === 'checklist'
          ? t(lang, 'boxKindChecklist')
          : t(lang, 'boxKindLinks');
    const title = newBoxTitle.trim() || fallbackTitle;
    const id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const box: CustomHomeWidget = {
      id,
      kind: newBoxKind,
      title,
      content: '',
      items: [],
      links: [],
    };
    patchCfg({
      customWidgets: [...(cfg.customWidgets || []), box],
      widgets: [...cfg.widgets, id],
    });
    setNewBoxTitle('');
  };

  const updateCustomWidget = (id: string, patch: Partial<CustomHomeWidget>) => {
    const next = (cfg.customWidgets || []).map((w) => (w.id === id ? { ...w, ...patch } : w));
    patchCfg({ customWidgets: next });
  };

  const toggleCheck = async (group: keyof HomeChecks, key: string) => {
    const id = ++checksRequest.current;
    setChecksBusy(true);
    try {
      const changes = { [group]: { [key]: !checks[group]?.[key] } };
      const saved = await api.homeChecks(todayIso, { changes });
      if (id === checksRequest.current) setChecks(saved);
    } catch { onToast(t(lang, 'checkError')); }
    finally { if (id === checksRequest.current) setChecksBusy(false); }
  };

  // Today's routine ticks are saved by position, so when an item is removed
  // the ticks below it move up one place to stay with their items.
  const removeRoutineItem = (idx: number) => {
    patchCfg({ routine: cfg.routine.filter((_, i) => i !== idx) });
    void shiftChecks('routine', '', idx, cfg.routine.length);
  };

  // Ticks are kept by position, so the ones below a removed line move up with their text.
  const shiftChecks = async (group: 'routine' | 'custom', prefix: string, idx: number, count: number) => {
    const done = checks[group] || {};
    const shifted: Record<string, boolean> = {};
    for (let i = idx; i < count; i++) {
      const next = i + 1 < count ? !!done[`${prefix}${i + 1}`] : false;
      if (!!done[`${prefix}${i}`] !== next) shifted[`${prefix}${i}`] = next;
    }
    if (!Object.keys(shifted).length) return;
    const id = ++checksRequest.current;
    setChecks((prev) => ({ ...prev, [group]: { ...(prev[group] || {}), ...shifted } }));
    setChecksBusy(true);
    try {
      const saved = await api.homeChecks(todayIso, { changes: { [group]: shifted } });
      if (id === checksRequest.current) setChecks(saved);
    } catch { onToast(t(lang, 'checkError')); }
    finally { if (id === checksRequest.current) setChecksBusy(false); }
  };

  const handleQuickSave = async () => {
    if (!quickText.trim() || quickSaving) return;
    setQuickSaving(true);
    try {
      const saved = await onCreateMemo({ channel: quickCh, body: quickText.trim() }, 'verriera.quickDraft');
      setQuickText('');
      setQuickOpen(false);
      if (saved) onToast(t(lang, 'savedToRoom').replace('{room}', () => channels.find((c) => c.id === quickCh)?.name || quickCh));
    } catch (err: any) { onToast(err.message); }
    finally { setQuickSaving(false); }
  };

  // Every section's tasks, except the sections kept off Home. Daily ones join the Daily Routine
  // and Horizon ones stay in their list.
  const sections = React.useMemo(() => taskSections(memos, channels, categories, todayIso), [memos, channels, categories, todayIso]);
  const homeSections = sections.filter((s) => s.category?.tasksHome !== false);
  const dailyTasks = homeSections.flatMap((s) => s.rows.filter((r) => r.tag === 'daily').map((row) => ({ row, section: s })));
  const taskBoxes = homeSections
    .map((s) => ({ ...s, rows: s.rows.filter((r) => !r.done && r.tag !== 'daily' && r.tag !== 'horizon') }))
    .filter((s) => s.rows.length);
  const openCount = taskBoxes.reduce((n, s) => n + s.rows.length, 0);
  const withList = sections.filter((s) => s.room);
  const withoutList = sections.filter((s) => s.category && !s.room);
  const taskSection = [...withList, ...withoutList].find((s) => s.id === pickedSection) || withList[0] || withoutList[0];
  const tickTask = (row: TaskRow) => void onUpdateMemo(row.memo.id, { body: toggleTaskLine(row.memo.body, row.line, todayIso) });
  const handleAddTask = async (body: string) => {
    try {
      const room = taskSection?.room?.id || (taskSection ? await onAddTodoList(taskSection.id) : 'inbox');
      return await onCreateMemo({ channel: room, body, kind: 'task' });
    } catch (err: any) { onToast(err.message); return false; }
  };

  const recentHighlights = React.useMemo(() => {
    const out: { id: string; quote: string; note?: string; timestamp?: string; url?: string; channel: string }[] = [];
    for (const m of [...memos].reverse()) {
      for (const h of m.highlights || []) {
        out.push({ id: h.id, quote: h.quote, note: h.note, timestamp: h.timestamp, url: h.url, channel: m.channel });
        if (out.length >= 4) return out;
      }
    }
    return out;
  }, [memos]);

  const hour = now.getHours();
  const greeting =
    hour < 12 ? t(lang, 'goodMorning') : hour < 18 ? t(lang, 'goodAfternoon') : t(lang, 'goodEvening');
  const timeStr = now.toLocaleTimeString(localeOf(lang), { hour: '2-digit', minute: '2-digit' });
  const dateStr = now.toLocaleDateString(localeOf(lang), {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const streak = computeStreak(stats.heatmap);

  const wrapCard = (id: string, label: string, extraClass: string, content: React.ReactNode, customBox?: CustomHomeWidget) => {
    const idx = visibleWidgets.indexOf(id);
    const isDragging = dragId === id;
    const isDrop = dropTargetId === id && dragId !== null && dragId !== id;

    return (
      <section
        key={id}
        className={`hm-card ${extraClass} ${customizing ? 'editing' : ''} ${isDragging ? 'dragging' : ''} ${isDrop ? 'drop-target' : ''}`}
        draggable={customizing}
        onDragStart={(e) => {
          if (!customizing) return;
          const tag = (e.target as HTMLElement)?.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') {
            e.preventDefault();
            return;
          }
          setDragId(id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', id);
        }}
        onDragOver={(e) => {
          if (!customizing || !dragId || dragId === id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dropTargetId !== id) setDropTargetId(id);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          if (dropTargetId === id) setDropTargetId(null);
        }}
        onDrop={(e) => {
          if (!customizing) return;
          e.preventDefault();
          const from = e.dataTransfer.getData('text/plain') || dragId;
          if (from && from !== id) reorderVisible(from, id);
          setDragId(null);
          setDropTargetId(null);
        }}
        onDragEnd={() => {
          setDragId(null);
          setDropTargetId(null);
        }}
      >
        {customizing && (
          <div className="hm-edit-bar">
            <div className="hm-drag-grip" title={t(lang, 'dragToReorder')}>
              <GripVertical size={13} />
              {customBox ? (
                <input
                  className="hm-edit-title-input"
                  value={customBox.title}
                  onChange={(e) => updateCustomWidget(customBox.id, { title: e.target.value })}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span>{label}</span>
              )}
            </div>
            <button
              type="button"
              className="hm-edit-act"
              disabled={idx <= 0}
              onClick={() => nudgeWidget(id, -1)}
              title={t(lang, 'tipLeft')}
            >
              <ArrowLeft size={12} />
            </button>
            <button
              type="button"
              className="hm-edit-act"
              disabled={idx < 0 || idx >= visibleWidgets.length - 1}
              onClick={() => nudgeWidget(id, 1)}
              title={t(lang, 'tipRight')}
            >
              <ArrowRight size={12} />
            </button>
            <button
              type="button"
              className="hm-edit-act danger"
              onClick={() => void removeBox(id)}
              title={t(lang, 'removeBox')}
            >
              <Trash2 size={12} />
            </button>
          </div>
        )}
        {content}
      </section>
    );
  };

  const renderWidget = (id: string) => {
    if (id === 'stats') {
      return wrapCard(
        id,
        t(lang, 'widgetStats'),
        '',
        <>
          <div className="hm-card-label">{t(lang, 'vaultPulse')}</div>
          <div className="hm-stats">
            <div className="hm-stat">
              <strong>{stats.totals.memos}</strong>
              <span>{t(lang, 'memos')}</span>
            </div>
            <div className="hm-stat">
              <strong>{stats.totals.notes}</strong>
              <span>{t(lang, 'brainNotes')}</span>
            </div>
            <div className="hm-stat">
              <strong>{stats.totals.canvases}</strong>
              <span>{t(lang, 'canvases')}</span>
            </div>
            <div className="hm-stat">
              <strong>{stats.tags.length}</strong>
              <span>{t(lang, 'tags')}</span>
            </div>
            <div className="hm-stat">
              <strong className={streak > 0 ? 'accent' : ''}>{streak}</strong>
              <span>{t(lang, 'dayStreak')}</span>
            </div>
          </div>
        </>
      );
    }

    if (id === 'clock') {
      return wrapCard(
        id,
        t(lang, 'widgetClock'),
        'hm-clock-card',
        <>
          <div className="hm-greeting">{greeting}</div>
          <div className="hm-clock">{timeStr}</div>
          <div className="hm-date">{dateStr}</div>
        </>
      );
    }

    if (id === 'habits') {
      return wrapCard(id, t(lang, 'widgetHabits'), 'hm-habits',
        <Habits key={scopeId} scopeId={scopeId} today={todayIso} lang={lang}
          data={stats.habits} channels={channels} onMemo={onCreateMemo}
          onStats={onStatsChange} onQueue={onHabitQueue} toast={onToast} />);
    }
    if (id === 'routine') {
      // Count only ticks of items still in the list.
      const doneCount = cfg.routine.filter((_, i) => routineDone[i]).length + dailyTasks.filter((d) => d.row.done).length;
      return wrapCard(
        id,
        t(lang, 'widgetRoutine'),
        '',
        <>
          <div className="hm-card-label">
            <span>{t(lang, 'dailyRoutine')}</span>
            <span className="hm-meta-num">
              {doneCount}/{cfg.routine.length + dailyTasks.length}
            </span>
          </div>
          <div className="hm-list">
            {cfg.routine.map((item, idx) => (
              <div key={idx} className="hm-row">
                <input
                  type="checkbox"
                  checked={!!routineDone[idx]}
                  disabled={checksBusy || checksFailed}
                  onChange={() => toggleCheck('routine', String(idx))}
                />
                <span className={routineDone[idx] ? 'done' : ''}>{routineLabel(item)}</span>
                {/* Shown on hover (always on touch screens and while customizing). */}
                <button
                  type="button"
                  className={`memo-act-btn hm-row-remove ${customizing ? 'shown' : ''}`}
                  title={t(lang, 'delete')}
                  aria-label={`${t(lang, 'delete')}: ${routineLabel(item)}`}
                  disabled={checksBusy}
                  onClick={() => removeRoutineItem(idx)}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
            {dailyTasks.map(({ row, section }) => (
              <div key={`${row.memo.id}_${row.line}`} className="hm-row">
                <input type="checkbox" checked={row.done} aria-label={plainText(row.text)} onChange={() => tickTask(row)} />
                <span className={`hm-task-txt ${row.done ? 'done' : ''}`}>{plainText(row.text)}</span>
                <button type="button" className="hm-ch-link" onClick={() => onOpenStream(section.room?.id || row.memo.channel)}>
                  {section.category?.name || t(lang, 'todoOther')}
                </button>
              </div>
            ))}
          </div>
          <InlineAdd placeholder={t(lang, 'addRoutinePh')} value={routineInput} onChange={setRoutineInput}
            onAdd={(item) => patchCfg({ routine: [...cfg.routine, item] })} />
        </>
      );
    }

    if (id === 'calendar') {
      return wrapCard(
        id,
        t(lang, 'widgetCalendar'),
        'hm-cal-clean',
        <HeatmapCalendar
          lang={lang}
          heatmap={stats.heatmap}
          selectedDate={null}
          onSelectDate={(d) => onOpenCalendar(d || todayIso)}
        />
      );
    }

    if (id === 'schedule') {
      return wrapCard(
        id, t(lang, 'widgetSchedule'), 'hm-schedule',
        <TodaySchedule key={todayIso + '-' + syncVersion} date={todayIso} lang={lang}
          onOpenCalendar={onOpenCalendar} onStatsChange={onStatsChange} onToast={onToast} />
      );
    }

    if (id === 'tasks') {
      const limit = taskBoxes.length > 2 ? 3 : 6;
      return wrapCard(
        id,
        t(lang, 'widgetTasks'),
        taskBoxes.length > 1 ? 'hm-tasks-wide' : '',
        <>
          <div className="hm-card-label">
            <span>{t(lang, 'openTasks')}</span>
            <span className="hm-meta-num">{openCount}</span>
          </div>
          <TaskInput lang={lang} onAdd={handleAddTask}>
            {sections.length > 0 && (
              <select className="todo-pick" aria-label={t(lang, 'taskSection')} title={t(lang, 'taskSection')}
                value={taskSection?.id || ''}
                onChange={(e) => {
                  setPickedSection(e.target.value);
                  try { localStorage.setItem('verriera.taskSection', e.target.value); } catch { /* storage unavailable */ }
                }}>
                {withList.map((s) => <option key={s.id} value={s.id}>{s.category!.name}</option>)}
                {/* The list is made when the first task is added, not when the section is picked. */}
                {withoutList.length > 0 && (
                  <optgroup label={t(lang, 'todoStartList')}>
                    {withoutList.map((s) => <option key={s.id} value={s.id}>{s.category!.name}</option>)}
                  </optgroup>
                )}
              </select>
            )}
          </TaskInput>
          {taskBoxes.length === 0 ? (
            <div className="hm-muted">{t(lang, 'allCaughtUp')}</div>
          ) : (
            <div className={`hm-task-boxes ${taskBoxes.length === 2 || taskBoxes.length === 4 ? 'pairs' : ''}`}>
              {taskBoxes.map((s) => {
                const open = () => onOpenStream(s.room?.id || s.rows[0].memo.channel);
                return (
                  <div key={s.id} className="hm-task-box">
                    <button type="button" className="hm-task-head" onClick={open}>
                      <span>{s.category?.name || t(lang, 'todoOther')}</span>
                      <span className="hm-meta-num">{s.rows.length}</span>
                    </button>
                    {s.rows.slice(0, limit).map((row) => (
                      <div key={`${row.memo.id}_${row.line}`} className="hm-row">
                        <input type="checkbox" checked={false} aria-label={plainText(row.text)} onChange={() => tickTask(row)} />
                        <span className="hm-task-txt">
                          {plainText(row.text)}
                          {row.heading && <small>{plainText(row.heading)}</small>}
                        </span>
                        {row.tag === 'hot' && <HotBadge lang={lang} />}
                      </div>
                    ))}
                    {s.rows.length > limit && (
                      <button type="button" className="hm-task-more" onClick={open}>
                        {t(lang, 'todoMore').replace('{count}', String(s.rows.length - limit))}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      );
    }

    if (id === 'highlights') {
      return wrapCard(
        id,
        t(lang, 'widgetHighlights'),
        '',
        <>
          <div className="hm-card-label">
            <span>{t(lang, 'recentHighlights')}</span>
          </div>
          <div className="hm-list">
            {recentHighlights.length === 0 ? (
              <div className="hm-muted">{t(lang, 'noHighlightsYet')}</div>
            ) : (
              recentHighlights.map((h) => {
                const jump = h.url ? buildTimestampUrl(h.url, h.timestamp) : '';
                return (
                  <div key={h.id} className="hm-hl-row">
                    <div className="hm-hl-quote">{h.quote || h.note}</div>
                    <div className="hm-hl-meta">
                      <button
                        type="button"
                        className="hm-ch-link"
                        onClick={() => onOpenStream(h.channel)}
                      >
                        #{channels.find(c => c.id === h.channel)?.name || h.channel}
                      </button>
                      {h.timestamp &&
                        (jump ? (
                          <a href={jump} target="_blank" rel="noreferrer" className="hl-ts-pill">
                            {h.timestamp}
                          </a>
                        ) : (
                          <span className="hl-ts-pill">{h.timestamp}</span>
                        ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      );
    }

    const custom = customMap.get(id);
    if (!custom) return null;

    if (custom.kind === 'note') {
      return wrapCard(
        id,
        custom.title,
        '',
        <>
          <div className="hm-card-label">
            <span>{custom.title}</span>
          </div>
          <MicField value={custom.content || ''} onChange={(text) => updateCustomWidget(custom.id, { content: text })}>
            <textarea
              className="hm-custom-textarea"
              placeholder={t(lang, 'customNotePh')}
              value={custom.content || ''}
              onChange={(e) => updateCustomWidget(custom.id, { content: e.target.value })}
            />
          </MicField>
        </>,
        custom
      );
    }

    if (custom.kind === 'checklist') {
      const items = custom.items || [];
      const itemVal = customItemInputs[custom.id] || '';
      const doneCnt = items.filter((_, i) => customDone[`${custom.id}:${i}`]).length;
      return wrapCard(
        id,
        custom.title,
        '',
        <>
          <div className="hm-card-label">
            <span>{custom.title}</span>
            <span className="hm-meta-num">
              {doneCnt}/{items.length}
            </span>
          </div>
          <div className="hm-list">
            {items.map((item, idx) => {
              const k = `${custom.id}:${idx}`;
              return (
                <div key={idx} className="hm-row">
                  <input
                    type="checkbox"
                    checked={!!customDone[k]}
                    disabled={checksBusy || checksFailed}
                    onChange={() => toggleCheck('custom', k)}
                  />
                  <span className={customDone[k] ? 'done' : ''}>{item}</span>
                  {customizing && (
                    <button
                      type="button"
                      className="memo-act-btn"
                      style={{ width: 20, height: 20 }}
                      disabled={checksBusy}
                      onClick={() => {
                        updateCustomWidget(custom.id, { items: items.filter((_, i) => i !== idx) });
                        void shiftChecks('custom', `${custom.id}:`, idx, items.length);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <InlineAdd placeholder={t(lang, 'addItemPh')} value={itemVal}
            onChange={(text) => setCustomItemInputs((p) => ({ ...p, [custom.id]: text }))}
            onAdd={(item) => updateCustomWidget(custom.id, { items: [...items, item] })} />
        </>,
        custom
      );
    }

    if (custom.kind === 'links') {
      const links = custom.links || [];
      const draft = customLinkInputs[custom.id] || { label: '', url: '' };
      const addLink = () => {
        const clean = sanitizeUrl(draft.url);
        if (!clean) {
          onToast(t(lang, 'invalidUrl'));
          return;
        }
        let host = clean;
        try {
          host = new URL(clean).hostname.replace(/^www\./, '');
        } catch {}
        updateCustomWidget(custom.id, {
          links: [...links, { label: draft.label.trim() || host, url: clean }],
        });
        setCustomLinkInputs((p) => ({ ...p, [custom.id]: { label: '', url: '' } }));
      };

      return wrapCard(
        id,
        custom.title,
        '',
        <>
          <div className="hm-card-label">
            <span>{custom.title}</span>
            <span className="hm-meta-num">{links.length}</span>
          </div>
          <div className="hm-list">
            {links.length === 0 && <div className="hm-muted">{t(lang, 'linkUrlPh')}</div>}
            {links.map((lk, idx) => (
              <div key={idx} className="hm-link-row">
                <a href={lk.url} target="_blank" rel="noreferrer" className="hm-link-anchor">
                  <ExternalLink size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <span>{lk.label}</span>
                </a>
                {customizing && (
                  <button
                    type="button"
                    className="memo-act-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={() =>
                      updateCustomWidget(custom.id, {
                        links: links.filter((_, i) => i !== idx),
                      })
                    }
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="hm-inline-add" style={{ flexWrap: 'wrap' }}>
            <input
              style={{ flex: '1 1 90px' }}
              placeholder={t(lang, 'linkLabelPh')}
              value={draft.label}
              onChange={(e) =>
                setCustomLinkInputs((p) => ({ ...p, [custom.id]: { ...draft, label: e.target.value } }))
              }
            />
            <input
              style={{ flex: '2 1 130px' }}
              placeholder={t(lang, 'linkUrlPh')}
              value={draft.url}
              onChange={(e) =>
                setCustomLinkInputs((p) => ({ ...p, [custom.id]: { ...draft, url: e.target.value } }))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') addLink();
              }}
            />
            <button type="button" onClick={addLink}>
              {t(lang, 'addLink')}
            </button>
          </div>
        </>,
        custom
      );
    }

    return null;
  };

  return (
    <div className="hm-wrap">
      <div className="hm-inner">
        {checksFailed && <div role="alert" className="queue-warning">{t(lang, 'checkError')}</div>}
        {/* Clean Minimal Hero */}
        <header className="hm-hero">
          <div className="hm-icons">
            <button type="button" title={t(lang, 'stream')} onClick={() => onOpenStream('all')}>
              <MessageSquareText size={15} />
            </button>
            <button type="button" title={t(lang, 'docs')} onClick={onOpenDocs}>
              <FileText size={15} />
            </button>
            <button type="button" title={t(lang, 'brain')} onClick={() => onOpenBrain()}>
              <Brain size={15} />
            </button>
            <button type="button" title={t(lang, 'canvas')} onClick={() => onOpenCanvas()}>
              <Network size={15} />
            </button>
            <button type="button" title={t(lang, 'calendar')} onClick={() => onOpenCalendar(todayIso)}>
              <CalendarDays size={15} />
            </button>
            <button type="button" title={t(lang, 'shareBtn')} onClick={onOpenShare}>
              <Share2 size={15} />
            </button>
            <button
              type="button"
              className={customizing ? 'active' : ''}
              title={t(lang, 'customizeHome')}
              onClick={() => setCustomizing((v) => !v)}
            >
              <SlidersHorizontal size={15} />
            </button>
          </div>

          <div className="hm-search-row">
            <button type="button" className="hm-search" onClick={onOpenPalette}>
              <Search size={14} />
              <span>{t(lang, 'searchJump')}</span>
              <span className="kbd">Ctrl+K</span>
            </button>
            <button
              type="button"
              className="hm-new-btn"
              onClick={() => setQuickOpen((v) => !v)}
            >
              <Plus size={14} /> {t(lang, 'quickEntry')}
            </button>
          </div>

          {/* Optional Inline Quick Entry */}
          {quickOpen && (
            <div className="hm-popover-card">
              <MicField value={quickText} onChange={setQuickText} disabled={quickSaving}>
                <textarea
                  autoFocus
                  rows={2}
                  className="field-textarea"
                  placeholder={t(lang, 'quickEntryPh')}
                  disabled={quickSaving}
                  value={quickText}
                  onChange={(e) => setQuickText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleQuickSave();
                    }
                    if (e.key === 'Escape') setQuickOpen(false);
                  }}
                />
              </MicField>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <select
                  className="field-select"
                  style={{ width: 170, padding: '5px 8px', fontSize: 12 }}
                  value={quickCh}
                  onChange={(e) => setQuickCh(e.target.value)}
                >
                  {channels.filter((c) => !c.archived).map((c) => (
                    <option key={c.id} value={c.id}>#{c.name}</option>
                  ))}
                </select>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn btn-ghost" style={{ height: 28 }} onClick={() => setQuickOpen(false)}>
                    {t(lang, 'cancel')}
                  </button>
                  <button type="button" className="btn btn-primary" style={{ height: 28 }} onClick={handleQuickSave}>
                    {t(lang, 'save')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Customize Panel: Toggle built-ins + Create Custom Boxes + Drag hint */}
          {customizing && (
            <div className="hm-popover-card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--accent)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <GripVertical size={12} /> {t(lang, 'dragToReorder')}
                  </span>
                  <button type="button" className="pill-tab" onClick={resetLayout}>
                    <RotateCcw size={12} /> {t(lang, 'resetLayout')}
                  </button>
                  <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => setCustomizing(false)}>
                    <X size={14} />
                  </button>
                </div>
              </div>

              <div className="hm-toggle-grid">
                {CORE_WIDGETS.map((id) => {
                  const shown = !cfg.hidden.includes(id);
                  return (
                    <div key={id} className={`hm-wt ${shown ? 'on' : ''}`}>
                      <label>
                        <input
                          type="checkbox"
                          checked={shown}
                          onChange={() => toggleCoreWidget(id)}
                        />
                        {t(lang, WIDGET_LABELS[id])}
                      </label>
                    </div>
                  );
                })}
              </div>

              {/* Create New Custom Box */}
              <div className="hm-add-box-row">
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginRight: 2 }}>
                  {t(lang, 'newCustomBox')}:
                </span>
                <select
                  className="field-select"
                  style={{ width: 145, height: 30, fontSize: 12, padding: '3px 8px' }}
                  value={newBoxKind}
                  onChange={(e) => setNewBoxKind(e.target.value as CustomWidgetKind)}
                >
                  <option value="note">{t(lang, 'boxKindNote')}</option>
                  <option value="checklist">{t(lang, 'boxKindChecklist')}</option>
                  <option value="links">{t(lang, 'boxKindLinks')}</option>
                </select>
                <input
                  className="field-input"
                  style={{ flex: '1 1 180px', height: 30, fontSize: 12.5 }}
                  placeholder={t(lang, 'boxTitlePh')}
                  value={newBoxTitle}
                  onChange={(e) => setNewBoxTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddCustomBox();
                  }}
                />
                <button type="button" className="btn btn-primary" style={{ height: 30, fontSize: 12 }} onClick={handleAddCustomBox}>
                  {newBoxKind === 'note' ? <StickyNote size={13} /> : newBoxKind === 'checklist' ? <CheckSquare size={13} /> : <Link2 size={13} />}
                  {t(lang, 'addBox')}
                </button>
              </div>
            </div>
          )}
        </header>

        {/* Balanced Symmetrical 3-Column Grid (drag & reorder directly in Customize mode) */}
        <div className="hm-grid">
          {visibleWidgets.length === 0 ? (
            <div className="hm-empty-home">{t(lang, 'emptyHomeHint')}</div>
          ) : (
            visibleWidgets.map((id) => renderWidget(id))
          )}
        </div>
      </div>
    </div>
  );
};
