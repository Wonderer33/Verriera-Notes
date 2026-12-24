/** Calls `tick` as each minute starts, and when the window is shown again. Returns the stop function. */
export function onMinute(tick: () => void): () => void {
  let timer = 0;
  const next = () => { timer = window.setTimeout(run, 60_000 - (Date.now() % 60_000)); };
  const run = () => { window.clearTimeout(timer); tick(); next(); };
  // Timers can stop while the PC sleeps or the window is hidden.
  const shown = () => { if (!document.hidden) run(); };
  document.addEventListener('visibilitychange', shown);
  window.addEventListener('focus', shown);
  next();
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', shown);
    window.removeEventListener('focus', shown);
  };
}
