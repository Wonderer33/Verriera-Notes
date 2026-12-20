const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SW_TEMPLATE = fs.readFileSync(path.join(ROOT, 'app/public/sw.js'), 'utf8');
const ORIGIN = 'https://example.test';

function makeResponse(body, { status = 200, contentType = 'text/plain', url = '' } = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: new Map([['content-type', contentType]]),
    clone() { return makeResponse(buf, { status, contentType, url }); },
    async text() { return buf.toString('utf8'); },
    async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); },
  };
}

function makeCacheStorage({ failPutOn = null } = {}) {
  const stores = new Map();
  const makeCache = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async put(req, res) {
        const key = typeof req === 'string' ? req : req.url;
        if (failPutOn && key.includes(failPutOn)) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
        const norm = key.startsWith('http') ? new URL(key).pathname : key;
        map.set(norm, res);
      },
      async match(req) {
        const key = typeof req === 'string' ? req : req.url;
        const norm = key.startsWith('http') ? new URL(key).pathname : key;
        return map.get(norm) || null;
      },
    };
  };
  return {
    stores,
    async open(name) { return makeCache(name); },
    async keys() { return Array.from(stores.keys()); },
    async delete(name) { return stores.delete(name); },
    has(name) { return stores.has(name); },
    snapshot(name) { return Array.from((stores.get(name) || new Map()).keys()).sort(); },
  };
}

