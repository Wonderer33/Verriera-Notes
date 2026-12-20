// Atomic, versioned offline-first shell service worker for Verriera Notes PWA.
// Never activates an incomplete version, never mixes HTML/JS versions,
// and never caches /api/ responses, credentials, or pairing URLs.
const CACHE_PREFIX = 'verriera-notes-shell-';
const CACHE_NAME = CACHE_PREFIX + '__VERRIERA_CACHE_VERSION__';
const PRECACHE_URLS = __VERRIERA_PRECACHE_URLS__;
const INDEX_URL = '/index.html';

function isSensitiveOrApi(url) {
  if (url.pathname.startsWith('/api/')) return true;
  if (url.pathname === '/sw.js') return true;
  if (url.searchParams.has('pair')) return true;
  return false;
}

function expectedContentTypeCheck(assetUrl, contentType) {
  const path = new URL(assetUrl, self.location.origin).pathname.toLowerCase();
  const ct = (contentType || '').toLowerCase();
  if (path === '/' || path.endsWith('.html')) {
    return ct.includes('text/html');
  }
  if (path.endsWith('.js') || path.endsWith('.mjs')) {
    // Reject HTML fallback responses masquerading as JavaScript.
    return (ct.includes('javascript') || ct.includes('ecmascript')) && !ct.includes('text/html');
  }
  if (path.endsWith('.css')) {
    return ct.includes('text/css') && !ct.includes('text/html');
  }
  if (path.endsWith('.json')) {
    return ct.includes('json') && !ct.includes('text/html');
  }
  if (path.endsWith('.svg')) {
    return ct.includes('svg') && !ct.includes('text/html');
  }
  if (path.endsWith('.png')) {
    return ct.includes('image/png');
  }
  if (path.endsWith('.woff2') || path.endsWith('.woff')) {
    return (ct.includes('font/') || ct.includes('woff') || ct.includes('octet-stream')) && !ct.includes('text/html');
  }
  return !ct.includes('text/html');
}

function validateShellResponse(assetUrl, res) {
  if (!res || !res.ok || res.status !== 200) {
    throw new Error(`Failed to fetch shell asset ${assetUrl}: HTTP ${res ? res.status : 'none'}`);
  }
  if (res.url) {
    const resolved = new URL(res.url, self.location.origin);
    if (resolved.origin !== self.location.origin || isSensitiveOrApi(resolved)) {
      throw new Error(`Rejected invalid redirect for shell asset ${assetUrl}`);
    }
  }
  const ct = res.headers ? res.headers.get('content-type') : '';
  if (!expectedContentTypeCheck(assetUrl, ct)) {
    throw new Error(`Invalid content-type "${ct}" for shell asset ${assetUrl}`);
  }
  return res;
}

function extractReferencedAssets(html) {
  const refs = new Set();
  const re = /(?:src|href)=["'](\/assets\/[^"'?#]+)["']/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    refs.add(m[1]);
  }
  return Array.from(refs);
}

async function isCacheComplete(cache) {
  for (const assetUrl of PRECACHE_URLS) {
    const match = await cache.match(assetUrl);
    if (!match || !match.ok) return false;
    const ct = match.headers ? match.headers.get('content-type') : '';
    if (!expectedContentTypeCheck(assetUrl, ct)) return false;
  }
  const indexRes = await cache.match(INDEX_URL);
  if (!indexRes) return false;
  const html = await indexRes.clone().text();
  const refs = extractReferencedAssets(html);
  if (refs.length === 0) return false;
  for (const ref of refs) {
    if (!(await cache.match(ref))) return false;
  }
  return true;
}

async function precacheAtomically() {
  const cache = await caches.open(CACHE_NAME);
  try {
    let htmlText = '';
    for (const assetUrl of PRECACHE_URLS) {
      const req = new Request(assetUrl, { cache: 'reload', credentials: 'same-origin' });
      const res = validateShellResponse(assetUrl, await fetch(req));
      const path = new URL(assetUrl, self.location.origin).pathname.toLowerCase();
      if (path === INDEX_URL || path === '/') {
        const text = await res.clone().text();
        if (!text || !text.includes('<div id="root">')) {
          throw new Error(`Invalid HTML shell body for ${assetUrl}`);
        }
        if (path === INDEX_URL || !htmlText) htmlText = text;
      } else {
        const buf = await res.clone().arrayBuffer();
        if (buf.byteLength === 0) {
          throw new Error(`Empty shell asset body for ${assetUrl}`);
        }
      }
      await cache.put(assetUrl, res);
    }

    // Ensure HTML only references assets belonging to this exact precached version.
    const referenced = extractReferencedAssets(htmlText);
    const precacheSet = new Set(PRECACHE_URLS);
    if (referenced.length === 0) {
      throw new Error('HTML shell references no built assets.');
    }
    for (const ref of referenced) {
      if (!precacheSet.has(ref)) {
        throw new Error(`HTML references uncached asset ${ref}; refusing mixed version.`);
      }
    }

    if (!(await isCacheComplete(cache))) {
      throw new Error('Shell cache verification failed after download.');
    }
  } catch (err) {
    // Discard the incomplete cache immediately so the previous working version stays intact.
    await caches.delete(CACHE_NAME).catch(() => {});
    throw err;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await precacheAtomically();
      // Only activate immediately on very first install; keep waiting when replacing an active version
      // so running clients never lose the cache version they loaded with.
      if (!self.registration || !self.registration.active) {
        await self.skipWaiting();
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'VERRIERA_SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      if (!(await isCacheComplete(cache))) {
        // Defense in depth: never remove previous working caches if our own cache is incomplete.
        return;
      }
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const client of clients) {
        client.postMessage({ type: 'VERRIERA_SW_UPDATED', cache: CACHE_NAME });
      }
    })()
  );
});

async function matchShell(cache) {
  return (await cache.match(INDEX_URL)) || (await cache.match('/'));
}

async function handleNavigation(request, cache) {
  // Always serve the coherent, immutable HTML shell belonging to this active SW version.
  // Updates install atomically in the background via reg.update() so HTML and JS can never skew.
  const cached = await matchShell(cache);
  if (cached) return cached;

  const networkRes = await fetch(request).catch(() => null);
  if (networkRes && networkRes.ok && expectedContentTypeCheck(INDEX_URL, networkRes.headers.get('content-type'))) {
    return networkRes;
  }
  return new Response('Offline — open Verriera Notes once online first.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isSensitiveOrApi(url)) return;

  if (req.mode === 'navigate') {
    event.respondWith(caches.open(CACHE_NAME).then((cache) => handleNavigation(req, cache)));
    return;
  }

  // Immutable hashed build assets: serve from this version's cache if present;
  // never pollute this cache with unknown assets from a different build.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (
          res &&
          res.ok &&
          PRECACHE_URLS.includes(url.pathname) &&
          expectedContentTypeCheck(url.pathname, res.headers.get('content-type'))
        ) {
          await cache.put(url.pathname, res.clone()).catch(() => {});
        }
        return res;
      })
    );
    return;
  }

  // Other same-origin static files (manifest, icons, favicon): cache-first from immutable shell,
  // falling back to validated network response without overwriting unrelated entries.
  if (url.search) return;
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req).catch(() => null);
      if (
        res &&
        res.ok &&
        PRECACHE_URLS.includes(url.pathname) &&
        expectedContentTypeCheck(url.pathname, res.headers.get('content-type'))
      ) {
        await cache.put(url.pathname, res.clone()).catch(() => {});
      }
      return res || new Response('', { status: 504 });
    })
  );
});
