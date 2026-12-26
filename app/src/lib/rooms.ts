import type { ChannelsDoc } from '../types';
import type { PendingRoom } from './offlineStore';

/** The rooms of the PC with those that were made on this device and are still waiting to be sent. */
export function overlayRooms(doc: ChannelsDoc, pending: PendingRoom[], scopeId?: string): ChannelsDoc {
  const mine = pending.filter((room) => room.scopeId === scopeId);
  if (!mine.length) return doc;
  const categories = [...doc.categories];
  const channels = [...doc.channels];
  for (const { id, kind, payload } of mine) {
    if (kind === 'category' && !categories.some((c) => c.id === id)) {
      categories.push({ id, name: payload.name, color: payload.color || '#e5a94c', icon: payload.icon });
    }
  }
  for (const { id, kind, payload } of mine) {
    if (kind !== 'room' || channels.some((c) => c.id === id)) continue;
    // Its category may have been deleted on the PC. The PC then uses the first one too.
    const category = categories.some((c) => c.id === payload.category) ? payload.category! : categories[0]?.id || '';
    const room = {
      id, category, name: payload.name, literalName: true, icon: payload.icon || 'hash',
      description: payload.description || '', color: payload.color || '#e5a94c',
      ...(payload.todo === undefined ? {} : { todo: payload.todo }),
    };
    const first = payload.todo ? channels.findIndex((c) => c.category === category) : -1;
    channels.splice(first < 0 ? channels.length : first, 0, room);
  }
  return { categories, channels };
}
