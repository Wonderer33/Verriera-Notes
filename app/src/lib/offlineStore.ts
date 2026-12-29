// Durable transactional IndexedDB storage for offline-first capture, snapshots,
// recoverable recording chunks, pending edits/tombstones, and vault/pairing isolation.
import type { Attachment, BootstrapData, Highlight, Memo, TaskItem } from '../types';
import { parseTasks } from './tasks';

export const OFFLINE_DB_NAME = 'verriera-offline-v1';
export const OFFLINE_DB_VERSION = 1;
export const MAX_AUDIO_BYTES = 25_000_000;
const LEGACY_QUEUE_KEY = 'atrium.syncQueue';

export interface ScopeIdentity {
  scopeId: string;
  vaultId: string;
  pairingId: string;
  isRemote: boolean;
  updatedAt: string;
}

export interface StoredSnapshot {
  scopeId: string;
  vaultId: string;
  pairingId: string;
  revision?: string;
  syncedAt: string;
  settings: BootstrapData['settings'];
  channelsDoc: BootstrapData['channelsDoc'];
  memos: Memo[];
  notes: BootstrapData['notes'];
  canvases: BootstrapData['canvases'];
  stats: BootstrapData['stats'];
  whisper: BootstrapData['whisper'];
  screenPenAvailable: boolean;
}

export type OfflineSyncState =
  | 'saved_local'
  | 'waiting'
  | 'syncing'
  | 'synced'
  | 'retry'
  | 'conflict'
  | 'quarantined';

export interface OfflineEntry {
  localId: string;
  scopeId: string;
  vaultId: string;
  pairingId: string;
  channel: string;
  created: string;
  timezone: string;
  body: string;
  tags: string[];
  links: string[];
  attachments: Attachment[];
  highlights: Highlight[];
  kind: 'text' | 'voice' | 'sketch' | 'task' | 'link' | string;
  language: string | null;
  canvasRef: string | null;
  replyTo: string | null;
  pinned: boolean;
  audioUrl: string | null;
  hasAudio: boolean;
  audioMime: string;
  audioFilename: string;
  audioSize: number;
  audioDurationSec: number | null;
  audioUploaded: boolean;
  whisperLanguage: string;
  whisperModel: string;
  whisperMixed: boolean;
  syncState: OfflineSyncState;
  retryCount: number;
  nextRetryAt: number;
  lastError: string | null;
  serverMemoId: string | null;
  queuedAt: string;
  updatedAt: string;
  recovered?: boolean;
}

export interface ActiveRecordingSession {
  sessionId: string;
  scopeId: string;
  vaultId: string;
  pairingId: string;
  channel: string;
  created: string;
  timezone: string;
  body: string;
  attachments: Attachment[];
  mime: string;
  filename: string;
  whisperLanguage: string;
  whisperModel: string;
  whisperMixed: boolean;
  startedAt: string;
}

export interface AudioChunkRecord {
  sessionId: string;
  seq: number;
  blob: Blob;
  size: number;
  createdAt: string;
}

export interface PendingEdit {
  editId: string; // memo:<memoId>
  scopeId: string;
  vaultId: string;
  pairingId: string;
  memoId: string;
  op: 'patch' | 'delete';
  patch?: Partial<Memo>;
  baseUpdated?: string | null;
  retryCount: number;
  nextRetryAt: number;
  lastError?: string | null;
  conflict?: boolean;
  conflictKind?: 'edit' | 'deleted' | null;
  serverMemo?: Memo | null;
  createdAt: string;
  updatedAt: string;
}

export class OfflineStorageError extends Error {
  code: 'quota' | 'unavailable' | 'corrupt';
  constructor(code: 'quota' | 'unavailable' | 'corrupt', message: string) {
    super(message);
    this.name = 'OfflineStorageError';
    this.code = code;
  }
}

export function classifyStorageError(err: unknown): OfflineStorageError {
  if (err instanceof OfflineStorageError) return err;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/QuotaExceeded/i.test(name) || /quota|full|space/i.test(msg)) {
    return new OfflineStorageError('quota', 'Device storage is full. Keep your draft and export unsynced entries.');
  }
  return new OfflineStorageError('unavailable', msg || 'Browser offline storage is unavailable.');
}

