// Coordinates durable offline queue flushing, bounded backoff, multi-tab locking,
// conflict preservation, and tombstone merging on top of offlineStore.ts.
import { api, ApiError } from '../api';
import type { Memo } from '../types';
import {
  MAX_AUDIO_BYTES,
  commitStreamDeletes,
  getOfflineAudioBlob,
  listOfflineEntries,
  listPendingEdits,
  listPendingRooms,
  memoKeyLocal,
  offlineEntryToMemo,
  setMeta,
  settleOfflineEntry,
  settlePendingEdit,
  updateOfflineEntry,
  type OfflineEntry,
  type PendingEdit,
  type ScopeIdentity,
} from './offlineStore';
import { isNetworkError } from './sync';

export const RETRY_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];

export function nextBackoffMs(retryCount: number): number {
  const idx = Math.min(Math.max(0, retryCount - 1), RETRY_BACKOFF_MS.length - 1);
  return RETRY_BACKOFF_MS[idx];
}

export function isScopeTrusted(
  item: { vaultId: string; pairingId: string },
  activeScope: ScopeIdentity
): boolean {
  return item.vaultId === activeScope.vaultId && item.pairingId === activeScope.pairingId;
}

const syncChannel =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('verriera-sync') : null;

export function notifySyncTabs(type: 'QUEUE_CHANGED' | 'SYNC_DONE' | 'SNAPSHOT_UPDATED'): void {
  try {
    syncChannel?.postMessage({ type, at: Date.now() });
  } catch { /* ignore */ }
}

export function subscribeSyncTabs(handler: (type: string) => void): () => void {
  if (!syncChannel) return () => {};
  const listener = (ev: MessageEvent) => {
    if (ev.data?.type) handler(ev.data.type);
  };
  syncChannel.addEventListener('message', listener);
  return () => syncChannel.removeEventListener('message', listener);
}

export function closeSyncTabChannel(): void {
  try {
    syncChannel?.close();
  } catch { /* ignore */ }
}

let inFlightFlush: Promise<FlushResult> | null = null;
let nextFlush: Promise<FlushResult> | null = null;
let nextFlushForced = false;

// The phone may build an edit on the version it had just before its previous edit was accepted.
// Follow our own saves to the current version, so they are not reported as someone else's change.
const ownSaves = new Map<string, string>();

function currentBase(memoId: string, base: string | null | undefined): string | undefined {
  let version = base || undefined;
  for (let i = 0; version && i < 100; i++) {
    const next = ownSaves.get(`${memoId}|${version}`);
    if (!next || next === version) break;
    version = next;
  }
  return version;
}

export interface FlushResult {
  pushed: number;
  remaining: number;
  quarantined: number;
  conflicts: number;
  needsPair: boolean;
  lockedByOtherTab?: boolean;
  syncedMemos: Memo[];
  latestStats?: any;
}

async function runWithTabLock<T>(fn: () => Promise<T>): Promise<{ ran: boolean; value?: T }> {
  const locks = (globalThis.navigator as any)?.locks;
  if (locks?.request) {
    return locks.request('verriera-sync-lock', { ifAvailable: true }, async (lock: any) => {
      if (!lock) return { ran: false };
      return { ran: true, value: await fn() };
    });
  }
  return { ran: true, value: await fn() };
}

export async function queueStreamDeletes(scope: ScopeIdentity, ids: string[]) {
  // Serialize against any in-flight upload, including uploads in another tab.
  const commit = () => commitStreamDeletes(scope, ids);
  if (navigator.locks?.request) return navigator.locks.request('verriera-sync-lock', commit);
  await inFlightFlush?.catch(() => {});
  return commit();
}

export function flushOfflineQueue(opts: {
  scope: ScopeIdentity;
  force?: boolean;
  onEntryChange?: () => void;
}): Promise<FlushResult> {
  if (inFlightFlush) {
    // The running pass has already read the queue. Run once more for what was added since.
    nextFlushForced ||= Boolean(opts.force);
    nextFlush ??= inFlightFlush.catch(() => {}).then(() => {
      const force = nextFlushForced;
      nextFlush = null;
      nextFlushForced = false;
      return flushOfflineQueue({ ...opts, force });
    });
    return nextFlush;
  }
  inFlightFlush = (async (): Promise<FlushResult> => {
    const locked = await runWithTabLock(() => flushInsideLock(opts.scope, Boolean(opts.force), opts.onEntryChange));
    if (!locked.ran || !locked.value) {
      const entries = await listOfflineEntries();
      const edits = await listPendingEdits();
      return {
        pushed: 0,
        remaining: await unsentRooms(opts.scope.scopeId) + entries.filter((e) => e.scopeId === opts.scope.scopeId).length + edits.filter((e) => e.scopeId === opts.scope.scopeId).length,
        quarantined: entries.filter((e) => !isScopeTrusted(e, opts.scope)).length,
        conflicts: edits.filter((e) => e.conflict).length,
        needsPair: false,
        lockedByOtherTab: true,
        syncedMemos: [],
      };
    }
    notifySyncTabs('SYNC_DONE');
    return locked.value;
  })().finally(() => {
    inFlightFlush = null;
  });
  return inFlightFlush;
}

