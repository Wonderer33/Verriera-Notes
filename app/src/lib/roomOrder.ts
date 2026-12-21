import type { ChannelsDoc } from '../types';

/** Where "Move to top / up / down / bottom" sends a room or a category. */
export type Step = 'top' | 'up' | 'down' | 'bottom';

/** The rooms shown under a category, in order. Archived rooms live in their own list. */
function shownRooms(doc: ChannelsDoc, categoryId: string, except?: string) {
  return doc.channels.filter((c) => c.category === categoryId && !c.archived && c.id !== except);
}

/** Put a room in a category, before another room there, or after its last room (beforeId null). */
export function placeRoom(doc: ChannelsDoc, roomId: string, categoryId: string, beforeId: string | null): ChannelsDoc | null {
  const room = doc.channels.find((c) => c.id === roomId);
  if (!room || !doc.categories.some((c) => c.id === categoryId) || beforeId === roomId) return null;
  const rest = doc.channels.filter((c) => c.id !== roomId);
  let at = beforeId ? rest.findIndex((c) => c.id === beforeId) : -1;
  if (at < 0) {
    const last = rest.map((c) => c.category).lastIndexOf(categoryId);
    at = last < 0 ? rest.length : last + 1;
  }
  const channels = [...rest.slice(0, at), { ...room, category: categoryId }, ...rest.slice(at)];
  const same = channels.every((c, i) => c.id === doc.channels[i].id) && room.category === categoryId;
  return same ? null : { ...doc, channels };
}

/** Put a category before another one, or last (beforeId null). */
export function placeCategory(doc: ChannelsDoc, categoryId: string, beforeId: string | null): ChannelsDoc | null {
  const cat = doc.categories.find((c) => c.id === categoryId);
  if (!cat || beforeId === categoryId) return null;
  const rest = doc.categories.filter((c) => c.id !== categoryId);
  const found = beforeId ? rest.findIndex((c) => c.id === beforeId) : -1;
  const at = found < 0 ? rest.length : found;
  const categories = [...rest.slice(0, at), cat, ...rest.slice(at)];
  return categories.every((c, i) => c.id === doc.categories[i].id) ? null : { ...doc, categories };
}

function stepTarget<T extends { id: string }>(list: T[], id: string, step: Step): string | null | undefined {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return undefined;
  if (step === 'top') return i === 0 ? undefined : list[0].id;
  if (step === 'up') return i === 0 ? undefined : list[i - 1].id;
  if (i === list.length - 1) return undefined;
  if (step === 'down') return list[i + 2]?.id ?? null;
  return null;
}

/** Move a room within its category; null when it is already there. */
export function stepRoom(doc: ChannelsDoc, roomId: string, step: Step): ChannelsDoc | null {
  const room = doc.channels.find((c) => c.id === roomId);
  if (!room || room.archived) return null;
  const before = stepTarget(shownRooms(doc, room.category), roomId, step);
  return before === undefined ? null : placeRoom(doc, roomId, room.category, before);
}

export function stepCategory(doc: ChannelsDoc, categoryId: string, step: Step): ChannelsDoc | null {
  const before = stepTarget(doc.categories, categoryId, step);
  return before === undefined ? null : placeCategory(doc, categoryId, before);
}

/** Which way a room (in its category) or a category can still go. */
export function canStep(list: { id: string }[], id: string) {
  const i = list.findIndex((x) => x.id === id);
  return { up: i > 0, down: i >= 0 && i < list.length - 1 };
}
export function roomSteps(doc: ChannelsDoc, roomId: string) {
  const room = doc.channels.find((c) => c.id === roomId);
  return room && !room.archived ? canStep(shownRooms(doc, room.category), roomId) : { up: false, down: false };
}

/** Drop a dragged room just before or after a room in the sidebar. */
export function dropRoom(doc: ChannelsDoc, roomId: string, targetId: string, where: 'before' | 'after'): ChannelsDoc | null {
  const target = doc.channels.find((c) => c.id === targetId);
  if (!target || targetId === roomId) return null;
  if (where === 'before') return placeRoom(doc, roomId, target.category, targetId);
  const siblings = shownRooms(doc, target.category, roomId);
  const next = siblings[siblings.findIndex((c) => c.id === targetId) + 1];
  return placeRoom(doc, roomId, target.category, next?.id ?? null);
}

export function dropCategory(doc: ChannelsDoc, categoryId: string, targetId: string, where: 'before' | 'after'): ChannelsDoc | null {
  if (targetId === categoryId) return null;
  if (where === 'before') return placeCategory(doc, categoryId, targetId);
  const rest = doc.categories.filter((c) => c.id !== categoryId);
  const next = rest[rest.findIndex((c) => c.id === targetId) + 1];
  return placeCategory(doc, categoryId, next?.id ?? null);
}