export function localIsoNow(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const tzOffsetMin = -date.getTimezoneOffset();
  const sign = tzOffsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(tzOffsetMin);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

export function newLocalId(prefix = 'offline'): string {
  let rand = '';
  try {
    const bytes = new Uint8Array(4);
    globalThis.crypto.getRandomValues(bytes);
    rand = Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 8);
  } catch {
    rand = Math.random().toString(36).slice(2, 10);
  }
  return `${prefix}-${Date.now()}-${rand.replace(/[^a-z0-9]/gi, '').toLowerCase() || '0'}`;
}

export function memoKeyLocal(id: string): string {
  return id.trim().toLowerCase().replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replaceAll('-', '_');
}

export function extractTagsLocal(text: string): string[] {
  const cleaned = (text || '').replace(/```[\s\S]*?```/g, '').replace(/https?:\/\/\S+/g, '');
  const re = /(?<![\w&/])#([\p{L}\p{N}_][\p{L}\p{N}_/\-]*)/gu;
  const seen = new Set<string>();
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const norm = m[1].toLowerCase();
    if (/^\d+$/.test(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push(m[1]);
  }
  return out;
}

export function extractWikilinksLocal(text: string): string[] {
  // One pass without a pattern, as in helpers.py: text made of "[[[[" would keep a pattern busy for very long.
  const src = text || '';
  const seen = new Set<string>();
  const out: string[] = [];
  let start = src.indexOf('[[');
  let end = -1;
  while (start >= 0) {
    if (end < start + 2) end = src.indexOf(']', start + 2);
    if (end < 0) break;
    let after = start + 1;
    if (src[end + 1] !== ']') after = end + 1;
    else if (end > start + 2 && !'|#'.includes(src[start + 2])) {
      const clean = src.slice(start + 2, end).split(/[|#]/, 1)[0].trim();
      const low = clean.toLowerCase();
      if (clean && !seen.has(low)) {
        seen.add(low);
        out.push(clean);
      }
      after = end + 2;
    }
    start = src.indexOf('[[', after);
  }
  return out;
}

export function extractTasksLocal(text: string): TaskItem[] {
  return parseTasks((text || '').replace(/\r\n/g, '\n')).map(({ line, done, text: task }) => ({ line, done, text: task }));
}

export function extractUrlsLocal(text: string): string[] {
  const matches = (text || '').match(/https?:\/\/[^\s<>()"']+/g) || [];
  return Array.from(new Set(matches));
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new OfflineStorageError('unavailable', 'IndexedDB is unavailable in this browser.'));
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    } catch (err) {
      reject(classifyStorageError(err));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'scopeId' });
      if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'localId' });
      if (!db.objectStoreNames.contains('audioBlobs')) db.createObjectStore('audioBlobs', { keyPath: 'localId' });
      if (!db.objectStoreNames.contains('audioChunks')) db.createObjectStore('audioChunks', { keyPath: ['sessionId', 'seq'] });
      if (!db.objectStoreNames.contains('pendingEdits')) db.createObjectStore('pendingEdits', { keyPath: 'editId' });
      if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts');
    };
    req.onerror = () => reject(classifyStorageError(req.error));
    req.onsuccess = () => resolve(req.result);
    req.onblocked = () => reject(new OfflineStorageError('unavailable', 'Offline database upgrade blocked by another tab.'));
  });
}

async function withDb<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openOfflineDb();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

function waitTx<T>(tx: IDBTransaction, getter: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(getter());
    tx.onabort = () => reject(classifyStorageError(tx.error));
    tx.onerror = () => reject(classifyStorageError(tx.error));
  });
}

function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(classifyStorageError(request.error));
  });
}

export async function getMeta<T = any>(key: string): Promise<T | null> {
  return withDb(async (db) => {
    const tx = db.transaction('meta', 'readonly');
    const r = tx.objectStore('meta').get(key);
    return waitTx(tx, () => (r.result ?? null) as T | null);
  });
}

export async function setMeta(key: string, value: any): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction('meta', 'readwrite');
    if (value === undefined || value === null) tx.objectStore('meta').delete(key);
    else tx.objectStore('meta').put(value, key);
    await waitTx(tx, () => undefined);
  });
}

// Separate keys let a second tab enqueue while the first is acknowledging a check.
export interface PendingHabit {
  key: string;
  scopeId: string;
  id: string;
  date: string;
  updatedAt: string;
  value?: number;
  note?: string;
}