async function pushSingleEntry(entry: OfflineEntry): Promise<{
  status: 'synced' | 'deleted' | 'auth' | 'network' | 'conflict' | 'failed';
  memo?: Memo;
  stats?: any;
  error?: string;
}> {
  if (entry.hasAudio && !entry.audioUploaded) {
    const blob = await getOfflineAudioBlob(entry.localId);
    if (!blob) {
      return { status: 'failed', error: 'Local audio blob is missing on this device.' };
    }
    if (blob.size > MAX_AUDIO_BYTES) {
      return { status: 'failed', error: 'Audio exceeds 25 MB limit. Saved locally — export to keep.' };
    }
    const fd = new FormData();
    fd.append('file', blob, entry.audioFilename || `voice_${entry.localId}.webm`);
    fd.append('id', entry.localId);
    fd.append('channel', entry.channel || 'inbox');
    fd.append('body', entry.body || '');
    fd.append('created', entry.created);
    if (entry.timezone) fd.append('timezone', entry.timezone);
    fd.append('language', entry.whisperLanguage || 'auto');
    if (entry.whisperModel) fd.append('model', entry.whisperModel);
    fd.append('mixed', entry.whisperMixed ? '1' : '0');
    fd.append('pinned', entry.pinned ? '1' : '0');
    if (entry.replyTo) fd.append('replyTo', entry.replyTo);
    if (entry.canvasRef) fd.append('canvasRef', entry.canvasRef);
    if (entry.tags?.length) fd.append('tags', JSON.stringify(entry.tags));
    if (entry.attachments?.length) fd.append('attachments', JSON.stringify(entry.attachments));
    if (entry.highlights?.length) fd.append('highlights', JSON.stringify(entry.highlights));
    try {
      const res = await api.createVoiceMemo(fd);
      if (res.deleted) return { status: 'deleted', stats: res.stats };
      return { status: 'synced', memo: res.memo, stats: res.stats };
    } catch (err: any) {
      if (err instanceof ApiError) {
        if (err.needsPair || err.status === 401) return { status: 'auth', error: err.message };
        if (err.status === 409) return { status: 'conflict', error: err.message };
        if (err.status >= 500) return { status: 'network', error: err.message };
        return { status: 'failed', error: err.message };
      }
      if (isNetworkError(err)) return { status: 'network', error: 'PC unreachable' };
      return { status: 'failed', error: err?.message || 'Upload failed' };
    }
  }

  try {
    const res = await api.createMemo({
      id: entry.localId,
      channel: entry.channel || 'inbox',
      body: entry.body || '',
      created: entry.created,
      timezone: entry.timezone || undefined,
      pinned: entry.pinned,
      kind: entry.kind,
      language: entry.language,
      audio: entry.audioUrl,
      canvasRef: entry.canvasRef,
      replyTo: entry.replyTo,
      attachments: entry.attachments || [],
      highlights: entry.highlights || [],
      tags: entry.tags || [],
    });
    if (res.deleted) return { status: 'deleted', stats: res.stats };
    return { status: 'synced', memo: res.memo, stats: res.stats };
  } catch (err: any) {
    if (err instanceof ApiError) {
      if (err.needsPair || err.status === 401) return { status: 'auth', error: err.message };
      if (err.status === 409) return { status: 'conflict', error: err.message };
      if (err.status >= 500) return { status: 'network', error: err.message };
      return { status: 'failed', error: err.message };
    }
    if (isNetworkError(err)) return { status: 'network', error: 'PC unreachable' };
    return { status: 'failed', error: err?.message || 'Send failed' };
  }
}

