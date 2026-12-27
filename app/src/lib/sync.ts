import { ApiError } from '../api';
import type { Memo } from '../types';

// The queue of old versions. offlineStore.ts moves its entries to IndexedDB; what cannot be moved can be downloaded.
const QUEUE_KEY = 'atrium.syncQueue';

interface QueuedMemo {
  localId: string;
  queuedAt: string;
  payload: Partial<Memo> & { body: string };
}

export function isNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof Error && ['TimeoutError', 'AbortError'].includes(err.name)) return true;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /failed to fetch|network|load failed|fetch/i.test(msg);
}

function readSyncQueue(): QueuedMemo[] {
  const raw = localStorage.getItem(QUEUE_KEY);
  if (raw == null) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every(q => typeof q?.localId === 'string' &&
    typeof q.queuedAt === 'string' && typeof q.payload?.body === 'string')) {
    throw new Error('Unreadable offline queue');
  }
  return parsed;
}

export function recoveryDownload() {
  const raw = localStorage.getItem(QUEUE_KEY);
  if (raw == null) throw new Error('Offline storage unavailable');
  try {
    const memos = queuedMemosAsOptimistic();
    return {
      filename: 'unsynced.verriera-notes.json',
      data: { format: 'verriera-notes-share', version: 1, title: 'Offline recovery',
        exportedAt: new Date().toISOString(), includes: { memos }, attachments: {} },
    };
  } catch {
    return { filename: 'offline-queue-recovery.json', data: { raw } };
  }
}

export async function requestPersistence() {
  try {
    const storage = globalThis.navigator?.storage;
    if (storage?.persist && !(await storage.persisted?.())) await storage.persist();
  } catch { /* Optional, unavailable on some browsers and plain HTTP. */ }
}

function queuedMemosAsOptimistic(): Memo[] {
  return readSyncQueue().map((item) => ({
    id: item.localId,
    channel: item.payload.channel || 'inbox',
    created: item.payload.created || item.queuedAt,
    updated: item.queuedAt,
    date: item.queuedAt.slice(0, 10),
    pinned: !!item.payload.pinned,
    kind: item.payload.kind || 'text',
    language: item.payload.language || null,
    audio: item.payload.audio || null,
    canvasRef: item.payload.canvasRef || null,
    replyTo: item.payload.replyTo || null,
    attachments: item.payload.attachments || [],
    highlights: item.payload.highlights || [],
    tags: item.payload.tags || [],
    links: item.payload.links || [],
    tasks: [],
    urls: [],
    body: item.payload.body,
    path: '',
    offline: true,
  }));
}