export async function listHabitChecks(scopeId: string): Promise<PendingHabit[]> {
  const prefix = 'habit:' + scopeId + '/';
  return withDb(async db => {
    const tx = db.transaction('meta', 'readonly');
    const req = tx.objectStore('meta').getAll(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    return waitTx(tx, () => req.result as PendingHabit[]);
  });
}

/** A room or category made on this device that the PC does not have yet. */
export interface PendingRoom {
  key: string;
  scopeId: string;
  vaultId: string;
  pairingId: string;
  /** Also its id on the PC, so entries can be written in the room straight away. */
  id: string;
  kind: 'room' | 'category';
  payload: { name: string; color?: string; icon?: string; category?: string; description?: string; todo?: boolean };
  /** When the PC accepted it. It stays until a fresh list from the PC holds it. */
  sentAt?: number;
}

export function newRoomId(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return `${slug || 'room'}-${newLocalId().split('-').pop()}`;
}

export async function putPendingRoom(scope: ScopeIdentity, room: Pick<PendingRoom, 'id' | 'kind' | 'payload'>): Promise<void> {
  // The key keeps the order they were made in, so a category goes out before its rooms.
  const key = `room:${scope.scopeId}/${new Date().toISOString()}/${room.id}`;
  await setMeta(key, { ...room, key, scopeId: scope.scopeId, vaultId: scope.vaultId, pairingId: scope.pairingId });
}

/** Without a scope: those of every vault and pairing. */
export async function listPendingRooms(scopeId?: string): Promise<PendingRoom[]> {
  const prefix = scopeId === undefined ? 'room:' : `room:${scopeId}/`;
  return withDb(async db => {
    const tx = db.transaction('meta', 'readonly');
    const req = tx.objectStore('meta').getAll(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    return waitTx(tx, () => req.result as PendingRoom[]);
  });
}

export async function getActiveScope(): Promise<ScopeIdentity | null> {
  return getMeta<ScopeIdentity>('activeScope');
}

export async function setActiveScope(scope: ScopeIdentity): Promise<void> {
  await setMeta('activeScope', scope);
  try {
    localStorage.setItem('verriera.activeScopeId', scope.scopeId);
  } catch { /* optional fast-path mirror */ }
}

export async function saveLastRoom(scopeId: string, roomId: string): Promise<void> {
  try {
    localStorage.setItem(`verriera.lastRoom.${scopeId}`, roomId);
  } catch { /* optional */ }
  await setMeta(`lastRoom:${scopeId}`, roomId).catch(() => {});
}

export async function loadLastRoom(scopeId: string): Promise<string | null> {
  const saved = await getMeta<string>(`lastRoom:${scopeId}`).catch(() => null);
  if (saved) return saved;
  try {
    return localStorage.getItem(`verriera.lastRoom.${scopeId}`);
  } catch {
    return null;
  }
}

export async function saveSnapshot(snapshot: StoredSnapshot): Promise<void> {
  // Never persist privileged host paths or credentials inside the browser snapshot.
  const clean: StoredSnapshot = {
    scopeId: snapshot.scopeId,
    vaultId: snapshot.vaultId,
    pairingId: snapshot.pairingId,
    revision: snapshot.revision,
    syncedAt: snapshot.syncedAt,
    settings: snapshot.settings,
    channelsDoc: snapshot.channelsDoc,
    memos: snapshot.memos.map((m) => ({ ...m, offline: false })),
    notes: snapshot.notes,
    canvases: snapshot.canvases,
    stats: snapshot.stats,
    whisper: snapshot.whisper,
    screenPenAvailable: snapshot.screenPenAvailable,
  };
  return withDb(async (db) => {
    const tx = db.transaction('snapshots', 'readwrite');
    tx.objectStore('snapshots').put(clean);
    await waitTx(tx, () => undefined);
  });
}

export function cacheHabitStats(scopeId: string, stats: StoredSnapshot['stats']) {
  return patchSnapshot(scopeId, { stats });
}

// A background sync may have refreshed other fields since the last render.
export async function patchSnapshot(scopeId: string, patch: Partial<Pick<StoredSnapshot, 'stats' | 'settings'>>): Promise<void> {
  return withDb(async db => {
    const tx = db.transaction('snapshots', 'readwrite');
    const store = tx.objectStore('snapshots');
    const get = store.get(scopeId);
    get.onsuccess = () => {
      if (get.result) store.put({ ...get.result, ...patch });
    };
    await waitTx(tx, () => undefined);
  });
}

export async function loadSnapshot(scopeId: string): Promise<StoredSnapshot | null> {
  return withDb(async (db) => {
    const tx = db.transaction('snapshots', 'readonly');
    const r = tx.objectStore('snapshots').get(scopeId);
    return waitTx(tx, () => (r.result ?? null) as StoredSnapshot | null);
  });
}

export async function commitOfflineEntry(
  entry: OfflineEntry,
  audioBlob?: Blob | null,
  clearSessionId?: string
): Promise<void> {
  return withDb(async (db) => {
    const stores = clearSessionId
      ? ['entries', 'audioBlobs', 'audioChunks', 'meta']
      : audioBlob
        ? ['entries', 'audioBlobs']
        : ['entries'];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore('entries').put(entry);
    if (audioBlob) {
      tx.objectStore('audioBlobs').put({ localId: entry.localId, blob: audioBlob, size: audioBlob.size, savedAt: entry.updatedAt });
    }
    if (clearSessionId) {
      tx.objectStore('meta').delete(`activeRecording:${clearSessionId}`);
      const chunkStore = tx.objectStore('audioChunks');
      const range = IDBKeyRange.bound([clearSessionId, 0], [clearSessionId, Number.MAX_SAFE_INTEGER]);
      const curReq = chunkStore.openCursor(range);
      curReq.onsuccess = () => {
        const cur = curReq.result;
        if (cur) {
          cur.delete();
          cur.continue();
        }
      };
    }
    await waitTx(tx, () => undefined);
  });
}

export async function listOfflineEntries(scopeId?: string): Promise<OfflineEntry[]> {
  return withDb(async (db) => {
    const tx = db.transaction('entries', 'readonly');
    const all = await idbReq<OfflineEntry[]>(tx.objectStore('entries').getAll());
    await waitTx(tx, () => undefined);
    const items = Array.isArray(all) ? all : [];
    const filtered = scopeId ? items.filter((e) => e.scopeId === scopeId) : items;
    return filtered.sort((a, b) => a.created.localeCompare(b.created));
  });
}

export async function updateOfflineEntry(localId: string, patch: Partial<OfflineEntry>): Promise<OfflineEntry | null> {
  return withDb(async (db) => {
    const tx = db.transaction('entries', 'readwrite');
    const store = tx.objectStore('entries');
    const existing = await idbReq<OfflineEntry | undefined>(store.get(localId));
    if (!existing) {
      await waitTx(tx, () => null);
      return null;
    }
    const next: OfflineEntry = { ...existing, ...patch, updatedAt: localIsoNow() };
    store.put(next);
    return waitTx(tx, () => next);
  });
}

// Resolve each entry at commit time. A local recording may have finished
// uploading while Undo was available. Keep the whole batch atomic.
export async function commitStreamDeletes(scope: ScopeIdentity, ids: string[]): Promise<void> {
  return withDb(async db => {
    const tx = db.transaction(['entries', 'audioBlobs', 'pendingEdits'], 'readwrite');
    const entries = tx.objectStore('entries');
    const edits = tx.objectStore('pendingEdits');
    const now = localIsoNow();
    for (const id of ids) {
      const current = entries.get(id);
      current.onsuccess = () => {
        if (current.result) {
          if (current.result.scopeId !== scope.scopeId) return tx.abort();
          entries.delete(id);
          tx.objectStore('audioBlobs').delete(id);
          // Never tried means it cannot be on the PC. After a try, or during one, the PC may have it, so delete it there too.
          if (!current.result.retryCount && current.result.syncState !== 'syncing') return;
        }
        const memoId = id.startsWith('offline-') ? memoKeyLocal(id) : id;
        const editId = 'memo:' + memoId;
        const previous = edits.get(editId);
        previous.onsuccess = () => {
          if (previous.result && previous.result.scopeId !== scope.scopeId) return tx.abort();
          edits.put({
            editId, memoId, scopeId: scope.scopeId, vaultId: scope.vaultId, pairingId: scope.pairingId,
            op: 'delete', retryCount: 0, nextRetryAt: 0, createdAt: now, updatedAt: now,
          } satisfies PendingEdit);
        };
      };
    }
    await waitTx(tx, () => undefined);
  });
}

export async function removeOfflineEntry(localId: string): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction(['entries', 'audioBlobs'], 'readwrite');
    tx.objectStore('entries').delete(localId);
    tx.objectStore('audioBlobs').delete(localId);
    await waitTx(tx, () => undefined);
  });
}

