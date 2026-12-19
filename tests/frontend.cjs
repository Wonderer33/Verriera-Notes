const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../app/node_modules/typescript');

// Run the actual TypeScript modules with in-memory browser storage and a stub API.
function load(file, dependencies = {}) {
  const src = fs.readFileSync(path.join(__dirname, '../app/src', file), 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const exports = {};
  new Function('exports', 'require', js)(exports, name => dependencies[name]);
  return exports;
}

async function test() {
  global.window = { SpeechRecognition: class {} };
  const { resolveVoiceEngine } = load('lib/voice.ts');
  const status = { available: false, cloud: { configured: true } };
  for (const voiceEngine of ['auto', 'local', 'record']) {
    assert.equal(resolveVoiceEngine({ voiceEngine }, status), 'record');
  }
  assert.equal(resolveVoiceEngine({ voiceEngine: 'auto' }, { ...status, available: true }), 'local');
  assert.equal(resolveVoiceEngine({ voiceEngine: 'cloud' }, status), 'cloud');
  assert.equal(resolveVoiceEngine({ voiceEngine: 'browser' }, status), 'browser');

  const storage = new Map();
  global.localStorage = {
    getItem: key => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  };
  let release;
  let calls = 0;
  const api = { createMemo: () => { calls++; return new Promise(resolve => { release = resolve; }); } };
  const sync = load('lib/sync.ts', { '../api': { api, ApiError: class extends Error {} } });
  sync.enqueueOfflineMemo({ body: 'one' });
  const a = sync.flushSyncQueue();
  const b = sync.flushSyncQueue();
  sync.enqueueOfflineMemo({ body: 'two' });
  release();
  await Promise.all([a, b]);
  assert.equal(calls, 1);
  assert.deepEqual(sync.readSyncQueue().map(q => q.payload.body), ['two']);
  localStorage.setItem = () => { throw new Error('quota'); };
  assert.throws(() => sync.enqueueOfflineMemo({ body: 'three' }), /storage unavailable/);
  console.log('Voice selection, offline queue and quota checks passed.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