/** Sends the rooms made on this device. They go first, because waiting entries may be in them. */
async function flushRooms(scope: ScopeIdentity): Promise<{ pushed: number; stop?: 'auth' | 'network' }> {
  let pushed = 0;
  const waiting = new Set<string>();
  for (const room of await listPendingRooms(scope.scopeId)) {
    if (room.sentAt || !isScopeTrusted(room, scope)) continue;
    // Without its category, the PC would put the room in the first one for good.
    if (room.kind === 'room' && waiting.has(room.payload.category || '')) continue;
    try {
      const { category = '', ...rest } = room.payload;
      if (room.kind === 'category') await api.createCategory({ ...rest, id: room.id });
      else await api.createChannel({ ...rest, category, id: room.id });
      // It may have been renamed or deleted here while it was on its way.
      const latest = async () => (await listPendingRooms(scope.scopeId)).find((r) => r.key === room.key);
      let now = await latest();
      for (let sent = room.payload; now && JSON.stringify(now.payload) !== JSON.stringify(sent); now = await latest()) {
        sent = now.payload;
        if (room.kind === 'category') await api.updateCategory(room.id, sent);
        else await api.updateChannel(room.id, sent);
      }
      if (now) await setMeta(room.key, { ...now, sentAt: Date.now() });
      pushed++;
    } catch (err) {
      if (err instanceof ApiError && (err.needsPair || err.status === 401)) return { pushed, stop: 'auth' };
      if (unreachable(err)) return { pushed, stop: 'network' };
      // The PC refused it. It keeps waiting, but does not hold up the entries.
      waiting.add(room.id);
    }
  }
  return { pushed };
}

/** The PC is off, or the secure tunnel in front of it answers in its place. An `error` or a plain 500 is from the PC itself. */
export function unreachable(err: unknown): boolean {
  return isNetworkError(err) || (err instanceof ApiError && err.status > 500 && !err.data?.error);
}

const unsentRooms = async (scopeId: string) => (await listPendingRooms(scopeId)).filter((room) => !room.sentAt).length;

async function flushInsideLock(
  scope: ScopeIdentity,
  force: boolean,
  onEntryChange?: () => void
): Promise<FlushResult> {
  const now = Date.now();
  let pushed = 0;
  let needsPair = false;
  let latestStats: any;
  const syncedMemos: Memo[] = [];

  const rooms = await flushRooms(scope);
  pushed += rooms.pushed;
  if (rooms.pushed) onEntryChange?.();
  needsPair = rooms.stop === 'auth';

  const allEntries = rooms.stop ? [] : await listOfflineEntries();
  for (const entry of allEntries) {
    if (!isScopeTrusted(entry, scope)) continue;
    if (entry.syncState === 'conflict' || entry.syncState === 'quarantined') continue;
    if (!force && entry.nextRetryAt > now) continue;

    if (!await updateOfflineEntry(entry.localId, { syncState: 'syncing' })) continue;
    onEntryChange?.();

    const outcome = await pushSingleEntry(entry);
    if (outcome.status === 'synced' || outcome.status === 'deleted') {
      await settleOfflineEntry(entry, outcome.memo || null);
      if (outcome.memo) syncedMemos.push(outcome.memo);
      if (outcome.stats) latestStats = outcome.stats;
      pushed++;
      onEntryChange?.();
    } else if (outcome.status === 'auth') {
      await updateOfflineEntry(entry.localId, { syncState: 'waiting', lastError: 'Pairing required' });
      needsPair = true;
      break;
    } else if (outcome.status === 'network') {
      const retryCount = entry.retryCount + 1;
      await updateOfflineEntry(entry.localId, {
        syncState: 'waiting',
        retryCount,
        nextRetryAt: Date.now() + nextBackoffMs(retryCount),
        lastError: outcome.error || 'Waiting for PC',
      });
      // Stop pushing more entries while PC is unreachable.
      break;
    } else if (outcome.status === 'conflict') {
      await updateOfflineEntry(entry.localId, {
        syncState: 'conflict',
        lastError: outcome.error || 'Entry differs from PC copy',
      });
    } else {
      const retryCount = entry.retryCount + 1;
      await updateOfflineEntry(entry.localId, {
        syncState: 'retry',
        retryCount,
        nextRetryAt: Date.now() + nextBackoffMs(retryCount),
        lastError: outcome.error || 'Upload failed — tap Retry',
      });
    }
  }

  if (!rooms.stop && !needsPair) {
    const allEdits = await listPendingEdits();
    for (const edit of allEdits) {
      if (!isScopeTrusted(edit, scope)) continue;
      if (edit.conflict) continue;
      if (!force && edit.nextRetryAt > Date.now()) continue;

      try {
        if (edit.op === 'delete') {
          const res = await api.deleteMemo(edit.memoId);
          latestStats = res.stats;
          await settlePendingEdit(edit, { savedVersion: null });
          pushed++;
        } else if (edit.patch) {
          const base = currentBase(edit.memoId, edit.baseUpdated);
          const res = await api.updateMemo(edit.memoId, { ...edit.patch, expectedUpdated: base });
          const saved = res.memo.contentUpdated || res.memo.updated || null;
          if (base && saved) ownSaves.set(`${edit.memoId}|${base}`, saved);
          latestStats = res.stats;
          syncedMemos.push(res.memo);
          await settlePendingEdit(edit, { savedVersion: saved });
          pushed++;
        }
        onEntryChange?.();
      } catch (err: any) {
        if (err instanceof ApiError) {
          if (err.needsPair || err.status === 401) {
            needsPair = true;
            break;
          }
          if (edit.op === 'delete' && err.status === 404) {
            // Already deleted on server — tombstone goal achieved.
            await settlePendingEdit(edit, { savedVersion: null });
            continue;
          }
          if (err.status === 404 && edit.op === 'patch') {
            await settlePendingEdit(edit, { failed: {
              conflict: true,
              conflictKind: 'deleted',
              serverMemo: null,
              lastError: 'This entry was deleted on the PC.',
            } });
            continue;
          }
          if (err.status === 409) {
            await settlePendingEdit(edit, { failed: {
              conflict: true,
              conflictKind: 'edit',
              serverMemo: err.data?.current || null,
              lastError: err.message || 'Changed on another device.',
            } });
            continue;
          }
          if (err.status < 500) {
            const retryCount = edit.retryCount + 1;
            await settlePendingEdit(edit, { failed: {
              retryCount,
              nextRetryAt: Date.now() + nextBackoffMs(retryCount),
              lastError: err.message,
            } });
            continue;
          }
        }
        const retryCount = edit.retryCount + 1;
        await settlePendingEdit(edit, { failed: {
          retryCount,
          nextRetryAt: Date.now() + nextBackoffMs(retryCount),
          lastError: isNetworkError(err) ? 'Waiting for PC' : err?.message || 'Sync failed',
        } });
        break;
      }
    }
  }

  const remainingEntries = await listOfflineEntries();
  const remainingEdits = await listPendingEdits();
  return {
    pushed,
    remaining:
      await unsentRooms(scope.scopeId) +
      remainingEntries.filter((e) => e.scopeId === scope.scopeId).length +
      remainingEdits.filter((e) => e.scopeId === scope.scopeId).length,
    quarantined:
      remainingEntries.filter((e) => !isScopeTrusted(e, scope)).length +
      remainingEdits.filter((e) => !isScopeTrusted(e, scope)).length,
    conflicts:
      remainingEntries.filter((e) => e.scopeId === scope.scopeId && e.syncState === 'conflict').length +
      remainingEdits.filter((e) => e.scopeId === scope.scopeId && e.conflict).length,
    needsPair,
    syncedMemos,
    latestStats,
  };
}

