import { version } from '../../package.json';

export const APP_VERSION: string = version;
export const RELEASE_PAGE = 'https://github.com/Wonderer33/Verriera-Notes/releases/latest';

const DAY = 24 * 60 * 60 * 1000;
const FOUND_KEY = 'verriera.latestVersion';
const CLOSED_KEY = 'verriera.closedVersion';

/** Compares the numbers, so 2.0.10 is newer than 2.0.9. */
export function isNewer(latest: string, current: string): boolean {
  const a = latest.split('.').map(Number);
  const b = current.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

/** The newer version to tell the user about, or ''. Asks at most once a day, unless the user pressed the button. */
export async function findUpdate(ask: () => Promise<{ latest: string }>, byHand = false, current = APP_VERSION): Promise<string> {
  let latest = '';
  let closed: string | null = null;
  try {
    const found = JSON.parse(localStorage.getItem(FOUND_KEY) || 'null');
    const age = Date.now() - found?.at;
    if (!byHand && age >= 0 && age < DAY) latest = String(found.latest);
    closed = localStorage.getItem(CLOSED_KEY);
  } catch { /* ask again */ }
  if (!latest) {
    latest = (await ask()).latest;
    try { localStorage.setItem(FOUND_KEY, JSON.stringify({ at: Date.now(), latest })); } catch {}
  }
  return isNewer(latest, current) && (byHand || latest !== closed) ? latest : '';
}

/** Not shown again until there is a version after this one. */
export function closeUpdate(latest: string) {
  try { localStorage.setItem(CLOSED_KEY, latest); } catch {}
}