export async function getOfflineAudioBlob(localId: string): Promise<Blob | null> {
  return withDb(async (db) => {
    const tx = db.transaction('audioBlobs', 'readonly');
    const r = tx.objectStore('audioBlobs').get(localId);
    return waitTx(tx, () => (r.result?.blob ?? null) as Blob | null);
  });
}

export async function startRecordingSession(session: ActiveRecordingSession): Promise<void> {
  await setMeta(`activeRecording:${session.sessionId}`, session);
}

export async function saveRecordingChunk(sessionId: string, seq: number, blob: Blob): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction('audioChunks', 'readwrite');
    tx.objectStore('audioChunks').put({
      sessionId,
      seq,
      blob,
      size: blob.size,
      createdAt: localIsoNow(),
    } satisfies AudioChunkRecord);
    await waitTx(tx, () => undefined);
  });
}

export async function readRecordingChunks(sessionId: string): Promise<Blob[]> {
  return withDb(async (db) => {
    const tx = db.transaction('audioChunks', 'readonly');
    const range = IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);
    const rows = await idbReq<AudioChunkRecord[]>(tx.objectStore('audioChunks').getAll(range));
    await waitTx(tx, () => undefined);
    return (rows || []).sort((a, b) => a.seq - b.seq).map((r) => r.blob);
  });
}