export function mergeServerAndLocalMemos(
  serverMemos: Memo[],
  localEntries: OfflineEntry[],
  pendingEdits: PendingEdit[],
  activeScopeId: string | null,
  audioUrls: Map<string, string>
): Memo[] {
  const editByMemo = new Map<string, PendingEdit>();
  const deletedIds = new Set<string>();
  for (const edit of pendingEdits) {
    if (activeScopeId && edit.scopeId !== activeScopeId) continue;
    if (edit.op === 'delete') deletedIds.add(edit.memoId);
    else editByMemo.set(edit.memoId, edit);
  }

  const serverIds = new Set<string>();
  const merged: Memo[] = [];
  for (const m of serverMemos) {
    if (deletedIds.has(m.id)) continue;
    serverIds.add(m.id);
    const pending = editByMemo.get(m.id);
    if (pending?.patch) {
      merged.push({
        ...m,
        ...pending.patch,
        offline: true,
        syncState: pending.conflict ? 'conflict' : 'waiting',
        syncError: pending.lastError || null,
        conflictServer: pending.conflict ? pending.serverMemo || null : null,
        conflictKind: pending.conflict ? pending.conflictKind || 'edit' : null,
      });
    } else {
      merged.push(m);
    }
  }

  for (const entry of localEntries) {
    if (activeScopeId && entry.scopeId !== activeScopeId) continue;
    const key = memoKeyLocal(entry.localId);
    if (serverIds.has(key) || serverIds.has(entry.localId) || deletedIds.has(key) || deletedIds.has(entry.localId)) {
      continue;
    }
    merged.push(offlineEntryToMemo(entry, audioUrls.get(entry.localId) || null));
  }

  merged.sort((a, b) => a.created.localeCompare(b.created));
  return merged;
}
