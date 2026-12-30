import { APP_VERSION } from './updates';

export interface ReportData { facts: string[]; errors: string[]; page: string }

const seen: string[] = [];

/** The type of an error and its place in the code. Not its message, which can hold the user's text. */
export function describeError(error: unknown): string {
  const known = error instanceof Error;
  const places = known ? (error.stack || '').match(/[\w-]+\.(?:js|tsx?)(?:\?[^:\s)]*)?:\d+:\d+/g) || [] : [];
  return [known && /^\w{1,40}$/.test(error.name) ? error.name : 'Error', ...places.slice(0, 6)].join(' ');
}

/** Keeps the last page errors while the page is open, in case the user makes a report. */
export function watchErrors() {
  const keep = (error: unknown) => {
    seen.push(`${new Date().toTimeString().slice(0, 8)} ${describeError(error)}`);
    if (seen.length > 10) seen.shift();
  };
  window.addEventListener('error', (e) => keep(e.error));
  window.addEventListener('unhandledrejection', (e) => keep(e.reason));
}

export function formatReport(data: ReportData, page: { script: string; browser: string; size: string }, errors = seen): string {
  // The browser can keep showing the page of an older version after an update.
  const state = !data.page || !page.script ? 'unknown' : page.script.endsWith(data.page) ? 'up to date' : 'OLDER THAN THE SERVER';
  const list = (items: string[]) => (items.length ? items : ['none']).join('\n');
  return [
    `Verriera Notes ${APP_VERSION} report`,
    ...data.facts,
    `Page: ${state}, ${page.size}`,
    `Browser: ${page.browser}`,
    '', 'Server errors:', list(data.errors),
    '', 'Page errors:', list(errors),
  ].join('\n');
}