export async function discardRecordingSession(sessionId: string): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction(['meta', 'audioChunks'], 'readwrite');
    tx.objectStore('meta').delete(`activeRecording:${sessionId}`);
    const range = IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);
    const req = tx.objectStore('audioChunks').openCursor(range);
    req.onsuccess = () => {
      const cur = req.result;
      if (cur) {
        cur.delete();
        cur.continue();
      }
    };
    await waitTx(tx, () => undefined);
  });
}

export async function recoverInterruptedRecordings(activeSessionIds: Set<string> = new Set()): Promise<OfflineEntry[]> {
  const sessions = await withDb(async (db) => {
    const tx = db.transaction('meta', 'readonly');
    const store = tx.objectStore('meta');
    const keys = await idbReq<IDBValidKey[]>(store.getAllKeys());
    const found: ActiveRecordingSession[] = [];
    for (const k of keys || []) {
      if (typeof k === 'string' && k.startsWith('activeRecording:')) {
        const s = await idbReq<ActiveRecordingSession | undefined>(store.get(k));
        if (s && !activeSessionIds.has(s.sessionId)) found.push(s);
      }
    }
    await waitTx(tx, () => undefined);
    return found;
  });

  const recovered: OfflineEntry[] = [];
  for (const s of sessions) {
    const chunks = await readRecordingChunks(s.sessionId);
    if (!chunks.length) {
      await discardRecordingSession(s.sessionId);
      continue;
    }
    const blob = new Blob(chunks, { type: s.mime || chunks[0].type || 'audio/webm' });
    const now = localIsoNow();
    const entry: OfflineEntry = {
      localId: newLocalId('offline'),
      scopeId: s.scopeId,
      vaultId: s.vaultId,
      pairingId: s.pairingId,
      channel: s.channel || 'inbox',
      created: s.created || now,
      timezone: s.timezone || localTimeZone(),
      body: (s.body || '').trim(),
      tags: extractTagsLocal(s.body || ''),
      links: extractWikilinksLocal(s.body || ''),
      attachments: s.attachments || [],
      highlights: [],
      kind: 'voice',
      language: s.whisperLanguage === 'auto' ? null : s.whisperLanguage,
      canvasRef: null,
      replyTo: null,
      pinned: false,
      audioUrl: null,
      hasAudio: true,
      audioMime: blob.type || s.mime || 'audio/webm',
      audioFilename: s.filename || `voice_recovered_${Date.now()}.webm`,
      audioSize: blob.size,
      audioDurationSec: null,
      audioUploaded: false,
      whisperLanguage: s.whisperLanguage || 'auto',
      whisperModel: s.whisperModel || '',
      whisperMixed: s.whisperMixed !== false,
      syncState: 'saved_local',
      retryCount: 0,
      nextRetryAt: 0,
      lastError: null,
      serverMemoId: null,
      queuedAt: now,
      updatedAt: now,
      recovered: true,
    };
    await commitOfflineEntry(entry, blob, s.sessionId);
    recovered.push(entry);
  }
  return recovered;
}

