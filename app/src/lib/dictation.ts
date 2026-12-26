/** What the PC says about a recording: still working on it, or the text. */
type Reply<T> = T | { pending: true };

/**
 * Gets the text of a recording with short requests. One long request fails on a phone: it gives up after about
 * a minute, or as soon as the screen turns off, while the PC may still be loading the voice model.
 *
 * `send` must be safe to repeat, because the answer to it can get lost.
 */
export async function waitForText<T>(
  send: () => Promise<Reply<T>>,
  ask: () => Promise<Reply<T>>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  let sent = false;
  let sends = 0;
  let misses = 0;
  for (;;) {
    try {
      if (!sent) sends++;
      const reply = await (sent ? ask() : send());
      if (!(reply as { pending?: boolean }).pending) return reply as T;
      sent = true;
      misses = 0;
    } catch (err: any) {
      // The PC restarted and no longer knows the recording.
      if (sent && err?.status === 404 && sends < 3) { sent = false; continue; }
      // An `error` in the reply is from the PC itself. Without it the request got lost on the way.
      if (err?.data?.error || err?.needsPair || ++misses >= 6) throw err;
    }
    await wait(misses ? 2000 : 1000);
  }
}
