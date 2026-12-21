// Video links open in Brave on the host PC when it is installed (the server picks Brave or
// the default browser). Other links, and every link on the phone, open the usual way.

const VIDEO_HOSTS = [
  'youtube.com', 'youtu.be', 'youtube-nocookie.com', 'vimeo.com', 'twitch.tv',
  'tiktok.com', 'dailymotion.com', 'dai.ly', 'rumble.com', 'odysee.com', 'bilibili.com', 'kick.com',
];
const VIDEO_FILE = /\.(mp4|webm|mkv|mov|m4v|avi|m3u8)$/i;

export function isVideoUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (VIDEO_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
    return VIDEO_FILE.test(u.pathname);
  } catch {
    return false;
  }
}

// Only the desktop page (served on loopback) can ask the server to start a browser on the PC.
function onHostPc(): boolean {
  const h = window.location.hostname;
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
}

function openInTab(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

async function openInBrave(url: string): Promise<boolean> {
  try {
    const res = await fetch('/api/open-link', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout?.(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Opens a web link: video links in Brave on the host PC, everything else in a new tab. */
export function openExternalLink(url: string) {
  if (!isVideoUrl(url) || !onHostPc()) {
    openInTab(url);
    return;
  }
  void openInBrave(url).then((ok) => { if (!ok) openInTab(url); });
}

function videoAnchor(e: MouseEvent): HTMLAnchorElement | null {
  const target = e.target as Element | null;
  const a = target?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!a || a.closest('[contenteditable="true"]') || a.hasAttribute('download')) return null;
  return isVideoUrl(a.href) ? a : null;
}

/** Sends clicks on video links anywhere in the app to Brave. Returns a cleanup function. */
export function installVideoLinkHandler(): () => void {
  if (!onHostPc()) return () => {};
  const onClick = (e: MouseEvent) => {
    // Left click (also with Ctrl) and middle click; Shift and Alt keep the browser's own behaviour.
    if (e.defaultPrevented || e.shiftKey || e.altKey || (e.button !== 0 && e.button !== 1)) return;
    const a = videoAnchor(e);
    if (!a) return;
    e.preventDefault();
    openExternalLink(a.href);
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('auxclick', onClick, true);
  return () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('auxclick', onClick, true);
  };
}
