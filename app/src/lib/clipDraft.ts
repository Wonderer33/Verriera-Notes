// Files can exceed localStorage quota. Keep a recoverable original until
// the upload or transcript has reached the composer.
export async function clipDraft(key: string, value?: File | null): Promise<File | null> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('verriera-voice-drafts', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('clips');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('clips', value === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('clips');
      const request = value === undefined ? store.get(key) :
        value === null ? store.delete(key) : store.put(value, key);
      tx.oncomplete = () => resolve(value === undefined ? request.result ?? null : value);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
