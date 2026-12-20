import { api, ApiError } from '../api';
import type { StatsData } from '../types';
import { cacheHabitStats, listHabitChecks, newLocalId, setMeta, type PendingHabit } from './offlineStore';

let lastTime = 0;
export function queueHabit(scopeId: string, id: string, date: string, change: { value?: number; note?: string }) {
  lastTime = Math.max(lastTime + 1, Date.now());
  const updatedAt = new Date(lastTime).toISOString();
  const key = 'habit:' + scopeId + '/' + updatedAt + '/' + newLocalId();
  return setMeta(key, { key, scopeId, id, date, updatedAt, ...change });
}

export async function flushHabits(scopeId: string) {
  const checks = await listHabitChecks(scopeId);
  for (const check of checks) {
    try {
      const response = await api.habits(scopeId, 'POST', '/' + check.id + '/check', check);
      await cacheHabitStats(scopeId, response.stats);
    } catch (error) {
      // A deleted habit cannot be resurrected by an offline phone.
      if (!(error instanceof ApiError && error.status === 404 && error.message === 'Habit not found')) throw error;
    }
    await setMeta(check.key, null);
  }
  return checks.length;
}

export function overlayHabits(stats: StatsData, checks: PendingHabit[], scope?: string): StatsData {
  const data = stats.habits;
  if (!data || !checks.length) return stats;
  const logs = { ...data.logs };
  const heatmap = { ...stats.heatmap };
  for (const check of checks) {
    if (check.scopeId !== scope) continue;
    const { date, id } = check;
    const habit = data.items.find(h => h.id === id);
    const prev = logs[date]?.[id];
    if (!habit || (prev?.updatedAt && Date.parse(prev.updatedAt) >= Date.parse(check.updatedAt))) continue;
    const value = check.value ?? prev?.value ?? 0;
    logs[date] = { ...logs[date], [id]: {
      value, completed: value >= habit.target, note: check.note ?? prev?.note ?? '', updatedAt: check.updatedAt,
    }};
    heatmap[date] = {
      ...(heatmap[date] || { count: 0, voice: 0, sketch: 0, tasks: 0 }),
      habits: data.items.filter(h => logs[date][h.id]?.completed).map(h => h.name),
    };
  }
  return { ...stats, habits: { ...data, logs }, heatmap };
}