export async function listPendingEdits(scopeId?: string): Promise<PendingEdit[]> {
  return withDb(async (db) => {
    const tx = db.transaction('pendingEdits', 'readonly');
    const all = await idbReq<PendingEdit[]>(tx.objectStore('pendingEdits').getAll());
    await waitTx(tx, () => undefined);
    const items = Array.isArray(all) ? all : [];
    return scopeId ? items.filter((e) => e.scopeId === scopeId) : items;
  });
}

export async function putPendingEdit(edit: PendingEdit): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction('pendingEdits', 'readwrite');
    tx.objectStore('pendingEdits').put(edit);
    await waitTx(tx, () => undefined);
  });
}

// The user can edit an entry again while its previous version is being sent. These two finish a
// send without touching anything that was typed in the meantime.
const samePatch = (a: PendingEdit, b: PendingEdit) =>
  a.op === b.op && JSON.stringify(a.patch || null) === JSON.stringify(b.patch || null);

export async function settlePendingEdit(
  sent: PendingEdit,
  result: { savedVersion: string | null } | { failed: Partial<PendingEdit> }
): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction('pendingEdits', 'readwrite');
    const store = tx.objectStore('pendingEdits');
    const get = store.get(sent.editId);
    get.onsuccess = () => {
      const current = get.result as PendingEdit | undefined;
      if (!current) return;
      if ('failed' in result) {
        // A delete queued during a failed edit still has to run.
        if (current.op === sent.op) store.put({ ...current, ...result.failed, updatedAt: localIsoNow() });
      } else if (samePatch(current, sent)) {
        store.delete(sent.editId);
      } else if (current.op === 'patch') {
        store.put({ ...current, baseUpdated: result.savedVersion, nextRetryAt: 0 });
      }
    };
    await waitTx(tx, () => undefined);
  });
}

export async function settleOfflineEntry(sent: OfflineEntry, saved: Memo | null): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction(['entries', 'audioBlobs', 'pendingEdits'], 'readwrite');
    const entries = tx.objectStore('entries');
    const get = entries.get(sent.localId);
    get.onsuccess = () => {
      const current = get.result as OfflineEntry | undefined;
      if (!current) return;
      const patch: Partial<Memo> = {};
      if (current.body !== sent.body) patch.body = current.body;
      if (current.channel !== sent.channel) patch.channel = current.channel;
      if (current.pinned !== sent.pinned) patch.pinned = current.pinned;
      if (JSON.stringify(current.highlights) !== JSON.stringify(sent.highlights)) patch.highlights = current.highlights;
      entries.delete(sent.localId);
      tx.objectStore('audioBlobs').delete(sent.localId);
      if (saved && Object.keys(patch).length) {
        const now = localIsoNow();
        tx.objectStore('pendingEdits').put({
          editId: 'memo:' + saved.id, memoId: saved.id, op: 'patch', patch,
          scopeId: sent.scopeId, vaultId: sent.vaultId, pairingId: sent.pairingId,
          baseUpdated: saved.contentUpdated || saved.updated || null,
          retryCount: 0, nextRetryAt: 0, createdAt: now, updatedAt: now,
        } satisfies PendingEdit);
      }
    };
    await waitTx(tx, () => undefined);
  });
}

export async function removePendingEdit(editId: string): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction('pendingEdits', 'readwrite');
    tx.objectStore('pendingEdits').delete(editId);
    await waitTx(tx, () => undefined);
  });
}

