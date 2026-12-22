// Saving a note without replacing an edit made on another device meanwhile.
import type { Note } from '../types';

export interface NoteDraft { title: string; body: string; channel: string }

/** The version an edit started from. Starter guides are shown translated, so the stored text is kept beside it. */
export interface NoteBase extends NoteDraft {
  id: string;
  updated: string;
  shownTitle: string;
  shownBody: string;
  /** Sent, but without an answer. The PC may have saved any of these. */
  unconfirmed: NoteDraft[];
}

type Save = (id: string | null, payload: NoteDraft & { expectedUpdated?: string }) => Promise<{ note: Note }>;

export function noteBase(stored: Note, shown: { title: string; body: string } = stored): NoteBase {
  return {
    id: stored.id, title: stored.title, body: stored.body, channel: stored.channel, updated: stored.updated,
    shownTitle: shown.title, shownBody: shown.body, unconfirmed: [],
  };
}

const plain = (text: string) => text.replace(/\r\n/g, '\n').trim();
const same = (a: NoteDraft, b: NoteDraft) =>
  plain(a.title) === plain(b.title) && plain(a.body) === plain(b.body) && a.channel === b.channel;

/** Resolves with the saved note, or with the other device's version when the user has to choose. */
export async function saveNoteEdit(base: NoteBase | null, draft: NoteDraft, save: Save): Promise<{ note: Note } | { conflict: Note }> {
  const payload = {
    title: base && draft.title === base.shownTitle ? base.title : draft.title,
    body: base && draft.body === base.shownBody ? base.body : draft.body,
    channel: draft.channel,
  };
  if (!base) return { note: (await save(null, payload)).note };
  for (;;) {
    try {
      const { note } = await save(base.id, { ...payload, expectedUpdated: base.updated });
      base.unconfirmed = [];
      return { note };
    } catch (err: any) {
      const current: Note | undefined = err?.status === 409 ? err.data?.current : undefined;
      if (!current) {
        base.unconfirmed.push(payload);
        throw err;
      }
      if (!base.unconfirmed.some((sent) => same(sent, current))) return { conflict: current };
      // Our own earlier save, whose answer got lost.
      base.unconfirmed = [];
      base.updated = current.updated;
    }
  }
}
