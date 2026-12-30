import type { ReportData } from './lib/report';
import { writeItems, type CalendarItem } from './lib/calendar';
import { waitForText } from './lib/dictation';
import type {
  Attachment,
  AuthStatus,
  BootstrapData,
  CanvasDoc,
  CanvasSummary,
  ChannelsDoc,
  DailyNote,
  Doc,
  DocsLibrary,
  GraphData,
  LinkPreview,
  Memo,
  Note,
  PhoneInfo,
  Settings,
  StatsData,
  TranscriptResponse,
  WhisperResult,
  WhisperStatus,
} from './types';

export class ApiError extends Error {
  status: number;
  needsPair?: boolean;
  data?: any;
  constructor(message: string, status: number, needsPair?: boolean, data?: any) {
    super(message);
    this.status = status;
    this.needsPair = needsPair;
    this.data = data;
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const timeoutMs =
    url === '/api/auth/status' ? 5000
    : url === '/api/auth/pair' ? 10000
    : url === '/api/bootstrap' ? 10000
    : url === '/api/memos' ? 15000
    : url === '/api/channels' || url === '/api/categories' ? 8000
    : url === '/api/upload' || url === '/api/doc-convert' || url === '/api/voice/memos' || url.endsWith('/transcribe') ? 180000
    // Without a limit, an edit sent to a PC that is off can hold up the whole sync for minutes.
    : url.startsWith('/api/memos/') ? 15000
    : undefined;
  const res = await fetch(url, {
    credentials: 'same-origin',
    signal: timeoutMs ? AbortSignal.timeout?.(timeoutMs) : undefined,
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(text || `HTTP ${res.status}`, res.status);
  }
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, !!data.needsPair, data);
  }
  return data as T;
}

export type HomeChecks = Partial<Record<'routine' | 'custom', Record<string, boolean>>>;
export interface StorageInfo {
  vaultBytes: number;
  fileCount: number;
  backupPath: string;
  backups: number;
  latest: number | null;
  error: string;
}

export interface ImportResult {
  ok: boolean;
  imported: { channels: number; memos: number; notes: number; canvases: number; dailies: number; attachments: number; skipped: number };
  channelsDoc: ChannelsDoc;
  memos: Memo[];
  notes: Note[];
  canvases: CanvasSummary[];
  stats: StatsData;
}

export interface RoomZipPreview {
  room: { name: string; exists: boolean };
  new: { memos: number; notes: number; canvases: number; files: number };
  same: number;
  different: { kind: 'memos' | 'notes' | 'canvases'; title: string }[];
  leftOut: string[];
}

