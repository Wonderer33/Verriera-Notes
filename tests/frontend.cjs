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
  const catalog = load('lib/starterText.ts');
  const starter = load('lib/starter.ts', { './starterText': catalog });
  const { en } = catalog;
  const checklist = { id: 'm_tour_checklist', body: en.m_tour_checklist, tasks: [{ line: 2, done: false }] };
  const rooms = { categories: [{ id: 'ideas-work', name: en['ideas-work'] }],
    channels: [{ id: 'ideas', name: 'My ideas', description: en.desc_ideas }] };
  for (const lang of ['bg', 'es', 'ru', 'de']) {
    const translated = starter.starterRooms(lang, rooms);
    assert.equal(translated.channels[0].name, 'My ideas');
    assert.equal(translated.channels[0].description, catalog[lang].desc_ideas);
    assert.equal(translated.categories[0].name, catalog[lang]['ideas-work']);
    const shown = starter.starterMemo(lang, checklist);
    assert.ok(shown.tasks[0].text.includes(catalog[lang]['verriera-notes-overview-map']));
    const progress = starter.originalMemoPatch(lang, checklist, { body: shown.body.replace('- [ ]', '- [x]') });
    assert.equal(progress.body, checklist.body.replace('- [ ]', '- [x]'));
    assert.equal(starter.starterMemo(lang, { ...checklist, ...progress }).body, shown.body.replace('- [ ]', '- [x]'));
    assert.equal(starter.starterMemo(lang, { ...checklist, body: 'Personal' }).body, 'Personal');
    assert.equal(starter.starterShape(lang, 'my-board', 'root', en.root), en.root);
    assert.equal(starter.starterShape(lang, 'verriera-notes-overview-map', 'root', en.root), catalog[lang].root);
    const note = { id: 'knowledge-graph-guide', title: en['knowledge-graph-guide'], body: 'My own writing' };
    assert.equal(starter.starterTarget(lang, note.id, catalog[lang][note.id]), note.id + '|' + catalog[lang][note.id]);
    assert.equal(starter.starterTarget(lang, note.id, 'My title'), 'My title');
    assert.deepEqual(starter.starterNote(lang, note), { ...note, title: catalog[lang][note.id] });
    const date = '2026-12-19';
    const daily = starter.starterDaily(lang, date, en.dailyFocus, en.dailyBody.replace('{date}', date));
    assert.equal(daily.body, catalog[lang].dailyBody.replace('{date}', date));
    assert.equal(daily.title, catalog[lang].dailyFocus);
  }
  console.log('Starter translations, custom content and checklist progress passed.');

  const { emptyItem, readItems, writeItems, scheduleRows } = load('lib/calendar.ts');
  const legacy = { focus: 'Original', body: 'Keep [[links]] and #tags\n' };
  const notes = readItems(legacy);
  assert.deepEqual(notes, [{ ...emptyItem, title: legacy.focus, body: legacy.body.trimEnd() }]);
  const entries = [
    ...notes,
    { ...emptyItem, body: 'Example\n<!-- verriera:task -->\n- [ ] Literal text' },
    { ...emptyItem, kind: 'task', title: 'Call', start: '08:30', done: true },
    { ...emptyItem, kind: 'event', title: 'Meeting', start: '10:00', end: '11:00' },
    { ...emptyItem, kind: 'event', title: 'Holiday' },
  ];
  assert.deepEqual(scheduleRows(entries).map(({ index }) => index), [4, 2, 3]);
  assert.deepEqual(scheduleRows(notes), []);
  const saved = writeItems(entries);
  assert.equal(saved.focus, '+4 · 10:00–11:00 Meeting');
  assert.deepEqual(readItems(saved), entries);
  assert.deepEqual(readItems(writeItems([])), []);
  assert.deepEqual(readItems(writeItems([notes[0], notes[0]])), [notes[0], notes[0]]);
  console.log('Calendar legacy notes, item boundaries, times and completion passed.');

  global.window = { SpeechRecognition: class {} };
  const { resolveVoiceEngine, limitLocalRecording } = load('lib/voice.ts');
  let expire;
  window.setTimeout = (fn, delay) => { assert.equal(delay, 300000); expire = fn; return 42; };
  window.clearTimeout = id => { assert.equal(id, 42); expire = null; };
  const recorder = new EventTarget();
  recorder.state = 'recording';
  let stops = 0;
  limitLocalRecording(recorder, () => stops++);
  expire();
  assert.equal(stops, 1);
  recorder.dispatchEvent(new Event('stop'));
  assert.equal(expire, null);
  limitLocalRecording(recorder, () => stops++);
  recorder.dispatchEvent(new Event('stop'));
  assert.equal(expire, null);
  assert.equal(stops, 1);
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
  const download = sync.recoveryDownload();
  assert.equal(download.data.format, 'verriera-notes-share');
  assert.equal(download.data.includes.memos[0].body, 'two');
  assert.equal(sync.getPendingSyncCount(), 1);
  api.createMemo = async () => { throw new Error('rejected'); };
  assert.deepEqual(await sync.flushSyncQueue(), { pushed: 0, remaining: 1, needsPair: false });
  let retryId;
  api.createMemo = async payload => { retryId = payload.id; throw new Error('pending'); };
  await sync.flushSyncQueue();
  assert.equal(retryId, download.data.includes.memos[0].id);
  let requested = 0;
  Object.defineProperty(global, 'navigator', { configurable: true, value: {
    storage: { persisted: async () => false, persist: async () => { requested++; return false; } }
  } });
  await sync.requestPersistence();
  assert.equal(requested, 1);
  navigator.storage.persisted = async () => true;
  await sync.requestPersistence();
  assert.equal(requested, 1);
  const original = storage.get('atrium.syncQueue');
  storage.set('atrium.syncQueue', 'broken');
  assert.equal(sync.getPendingSyncCount(), -1);
  assert.throws(() => sync.enqueueOfflineMemo({ body: 'keep' }));
  assert.equal(sync.recoveryDownload().data.raw, 'broken');
  storage.set('atrium.syncQueue', original);
  localStorage.setItem = () => { throw new Error('quota'); };
  assert.throws(() => sync.enqueueOfflineMemo({ body: 'three' }), /storage unavailable/);
  console.log('Voice selection, offline queue and quota checks passed.');

  const appearance = load('lib/appearance.ts', { react: {} });
  assert.equal(Object.keys(appearance.themes).length, 10);
  assert.deepEqual(appearance.readAppearance(), appearance.defaults);
  storage.set('verriera.appearance.v1', JSON.stringify({
    theme: 'Nord', paper: 'Letter', landscape: true, zoom: 900, font: 'constructor', margin: -1,
  }));
  assert.deepEqual(appearance.readAppearance(), {
    ...appearance.defaults, theme: 'Nord', paper: 'Letter', landscape: true, zoom: 175, margin: 5,
  });
  storage.set('verriera.appearance.v1', 'broken');
  assert.deepEqual(appearance.readAppearance(), appearance.defaults);
  console.log('Appearance preferences and recovery passed.');

  const i18n = load('lib/i18n.ts');
  const languages = load('lib/languages.ts', { './i18n': i18n });
  assert.equal(languages.englishOnlyConflict('base.en', 'es'), true);
  assert.equal(languages.englishOnlyConflict('base.en', 'auto'), false);
  assert.equal(languages.englishOnlyConflict('base.en', 'en'), false);
  assert.equal(languages.englishOnlyConflict('base', 'es'), false);
  assert.equal(languages.englishOnlyConflict(undefined, 'es'), false);
  assert.match(languages.englishOnlyConflictMessage('small.en', 'bg'), /^Моделът small\.en /);
  assert.equal(languages.externalLanguageCode('jw'), 'jv');
  console.log('English-only model guard and language codes passed.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
