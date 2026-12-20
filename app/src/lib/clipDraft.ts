// Files can exceed localStorage quota. Keep recoverable originals of the composer's
// unsent recordings until they have been saved as a memo or discarded.
// Reading returns every staged clip in order; drafts saved by older versions held one File.
// Writing an empty list or null removes the draft.
export async function clipDraft(key: string, value?: File[] | null): Promise<File[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('verriera-voice-drafts', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('clips');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  const remove = value === null || (Array.isArray(value) && value.length === 0);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('clips', value === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('clips');
      const request = value === undefined ? store.get(key) :
        remove ? store.delete(key) : store.put(value, key);
      tx.oncomplete = () => {
        if (value !== undefined) return resolve(remove ? [] : value as File[]);
        const stored = request.result;
        resolve(Array.isArray(stored) ? stored.filter((f): f is File => f instanceof Blob) :
          stored instanceof Blob ? [stored as File] : []);
      };
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