export const api = {
  habits: (scopeId: string, method = 'GET', suffix = '', data: object = {}) =>
    req<{ stats: StatsData }>('/api/habits' + suffix, {
      method, signal: AbortSignal.timeout?.(10000),
      body: method === 'GET' ? undefined : JSON.stringify({ ...data, scopeId }),
    }),
  storage: (backup = false) => req<StorageInfo>('/api/storage', { method: backup ? 'POST' : 'GET' }),
  homeChecks: (day: string, patch?: { legacy?: Record<string, HomeChecks>; changes?: HomeChecks }) =>
    req<HomeChecks>('/api/home/checks?day=' + encodeURIComponent(day),
      patch ? { method: 'PATCH', body: JSON.stringify(patch) } : undefined),
  authStatus: () => req<AuthStatus>('/api/auth/status'),
  pairPin: (pin: string) =>
    req<{ ok: boolean; vaultId?: string; pairingId?: string; scopeId?: string }>('/api/auth/pair', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    }),
  phoneInfo: () => req<PhoneInfo>('/api/phone/info'),
  regeneratePin: () =>
    req<{ pin: string; pairUrl: string }>('/api/phone/regenerate-pin', {
      method: 'POST',
    }),
  bootstrap: () => req<BootstrapData>('/api/bootstrap'),
  revision: () => req<{ revision: string }>('/api/bootstrap?revision=1', { signal: AbortSignal.timeout?.(8000) }),
  saveSettings: (patch: Partial<Settings>) =>
    req<Settings>('/api/settings', { method: 'PATCH', body: JSON.stringify(patch) }),

  /** With `id` (made by a phone), sending the same room again does not create a second one. */
  createChannel: (payload: { id?: string; name: string; category: string; description?: string; color?: string; icon?: string; todo?: boolean }) =>
    req<{ channel: any; channelsDoc: ChannelsDoc }>('/api/channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  /** New order of categories and rooms (by id), and rooms moved to another category. */
  reorderRooms: (order: { categories: string[]; channels: string[] }, moves: Record<string, string> = {}) =>
    req<{ channelsDoc: ChannelsDoc }>('/api/channels', {
      method: 'POST',
      body: JSON.stringify({ order, moves }),
    }),
  createCategory: (payload: { id?: string; name: string; color?: string; icon?: string }) =>
    req<{ category: any; channelsDoc: ChannelsDoc }>('/api/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteChannel: (id: string, purge = false) =>
    req<{ channelsDoc: ChannelsDoc; deletedMemoIds: string[]; stats: StatsData }>(
      `/api/channels/${encodeURIComponent(id)}${purge ? '?purge=1' : ''}`,
      { method: 'DELETE' }
    ),
  updateChannel: (id: string, patch: any) =>
    req<{ channel: any; channelsDoc: ChannelsDoc; stats: StatsData }>(`/api/channels/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  forkChannel: (id: string, name?: string) =>
    req<{ channel: any; channelsDoc: ChannelsDoc; memos: Memo[]; stats: StatsData }>(
      `/api/channels/${encodeURIComponent(id)}/fork`,
      { method: 'POST', body: JSON.stringify({ name }) }
    ),
  clearChannel: (id: string) =>
    req<{ deletedMemoIds: string[]; stats: StatsData }>(
      `/api/channels/${encodeURIComponent(id)}/clear`,
      { method: 'POST' }
    ),
  exportChannel: (id: string) =>
    req<{ channel: any; filename: string; markdown: string }>(
      `/api/channels/${encodeURIComponent(id)}/export`
    ),
  updateCategory: (id: string, patch: { name?: string; color?: string; icon?: string; tasksHome?: boolean }) =>
    req<{ category: any; channelsDoc: ChannelsDoc }>(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteCategory: (id: string) =>
    req<{ channelsDoc: ChannelsDoc }>(`/api/categories/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createMemo: (payload: Partial<Memo> & { body: string }) =>
    req<{ memo?: Memo; deleted?: boolean; stats: StatsData }>('/api/memos', { method: 'POST', body: JSON.stringify(payload) }),
  createVoiceMemo: (formData: FormData) =>
    req<{ memo?: Memo; deleted?: boolean; duplicate?: boolean; jobQueued?: boolean; stats: StatsData }>('/api/voice/memos', {
      method: 'POST',
      body: formData,
    }),
  transcribeMemo: (id: string, opts?: { language?: string; model?: string; mixed?: boolean }) =>
    req<{ memo: Memo; stats: StatsData; jobQueued?: boolean; error?: string }>(
      `/api/memos/${encodeURIComponent(id)}/transcribe`,
      { method: 'POST', body: JSON.stringify(opts || {}) }
    ),
  updateMemo: (id: string, patch: Partial<Memo> & { expectedUpdated?: string }) =>
    req<{ memo: Memo; stats: StatsData }>(`/api/memos/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteMemo: (id: string) =>
    req<{ ok: boolean; stats: StatsData }>(`/api/memos/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listNotes: () => req<{ notes: Note[] }>('/api/notes'),
  /** With expectedUpdated, rejects with ApiError status 409 (data.current) when the note changed elsewhere. */
  saveNote: (id: string | null, payload: { title: string; body: string; channel?: string; kind?: string; expectedUpdated?: string }) =>
    id
      ? req<{ note: Note; stats: StatsData }>(`/api/notes/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
      : req<{ note: Note; stats: StatsData }>('/api/notes', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
  deleteNote: (id: string) =>
    req<{ ok: boolean; stats: StatsData }>(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listDocs: () => req<DocsLibrary>('/api/docs'),
  getDoc: (id: string) => req<{ doc: Doc }>(`/api/docs/${encodeURIComponent(id)}`),
  createDoc: (payload: { title?: string; folder?: string; body?: string }) =>
    req<{ doc: Doc } & DocsLibrary>('/api/docs', { method: 'POST', body: JSON.stringify(payload) }),
  /** Rejects with ApiError status 409 (data.doc = current version) when the doc changed elsewhere. */
  saveDoc: (id: string, patch: { title?: string; noTitle?: boolean; body?: string; folder?: string; expectedUpdated?: string }) =>
    req<{ doc: Doc }>(`/api/docs/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  trashDoc: (id: string) => req<{ ok: boolean } & DocsLibrary>(`/api/docs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  restoreDoc: (id: string) =>
    req<{ doc: Doc } & DocsLibrary>(`/api/docs/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  purgeDoc: (id: string) => req<{ ok: boolean } & DocsLibrary>(`/api/doc-trash/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  emptyDocTrash: () => req<{ ok: boolean; deleted: number } & DocsLibrary>('/api/doc-trash', { method: 'DELETE' }),
  /** Turns a Word (.docx) file into a doc title and Markdown body; pictures become attachments. */
  convertDocx: (file: File) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return req<{ title: string; body: string }>('/api/doc-convert', { method: 'POST', body: fd });
  },
  exportDocx: async (id: string, options: Record<string, string> = {}): Promise<Blob> => {
    const res = await fetch(`/api/docs/${encodeURIComponent(id)}/export?${new URLSearchParams({ format: 'docx', ...options })}`, { credentials: 'same-origin' });
    if (!res.ok) {
      let message = `Request failed (${res.status})`;
      try { message = (await res.json()).error || message; } catch { /* not JSON */ }
      throw new ApiError(message, res.status);
    }
    return res.blob();
  },
  createDocFolder: (path: string) =>
    req<{ folder: string } & DocsLibrary>('/api/doc-folders', { method: 'POST', body: JSON.stringify({ path }) }),
  renameDocFolder: (path: string, name: string) =>
    req<{ folder: string } & DocsLibrary>('/api/doc-folders', { method: 'PATCH', body: JSON.stringify({ path, name }) }),
  deleteDocFolder: (path: string) =>
    req<{ folder: string } & DocsLibrary>('/api/doc-folders?path=' + encodeURIComponent(path), { method: 'DELETE' }),

  getDaily: (day: string) => req<DailyNote>(`/api/daily/${encodeURIComponent(day)}`),
  saveDaily: (day: string, payload: { focus: string; mood: string; body: string }) =>
    req<DailyNote & { stats?: StatsData }>(`/api/daily/${encodeURIComponent(day)}`, { method: 'PUT', body: JSON.stringify(payload) }),

  getCanvas: (id: string) => req<{ canvas: CanvasDoc }>(`/api/canvases/${encodeURIComponent(id)}`),
  /** With expectedUpdated, rejects with ApiError status 409 (data.current) when the canvas changed elsewhere. */
  saveCanvas: (id: string | null, payload: Partial<CanvasDoc> & { expectedUpdated?: string }) =>
    id
      ? req<{ canvas: CanvasDoc; list: CanvasSummary[]; stats: StatsData }>(
          `/api/canvases/${encodeURIComponent(id)}`,
          { method: 'PUT', body: JSON.stringify(payload) }
        )
      : req<{ canvas: CanvasDoc; list: CanvasSummary[]; stats: StatsData }>('/api/canvases', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
  deleteCanvas: (id: string) =>
    req<{ ok: boolean; list: CanvasSummary[]; stats: StatsData }>(`/api/canvases/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getGraph: () => req<GraphData>('/api/graph'),
  search: (q: string) =>
    req<{ channels: any[]; memos: Memo[]; notes: Note[]; canvases: CanvasSummary[] }>(
      `/api/search?q=${encodeURIComponent(q)}`
    ),

  uploadFile: async (file: File | Blob, filename?: string): Promise<Attachment> => {
    const fd = new FormData();
    fd.append('file', file, filename || (file instanceof File ? file.name : 'capture.png'));
    return req<Attachment>('/api/upload', { method: 'POST', body: fd });
  },

  whisperStatus: () => req<WhisperStatus>('/api/whisper/status'),
  voiceInstall: () => req<any>('/api/voice/install', { method: 'POST' }),
  whisperWarm: (model?: string) =>
    req<{ ok: boolean; status: WhisperStatus }>('/api/whisper/warm', {
      method: 'POST',
      body: JSON.stringify({ model }),
    }),
  /** Speech to text for a writing field. The same `job` again continues the earlier try instead of starting over. */
  whisperDictate: (blob: Blob, opts: { job: string; language: string; model?: string; mixed?: boolean; filename: string }) =>
    waitForText<WhisperResult>(
      () => {
        const fd = new FormData();
        fd.append('file', blob, opts.filename);
        fd.append('language', opts.language);
        if (opts.model) fd.append('model', opts.model);
        fd.append('mixed', opts.mixed === false ? '0' : '1');
        fd.append('job', opts.job);
        return req<WhisperResult>('/api/whisper/transcribe', { method: 'POST', body: fd });
      },
      () => req<WhisperResult>(`/api/whisper/jobs/${encodeURIComponent(opts.job)}`, { signal: AbortSignal.timeout?.(10000) }),
    ),
  /** Text for speech that still goes on: `pcm` is the sound that is not final text yet. */
  whisperLive: (pcm: Int16Array, opts: { language: string; model?: string; mixed?: boolean; before: string; last: boolean }) =>
    req<{ text: string; partial: string; used: number; language: string; busy?: boolean }>('/api/whisper/live?' + new URLSearchParams({
      language: opts.language, model: opts.model || '', mixed: opts.mixed === false ? '0' : '1', before: opts.before, last: opts.last ? '1' : '0',
    }), {
      method: 'POST', body: pcm as BodyInit, headers: { 'Content-Type': 'application/octet-stream' },
      signal: AbortSignal.timeout?.(opts.last ? 90000 : 30000),
    }),
  cloudSaveConfig: (payload: { provider: string; apiKey?: string; model?: string }) =>
    req<any>('/api/whisper/cloud', { method: 'PUT', body: JSON.stringify(payload) }),
  cloudClearConfig: () => req<any>('/api/whisper/cloud', { method: 'DELETE' }),
  cloudTranscribe: async (
    blob: Blob,
    opts: { language: string; save?: boolean; filename?: string }
  ): Promise<WhisperResult> => {
    const fd = new FormData();
    fd.append('file', blob, opts.filename || 'recording.webm');
    fd.append('language', opts.language);
    fd.append('save', opts.save === false ? '0' : '1');
    return req<WhisperResult>('/api/whisper/cloud/transcribe', { method: 'POST', body: fd });
  },

  llmBundle: (q: { sections: string[]; docs: boolean; calendar: boolean; days: number }) =>
    req<{ vaultPath: string; markdown: string; words: number; entries: number; totalEntries: number }>('/api/llm-bundle?' + new URLSearchParams({
      sections: q.sections.join(','), docs: q.docs ? '1' : '0', calendar: q.calendar ? '1' : '0', days: q.days ? String(q.days) : '',
    })),
  getAboutMe: () => req<{ text: string }>('/api/about-me'),
  saveAboutMe: (text: string) => req<{ text: string }>('/api/about-me', { method: 'PUT', body: JSON.stringify({ text }) }),
  shareExport: (payload: {
    title?: string;
    all?: boolean;
    channels?: string[];
    memos?: string[];
    notes?: string[];
    canvases?: string[];
    dailies?: string[];
    dailyWithMemos?: string[];
    includeAttachments?: boolean;
  }) => req<{ filename: string; pack: any; omitted: number }>('/api/share/export', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  shareImport: (pack: any) =>
    req<ImportResult>('/api/share/import', { method: 'POST', body: JSON.stringify({ pack }) }),
  /** What a room's "Original files" ZIP would add. Changes nothing. */
  roomZipPreview: (file: File) =>
    req<RoomZipPreview>('/api/share/room/preview', { method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' } }),
  roomZipImport: (file: File, copies: boolean) =>
    req<ImportResult>('/api/share/room' + (copies ? '?copies=1' : ''), { method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' } }),
  linkPreview: (url: string) =>
    req<LinkPreview>(`/api/link-preview?url=${encodeURIComponent(url)}`),
  youtubeTranscript: (url: string, lang = 'auto') =>
    req<TranscriptResponse>(`/api/youtube/transcript?url=${encodeURIComponent(url)}&lang=${encodeURIComponent(lang)}`),
  saveYoutubeTranscript: (payload: { url: string; lines: { start: number; timestamp: string; text: string }[]; language?: string }) =>
    req<TranscriptResponse>('/api/youtube/transcript', { method: 'POST', body: JSON.stringify(payload) }),
  getScreenPenInk: () => req<{ permanent: boolean; strokes: any[] }>('/api/screenpen/ink'),
  saveScreenPenInk: (payload: { permanent: boolean; strokes: any[] }) =>
    req<{ ok: boolean; permanent: boolean; count: number }>('/api/screenpen/ink', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  launchScreenPen: () => req<{ ok: boolean; path: string }>('/api/screenpen/launch', { method: 'POST' }),
  report: () => req<ReportData>('/api/report'),
  latestVersion: () => req<{ latest: string }>('/api/updates', { method: 'POST' }),
  openVault: (channel?: string) =>
    req<{ ok: boolean; path: string }>('/api/vault/open', {
      method: 'POST',
      body: JSON.stringify(channel ? { channel } : {}),
    }),
  importObsidian: (payload: { path: string; channel: string; limit?: number }) =>
    req<{ imported: number; titles: string[]; stats: StatsData }>('/api/vault/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

// Both Calendar and Home write a whole daily file. Reject a stale snapshot.
export async function saveCalendarItems(day: DailyNote, items: CalendarItem[]) {
  const current = await api.getDaily(day.date);
  if (current.body !== day.body || current.focus !== day.focus || current.mood !== day.mood) return null;
  return api.saveDaily(day.date, { ...writeItems(items), mood: day.mood });
}