export async function rebindScopeEntries(fromVaultId: string, toScope: ScopeIdentity): Promise<number> {
  if (fromVaultId !== toScope.vaultId) {
    throw new Error('Refusing to move unsynced entries to a different vault.');
  }
  return withDb(async (db) => {
    const tx = db.transaction(['entries', 'pendingEdits', 'meta'], 'readwrite');
    const entryStore = tx.objectStore('entries');
    const editStore = tx.objectStore('pendingEdits');
    const meta = tx.objectStore('meta');
    const rooms = await idbReq<PendingRoom[]>(meta.getAll(IDBKeyRange.bound('room:', 'room:\uffff')));
    const entries = await idbReq<OfflineEntry[]>(entryStore.getAll());
    const edits = await idbReq<PendingEdit[]>(editStore.getAll());
    let moved = 0;
    for (const room of rooms || []) {
      if (room.vaultId === fromVaultId && room.scopeId !== toScope.scopeId) {
        const key = room.key.replace(`room:${room.scopeId}/`, () => `room:${toScope.scopeId}/`);
        meta.delete(room.key);
        meta.put({ ...room, key, scopeId: toScope.scopeId, pairingId: toScope.pairingId }, key);
        moved++;
      }
    }
    for (const e of entries || []) {
      if (e.vaultId === fromVaultId && e.scopeId !== toScope.scopeId) {
        entryStore.put({
          ...e,
          scopeId: toScope.scopeId,
          pairingId: toScope.pairingId,
          syncState: e.syncState === 'quarantined' ? 'waiting' : e.syncState,
          nextRetryAt: 0,
          updatedAt: localIsoNow(),
        });
        moved++;
      }
    }
    for (const ed of edits || []) {
      if (ed.vaultId === fromVaultId && ed.scopeId !== toScope.scopeId) {
        editStore.put({
          ...ed,
          scopeId: toScope.scopeId,
          pairingId: toScope.pairingId,
          nextRetryAt: 0,
          updatedAt: localIsoNow(),
        });
        moved++;
      }
    }
    return waitTx(tx, () => moved);
  });
}

export async function saveDraftRecord(key: string, value: any): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction('drafts', 'readwrite');
    if (value == null) tx.objectStore('drafts').delete(key);
    else tx.objectStore('drafts').put(value, key);
    await waitTx(tx, () => undefined);
  });
}

export async function loadDraftRecord<T = any>(key: string): Promise<T | null> {
  return withDb(async (db) => {
    const tx = db.transaction('drafts', 'readonly');
    const r = tx.objectStore('drafts').get(key);
    return waitTx(tx, () => (r.result ?? null) as T | null);
  });
}

