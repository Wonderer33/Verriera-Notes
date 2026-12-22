// Autosave queue for canvases. It lives outside CanvasView, so a drawing that is still being
// saved, or is waiting for a choice between two versions, survives leaving the view.
import type { CanvasDoc, CanvasSummary } from '../types';

export interface CanvasSaveHandlers {
  onChange?: () => void;
  onSaved?: (list: CanvasSummary[]) => void;
  onError?: (doc: CanvasDoc, err: any) => void;
  /** The PC has a newer drawing and this device only moved the view. Return false to ask the user instead. */
  onNewer?: (doc: CanvasDoc) => boolean;
  onConflict?: (doc: CanvasDoc) => void;
}

interface Entry {
  draft: CanvasDoc | null;
  timer?: ReturnType<typeof setTimeout>;
  writing: Promise<void>;
  /** The drawing the PC had when this device last heard from it. */
  known: CanvasDoc | null;
  /** Version → the version our own save turned it into. A drawing keeps the version it was opened with. */
  newer: Map<string, string>;
  /** Sent, but without an answer. The PC may have saved any of these. */
  unconfirmed: CanvasDoc[];
  conflict: CanvasDoc | null;
  failed: boolean;
}

const content = (d: CanvasDoc) =>
  JSON.stringify([(d.title || 'Untitled Canvas').trim(), d.channel || 'projects', d.description || '', d.background || 'dots', d.nodes || []]);

function latest(entry: Entry, version: string | undefined) {
  while (version && entry.newer.has(version)) version = entry.newer.get(version);
  return version;
}

function follow(entry: Entry, from: string | undefined, to: string | undefined) {
  if (!from || !to || from === to) return;
  entry.newer.delete(to); // a restored backup can bring an old version back; never form a loop
  entry.newer.set(from, to);
}

export function createCanvasSaves(
  save: (id: string, doc: CanvasDoc & { expectedUpdated?: string }) => Promise<{ canvas: CanvasDoc; list: CanvasSummary[] }>,
  delay = 450,
) {
  const entries = new Map<string, Entry>();
  let handlers: CanvasSaveHandlers = {};

  const entryOf = (id: string) => {
    let entry = entries.get(id);
    if (!entry) {
      entry = { draft: null, writing: Promise.resolve(), known: null, newer: new Map(), unconfirmed: [], conflict: null, failed: false };
      entries.set(id, entry);
    }
    return entry;
  };
  const changed = () => queueMicrotask(() => handlers.onChange?.());

  const write = async (id: string, entry: Entry, doc: CanvasDoc) => {
    while (entry.draft === doc && !entry.conflict) {
      const expected = latest(entry, doc.updated);
      try {
        const res = await save(id, { ...doc, expectedUpdated: expected });
        follow(entry, expected, res.canvas.updated);
        entry.known = doc;
        entry.unconfirmed = [];
        entry.failed = false;
        if (entry.draft === doc) entry.draft = null;
        handlers.onSaved?.(res.list);
        return;
      } catch (err: any) {
        const current: CanvasDoc | undefined = err?.status === 409 ? err.data?.current : undefined;
        if (!current) {
          entry.unconfirmed.push(doc);
          entry.failed = true;
          handlers.onError?.(doc, err);
          return;
        }
        const theirs = content(current);
        if (entry.unconfirmed.some((sent) => content(sent) === theirs)) {
          // Our own earlier save, whose answer got lost.
          follow(entry, expected, current.updated);
          entry.known = current;
          entry.unconfirmed = [];
          continue;
        }
        if (entry.draft !== doc) return; // edited again meanwhile: that version is sent next
        const onlyMoved = !!entry.known && content(entry.known) === content(doc);
        if (onlyMoved && handlers.onNewer?.({ ...current, viewport: doc.viewport })) {
          entry.draft = null;
          entry.known = current;
          entry.unconfirmed = [];
          entry.failed = false;
        } else {
          entry.conflict = current;
          handlers.onConflict?.(doc);
        }
        return;
      } finally {
        changed();
      }
    }
  };

  const schedule = (doc: CanvasDoc) => {
    const entry = entryOf(doc.id);
    clearTimeout(entry.timer);
    entry.draft = doc;
    changed();
    if (entry.conflict) return; // kept here until the user chooses
    entry.timer = setTimeout(() => {
      entry.writing = entry.writing.then(() => write(doc.id, entry, doc));
    }, delay);
  };

  return {
    schedule,
    listen(next: CanvasSaveHandlers) { handlers = next; },
    /** The unsaved drawing if there is one, otherwise the PC's. */
    async open(id: string, load: (id: string) => Promise<CanvasDoc>) {
      const entry = entryOf(id);
      if (entry.draft) return entry.draft;
      const doc = await load(id);
      if (entry.draft) return entry.draft;
      entry.known = doc;
      entry.newer.clear();
      return doc;
    },
    conflict: (id: string | undefined) => (id && entries.get(id)?.conflict) || null,
    keepMine(id: string) {
      const entry = entryOf(id);
      if (!entry.conflict || !entry.draft) return;
      follow(entry, latest(entry, entry.draft.updated), entry.conflict.updated);
      entry.known = entry.conflict;
      entry.unconfirmed = [];
      entry.conflict = null;
      schedule(entry.draft);
    },
    keepOther(id: string) {
      const entry = entryOf(id);
      const other = entry.conflict;
      if (!other) return null;
      entry.draft = null;
      entry.known = other;
      entry.unconfirmed = [];
      entry.conflict = null;
      entry.failed = false;
      changed();
      return other;
    },
    /** Forget unsaved work on a canvas that is being deleted, after any save on its way has finished. */
    async discard(id: string) {
      const entry = entryOf(id);
      clearTimeout(entry.timer);
      entry.draft = null;
      entry.conflict = null;
      await entry.writing;
      entries.delete(id);
      changed();
    },
    status(): 'saved' | 'saving' | 'unsaved' {
      const waiting = [...entries.values()].filter((e) => e.draft);
      return waiting.some((e) => e.failed || e.conflict) ? 'unsaved' : waiting.length ? 'saving' : 'saved';
    },
  };
}