function instantiateSw({ version, urls, caches, fetchImpl, active = true, onLine = true }) {
  const code = SW_TEMPLATE
    .replace('__VERRIERA_CACHE_VERSION__', version)
    .replace('__VERRIERA_PRECACHE_URLS__', JSON.stringify(urls));
  const listeners = new Map();
  let skipWaitingCalled = false;
  let claimed = false;
  const messages = [];

  const sandbox = {
    URL,
    Request: class FakeRequest {
      constructor(url, opts = {}) {
        this.url = url.startsWith('http') ? url : ORIGIN + url;
        this.method = opts.method || 'GET';
        this.mode = opts.mode || 'cors';
        this.cache = opts.cache || 'default';
      }
    },
    Response: class FakeResponse {
      constructor(body, init = {}) {
        this.body = body;
        this.status = init.status || 200;
        this.ok = this.status >= 200 && this.status < 300;
        this.headers = new Map(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
      }
    },
    caches,
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
    self: {
      location: { origin: ORIGIN },
      navigator: { onLine },
      registration: { active: active ? {} : null },
      clients: {
        async claim() { claimed = true; },
        async matchAll() { return [{ postMessage: (msg) => messages.push(msg) }]; },
      },
      async skipWaiting() { skipWaitingCalled = true; },
      addEventListener(type, fn) { listeners.set(type, fn); },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: 'sw.js' });

  const dispatch = async (type, event = {}) => {
    const fn = listeners.get(type);
    if (!fn) return { waited: null, responded: null };
    let waited = null;
    let responded = null;
    fn({
      ...event,
      waitUntil(p) { waited = p; },
      respondWith(p) { responded = p; },
    });
    if (waited) await waited;
    return { responded: responded ? await responded : null };
  };

  return {
    dispatch,
    get skipWaitingCalled() { return skipWaitingCalled; },
    get claimed() { return claimed; },
    messages,
  };
}

function makeBuildServer(html, assets) {
  return async (req) => {
    const p = new URL(typeof req === 'string' ? ORIGIN + req : req.url).pathname;
    if (p === '/' || p === '/index.html') return makeResponse(html, { contentType: 'text/html; charset=utf-8', url: ORIGIN + p });
    if (assets[p]) return assets[p]();
    return makeResponse('not found', { status: 404, contentType: 'text/plain' });
  };
}

function standardAssets(jsName, cssName, extra = {}) {
  return {
    '/manifest.json': () => makeResponse('{"name":"Verriera"}', { contentType: 'application/manifest+json' }),
    '/favicon.svg': () => makeResponse('<svg/>', { contentType: 'image/svg+xml' }),
    '/icon-192.png': () => makeResponse(Buffer.from([137, 80, 78, 71]), { contentType: 'image/png' }),
    '/icon-512.png': () => makeResponse(Buffer.from([137, 80, 78, 71]), { contentType: 'image/png' }),
    [jsName]: () => makeResponse('console.log("ok")', { contentType: 'application/javascript' }),
    [cssName]: () => makeResponse('body{}', { contentType: 'text/css' }),
    ...extra,
  };
}

async function run() {
  const v1Urls = ['/', '/index.html', '/manifest.json', '/favicon.svg', '/icon-192.png', '/icon-512.png', '/assets/index-v1.js', '/assets/index-v1.css'];
  const v2Urls = ['/', '/index.html', '/manifest.json', '/favicon.svg', '/icon-192.png', '/icon-512.png', '/assets/index-v2.js', '/assets/index-v2.css'];
  const v1Html = '<html><body><div id="root"></div><script src="/assets/index-v1.js"></script><link rel="stylesheet" href="/assets/index-v1.css"></body></html>';
  const v2Html = '<html><body><div id="root"></div><script src="/assets/index-v2.js"></script><link rel="stylesheet" href="/assets/index-v2.css"></body></html>';

  // 1. Clean initial install v1 (no active SW -> calls skipWaiting).
  const caches = makeCacheStorage();
  const sw1 = instantiateSw({
    version: 'v1', urls: v1Urls, caches,
    fetchImpl: makeBuildServer(v1Html, standardAssets('/assets/index-v1.js', '/assets/index-v1.css')),
    active: false,
  });
  await sw1.dispatch('install');
  assert.equal(sw1.skipWaitingCalled, true);
  assert.deepEqual(caches.snapshot('verriera-notes-shell-v1'), [...v1Urls].sort());
  // Add an unrelated cache (e.g. non-shell) and confirm activate never touches it.
  const other = await caches.open('user-other-cache');
  await other.put('/keep', makeResponse('keep'));
  await sw1.dispatch('activate');
  assert.equal(caches.has('user-other-cache'), true);
  console.log('SW v1 initial install and activation passed.');

  // 2. Reproduce original bug: v2 JS download fails (HTTP 500).
  // Must reject install, delete partial v2 cache, and leave v1 cache completely intact!
  const sw2Fail = instantiateSw({
    version: 'v2fail', urls: v2Urls, caches,
    fetchImpl: makeBuildServer(v2Html, standardAssets('/assets/index-v2.js', '/assets/index-v2.css', {
      '/assets/index-v2.js': () => makeResponse('error', { status: 500, contentType: 'text/plain' }),
    })),
    active: true,
  });
  await assert.rejects(() => sw2Fail.dispatch('install'), /Failed to fetch shell asset/);
  assert.equal(sw2Fail.skipWaitingCalled, false);
  assert.equal(caches.has('verriera-notes-shell-v2fail'), false);
  assert.deepEqual(caches.snapshot('verriera-notes-shell-v1'), [...v1Urls].sort());
  // Even if activate were somehow invoked on an incomplete cache, v1 must NOT be deleted.
  await sw2Fail.dispatch('activate');
  assert.equal(caches.has('verriera-notes-shell-v1'), true);
  console.log('SW failed JS download regression check passed (v1 preserved).');

  // 3. Reject HTML fallback masquerading as JS or CSS.
  const sw2HtmlAsJs = instantiateSw({
    version: 'v2htmljs', urls: v2Urls, caches,
    fetchImpl: makeBuildServer(v2Html, standardAssets('/assets/index-v2.js', '/assets/index-v2.css', {
      '/assets/index-v2.js': () => makeResponse('<html>fallback</html>', { status: 200, contentType: 'text/html; charset=utf-8' }),
    })),
    active: true,
  });
  await assert.rejects(() => sw2HtmlAsJs.dispatch('install'), /Invalid content-type/);
  assert.equal(caches.has('verriera-notes-shell-v2htmljs'), false);

  const sw2HtmlAsCss = instantiateSw({
    version: 'v2htmlcss', urls: v2Urls, caches,
    fetchImpl: makeBuildServer(v2Html, standardAssets('/assets/index-v2.js', '/assets/index-v2.css', {
      '/assets/index-v2.css': () => makeResponse('<html>fallback</html>', { status: 200, contentType: 'text/html' }),
    })),
    active: true,
  });
  await assert.rejects(() => sw2HtmlAsCss.dispatch('install'), /Invalid content-type/);
  assert.equal(caches.has('verriera-notes-shell-v2htmlcss'), false);
  console.log('SW HTML-as-JS/CSS rejection passed.');

  // 4. Reject mismatched HTML referencing an asset missing from PRECACHE_URLS.
  const mismatchHtml = '<html><body><div id="root"></div><script src="/assets/index-OTHER.js"></script></body></html>';
  const sw2Mismatch = instantiateSw({
    version: 'v2mismatch', urls: v2Urls, caches,
    fetchImpl: makeBuildServer(mismatchHtml, standardAssets('/assets/index-v2.js', '/assets/index-v2.css')),
    active: true,
  });
  await assert.rejects(() => sw2Mismatch.dispatch('install'), /uncached asset/);
  assert.equal(caches.has('verriera-notes-shell-v2mismatch'), false);
  console.log('SW HTML/asset mismatch rejection passed.');

  // 5. Handle storage quota error during install without corrupting v1.
  const quotaCaches = makeCacheStorage({ failPutOn: 'index-v2.js' });
  const q1 = instantiateSw({
    version: 'v1', urls: v1Urls, caches: quotaCaches,
    fetchImpl: makeBuildServer(v1Html, standardAssets('/assets/index-v1.js', '/assets/index-v1.css')),
    active: false,
  });
  await q1.dispatch('install');
  const q2 = instantiateSw({
    version: 'v2quota', urls: v2Urls, caches: quotaCaches,
    fetchImpl: makeBuildServer(v2Html, standardAssets('/assets/index-v2.js', '/assets/index-v2.css')),
    active: true,
  });
  await assert.rejects(() => q2.dispatch('install'), /QuotaExceededError/);
  assert.equal(quotaCaches.has('verriera-notes-shell-v2quota'), false);
  assert.deepEqual(quotaCaches.snapshot('verriera-notes-shell-v1'), [...v1Urls].sort());
  console.log('SW quota error rollback check passed.');

  // 6. Successful v2 waits (does NOT disrupt running v1 client), and navigation never mixes HTML/JS.
  const sw2Ok = instantiateSw({
    version: 'v2', urls: v2Urls, caches,
    fetchImpl: makeBuildServer(v2Html, standardAssets('/assets/index-v2.js', '/assets/index-v2.css')),
    active: true,
  });
  await sw2Ok.dispatch('install');
  assert.equal(sw2Ok.skipWaitingCalled, false);
  assert.equal(caches.has('verriera-notes-shell-v1'), true);
  assert.equal(caches.has('verriera-notes-shell-v2'), true);
  // Navigation under active v1 still serves coherent v1 HTML even when offline/server has v2.
  const navRes = await sw1.dispatch('fetch', {
    request: { method: 'GET', mode: 'navigate', url: ORIGIN + '/?channel=inbox' },
  });
  assert.ok((await navRes.responded.text()).includes('index-v1.js'));
  // /api/, /sw.js, and ?pair= must never be intercepted by SW.
  for (const skipUrl of [ORIGIN + '/api/bootstrap', ORIGIN + '/sw.js', ORIGIN + '/?pair=123456']) {
    const r = await sw1.dispatch('fetch', { request: { method: 'GET', mode: 'cors', url: skipUrl } });
    assert.equal(r.responded, null, `SW must not intercept ${skipUrl}`);
  }
  // Explicit user update (VERRIERA_SKIP_WAITING) -> activate removes v1 cleanly and keeps non-shell cache.
  await sw2Ok.dispatch('message', { data: { type: 'VERRIERA_SKIP_WAITING' } });
  assert.equal(sw2Ok.skipWaitingCalled, true);
  await sw2Ok.dispatch('activate');
  assert.equal(caches.has('verriera-notes-shell-v1'), false);
  assert.equal(caches.has('verriera-notes-shell-v2'), true);
  assert.equal(caches.has('user-other-cache'), true);
  assert.equal(sw2Ok.messages[0].type, 'VERRIERA_SW_UPDATED');
  console.log('SW atomic upgrade, client safety, security bypass and pruning passed.');

  // 7. Verify vite.config.ts version hashing includes sw.js template itself.
  const viteCfg = fs.readFileSync(path.join(ROOT, 'app/vite.config.ts'), 'utf8');
  assert.ok(viteCfg.includes('sw-template:'), 'vite.config.ts must include sw.js template in cache version hash');
  assert.ok(viteCfg.includes('extractBuiltAssetsFromHtml'), 'vite.config.ts must precache only assets referenced by dist/index.html');
  console.log('Vite SW version hashing check passed.');
}

run().catch((err) => { console.error(err); process.exitCode = 1; });