export async function migrateLegacySyncQueue(scope: ScopeIdentity): Promise<number> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LEGACY_QUEUE_KEY);
  } catch {
    return 0;
  }
  if (!raw) return 0;
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Keep corrupted legacy queue untouched so recovery export still preserves it.
    return 0;
  }
  if (!Array.isArray(parsed) || !parsed.length) {
    try { localStorage.removeItem(LEGACY_QUEUE_KEY); } catch {}
    return 0;
  }
  const migrated = await withDb(async (db) => {
    const tx = db.transaction('entries', 'readwrite');
    const store = tx.objectStore('entries');
    const existing = new Set((await idbReq<IDBValidKey[]>(store.getAllKeys()) || []).map(String));
    let count = 0;
    for (const q of parsed) {
      if (typeof q?.localId !== 'string' || typeof q?.payload?.body !== 'string') continue;
      if (existing.has(q.localId)) continue;
      const now = localIsoNow();
      const created = q.payload.created || q.queuedAt || now;
      const entry: OfflineEntry = {
        localId: q.localId,
        scopeId: scope.scopeId,
        vaultId: scope.vaultId,
        pairingId: scope.pairingId,
        channel: q.payload.channel || 'inbox',
        created,
        timezone: localTimeZone(),
        body: q.payload.body,
        tags: Array.isArray(q.payload.tags) ? q.payload.tags : extractTagsLocal(q.payload.body),
        links: extractWikilinksLocal(q.payload.body),
        attachments: Array.isArray(q.payload.attachments) ? q.payload.attachments : [],
        highlights: Array.isArray(q.payload.highlights) ? q.payload.highlights : [],
        kind: q.payload.kind || (q.payload.audio ? 'voice' : 'text'),
        language: q.payload.language || null,
        canvasRef: q.payload.canvasRef || null,
        replyTo: q.payload.replyTo || null,
        pinned: Boolean(q.payload.pinned),
        audioUrl: q.payload.audio || null,
        hasAudio: Boolean(q.payload.audio),
        audioMime: '',
        audioFilename: '',
        audioSize: 0,
        audioDurationSec: null,
        audioUploaded: Boolean(q.payload.audio),
        whisperLanguage: q.payload.language || 'auto',
        whisperModel: '',
        whisperMixed: true,
        syncState: 'waiting',
        retryCount: 0,
        nextRetryAt: 0,
        lastError: null,
        serverMemoId: null,
        queuedAt: q.queuedAt || now,
        updatedAt: now,
      };
      store.put(entry);
      count++;
    }
    return waitTx(tx, () => count);
  });
  // Only remove the legacy localStorage queue AFTER the IndexedDB transaction commits cleanly.
  try {
    const stillValid = parsed.every((q: any) => typeof q?.localId === 'string' && typeof q?.payload?.body === 'string');
    if (stillValid) localStorage.removeItem(LEGACY_QUEUE_KEY);
  } catch {}
  return migrated;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function exportPendingRecovery(entries?: OfflineEntry[], edits?: PendingEdit[]) {
  const allEntries = entries ?? (await listOfflineEntries());
  const allEdits = edits ?? (await listPendingEdits());
  const attachments: Record<string, { mime: string; dataB64: string }> = {};
  let totalEmbedded = 0;
  const memos = [];
  for (const e of allEntries) {
    let audioRef = e.audioUrl || null;
    if (e.hasAudio && !e.audioUploaded) {
      const blob = await getOfflineAudioBlob(e.localId).catch(() => null);
      if (blob && blob.size <= 4_000_000 && totalEmbedded + blob.size <= 14_000_000) {
        const ext = e.audioFilename.split('.').pop() || 'webm';
        const fname = `recovery_${e.localId}.${ext}`.replace(/[^a-zA-Z0-9._-]/g, '_');
        attachments[fname] = {
          mime: blob.type || e.audioMime || 'audio/webm',
          dataB64: arrayBufferToBase64(await blob.arrayBuffer()),
        };
        audioRef = `/api/attachments/${fname}`;
        totalEmbedded += blob.size;
      }
    }
    memos.push({
      id: e.localId,
      channel: e.channel,
      created: e.created,
      timezone: e.timezone,
      body: e.body,
      kind: e.kind,
      language: e.language,
      audio: audioRef,
      canvasRef: e.canvasRef,
      replyTo: e.replyTo,
      pinned: e.pinned,
      attachments: e.attachments,
      highlights: e.highlights,
      tags: e.tags,
      syncState: e.syncState,
      lastError: e.lastError,
      localOnlyAudioOmitted: e.hasAudio && !e.audioUploaded && !audioRef,
    });
  }
  return {
    filename: `unsynced-${new Date().toISOString().slice(0, 10)}.verriera-notes.json`,
    data: {
      format: 'verriera-notes-share',
      version: 1,
      title: 'Offline recovery',
      exportedAt: localIsoNow(),
      includes: { memos },
      attachments,
      pendingEdits: allEdits,
    },
  };
}

export function offlineEntryToMemo(entry: OfflineEntry, localAudioUrl?: string | null): Memo {
  return {
    id: entry.localId,
    channel: entry.channel || 'inbox',
    created: entry.created,
    updated: entry.updatedAt,
    contentUpdated: entry.updatedAt,
    timezone: entry.timezone,
    date: entry.created.slice(0, 10),
    pinned: entry.pinned,
    kind: entry.kind || (entry.hasAudio ? 'voice' : 'text'),
    language: entry.language,
    audio: entry.audioUrl || localAudioUrl || null,
    canvasRef: entry.canvasRef,
    replyTo: entry.replyTo,
    attachments: entry.attachments || [],
    highlights: entry.highlights || [],
    tags: entry.tags || extractTagsLocal(entry.body),
    links: entry.links || extractWikilinksLocal(entry.body),
    tasks: extractTasksLocal(entry.body),
    urls: extractUrlsLocal(entry.body),
    body: entry.body,
    path: '',
    offline: true,
    syncState: entry.syncState,
    syncError: entry.lastError,
    audioLocalOnly: entry.hasAudio && !entry.audioUploaded,
    recovered: entry.recovered,
  };
}
