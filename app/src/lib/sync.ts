import { api, ApiError } from '../api';
import type { Memo } from '../types';

const QUEUE_KEY = 'atrium.syncQueue';

export interface QueuedMemo {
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

export function readSyncQueue(): QueuedMemo[] {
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

function writeSyncQueue(items: QueuedMemo[]): void {
  try {
    if (items.length === 0) {
      localStorage.removeItem(QUEUE_KEY);
    } else {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
    }
  } catch {
    throw new Error('Offline storage unavailable. Keep your draft and retry.');
  }
}

export function getPendingSyncCount(): number {
  try { return readSyncQueue().length; } catch { return -1; }
}

export function enqueueOfflineMemo(payload: Partial<Memo> & { body: string }): { item: QueuedMemo; optimistic: Memo } {
  const now = new Date().toISOString();
  const localId = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const item: QueuedMemo = { localId, queuedAt: now, payload };
  const q = readSyncQueue();
  q.push(item);
  writeSyncQueue(q);
  if (q.length === 1) void requestPersistence();

  const date = `${now.slice(0, 10)}`;
  const optimistic: Memo = {
    id: localId,
    channel: payload.channel || 'inbox',
    created: payload.created || now,
    updated: now,
    date,
    pinned: !!payload.pinned,
    kind: payload.kind || 'text',
    language: payload.language || null,
    audio: payload.audio || null,
    canvasRef: payload.canvasRef || null,
    replyTo: payload.replyTo || null,
    attachments: payload.attachments || [],
    highlights: payload.highlights || [],
    tags: payload.tags || [],
    links: payload.links || [],
    tasks: [],
    urls: [],
    body: payload.body,
    path: '',
    offline: true,
  };
  return { item, optimistic };
}

export function removeQueuedMemo(id: string) {
  writeSyncQueue(readSyncQueue().filter(q => q.localId !== id));
}

export function sendQueuedMemo(item: QueuedMemo) {
  return api.createMemo({ ...item.payload, id: item.localId, created: item.payload.created || item.queuedAt });
}

let pendingFlush: Promise<{ pushed: number; remaining: number; needsPair?: boolean }> | null = null;

export function flushSyncQueue() {
  if (!pendingFlush) pendingFlush = flushOnce().finally(() => { pendingFlush = null; });
  return pendingFlush;
}

async function flushOnce() {
  let pushed = 0;
  let needsPair = false;
  for (const item of readSyncQueue()) {
    try {
      // Match the recovery pack's ID, including retries after a lost response.
      await sendQueuedMemo(item);
    } catch (err) {
      needsPair = err instanceof ApiError && Boolean(err.needsPair);
      if (needsPair || isNetworkError(err)) break;
      continue;
    }
    // Preserve entries added during the request.
    removeQueuedMemo(item.localId);
    pushed++;
  }
  return { pushed, remaining: getPendingSyncCount(), needsPair };
}

export function queuedMemosAsOptimistic(): Memo[] {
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
