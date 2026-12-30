const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../app/node_modules/typescript');

// Keep UI decisions in Verriera dialogs. The PWA install API uses its own prompt method.
const sourceDir = path.join(__dirname, '../app/src');
for (const file of fs.readdirSync(sourceDir, { recursive: true })) {
  if (!/\.tsx?$/.test(file)) continue;
  const source = fs.readFileSync(path.join(sourceDir, file), 'utf8');
  assert.doesNotMatch(source, /(?:\b(?:window|globalThis)\.|(?<![\w.]))(?:alert|prompt|confirm)\s*\(/,
    file + ' should use AppDialog or a toast');
}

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

  // Sidebar ordering: steps stay inside a category and skip archived rooms; drops can change category.
  const order = load('lib/roomOrder.ts');
  const doc = { categories: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], channels: [
    { id: 'r1', category: 'a' }, { id: 'old', category: 'a', archived: true }, { id: 'r2', category: 'a' },
    { id: 'r3', category: 'b' }, { id: 'r4', category: 'a' }] };
  const ids = (d, key = 'channels') => d[key].map(x => x.id).join(' ');
  assert.equal(ids(order.stepRoom(doc, 'r4', 'top')), 'r4 r1 old r2 r3');
  assert.equal(ids(order.stepRoom(doc, 'r1', 'down')), 'old r2 r3 r1 r4');
  assert.equal(ids(order.stepRoom(doc, 'r1', 'bottom')), 'old r2 r3 r4 r1');
  assert.equal(order.stepRoom(doc, 'r1', 'up'), null);
  assert.equal(order.stepRoom(doc, 'r3', 'down'), null);
  assert.deepEqual(order.roomSteps(doc, 'r2'), { up: true, down: true });
  assert.deepEqual(order.roomSteps(doc, 'old'), { up: false, down: false });
  const dropped = order.dropRoom(doc, 'r1', 'r3', 'after');
  assert.equal(ids(dropped), 'old r2 r3 r1 r4');
  assert.equal(dropped.channels.find(c => c.id === 'r1').category, 'b');
  assert.equal(order.placeRoom(doc, 'r3', 'c', null).channels.find(c => c.id === 'r3').category, 'c');
  assert.equal(ids(order.stepCategory(doc, 'c', 'top'), 'categories'), 'c a b');
  assert.equal(ids(order.stepCategory(doc, 'a', 'down'), 'categories'), 'b a c');
  assert.equal(ids(order.dropCategory(doc, 'a', 'c', 'after'), 'categories'), 'b c a');
  assert.equal(order.dropCategory(doc, 'a', 'b', 'before'), null);

  // New version notice: numbers are compared, GitHub is asked once a day, and a closed notice stays closed.
  const kept = new Map();
  const hadStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true,
    value: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) } });
  const updates = load('lib/updates.ts', { '../../package.json': { version: '2.0.9' } });
  assert.deepEqual([['2.0.10', '2.0.9'], ['2.1', '2.0.9'], ['2.0.9', '2.0.9'], ['2.0.0', '2.0'], ['1.9.9', '2.0.0']]
    .map(([a, b]) => updates.isNewer(a, b)), [true, true, false, false, false]);
  let asked = 0;
  const answer = latest => async () => { asked++; return { latest }; };
  await assert.rejects(updates.findUpdate(async () => { throw new Error('offline'); }));
  assert.equal(await updates.findUpdate(answer('2.0.10')), '2.0.10');
  assert.equal(await updates.findUpdate(answer('2.0.11')), '2.0.10');
  assert.equal(asked, 1);
  updates.closeUpdate('2.0.10');
  assert.equal(await updates.findUpdate(answer('2.0.10')), '');
  assert.equal(await updates.findUpdate(answer('2.0.10'), true), '2.0.10');
  kept.set('verriera.latestVersion', JSON.stringify({ at: Date.now() - 25 * 3600e3, latest: '2.0.10' }));
  assert.equal(await updates.findUpdate(answer('2.0.11')), '2.0.11');
  assert.equal(await updates.findUpdate(answer('2.0.11'), false, '2.0.11'), '');
  if (hadStorage) Object.defineProperty(globalThis, 'localStorage', hadStorage); else delete globalThis.localStorage;

  // Problem report: page errors keep their type and place only, and an old page is pointed out.
  const report = load('lib/report.ts', { './updates': { APP_VERSION: '2.0.9' } });
  const broken = new TypeError('Diary of Maria');
  broken.stack = 'TypeError: Diary of Maria\n    at save (http://127.0.0.1:4187/assets/index-Ab_1.js:3:14)';
  assert.equal(report.describeError(broken), 'TypeError index-Ab_1.js:3:14');
  assert.equal(report.describeError('Diary of Maria'), 'Error');
  const made = (script) => report.formatReport({ facts: ['Edition: x'], errors: [], page: '/assets/index-Ab_1.js' },
    { script, browser: 'B', size: '1x1' }, ['e1']);
  assert.match(made('http://127.0.0.1:4187/assets/index-Ab_1.js'), /^Verriera Notes 2\.0\.9 report\nEdition: x\nPage: up to date/);
  assert.match(made('http://127.0.0.1:4187/assets/index-old.js'), /OLDER THAN THE SERVER[^]*Server errors:\nnone[^]*Page errors:\ne1$/);

  // Stream formatting: buttons and shortcuts wrap or unwrap the selection, or change whole lines.
  const keys = load('lib/keys.ts');
  const tf = load('lib/textFormat.ts', { './keys': keys });
  const fmt = (value, s, e, f) => {
    const r = tf.formatEdit(value, s, e, f);
    const next = value.slice(0, r.start) + r.text + value.slice(r.end);
    return [next, next.slice(r.selStart, r.selEnd), r.selStart];
  };
  assert.deepEqual(fmt('say hi now', 4, 6, 'bold'), ['say **hi** now', 'hi', 6]);
  assert.deepEqual(fmt('say **hi** now', 6, 8, 'bold'), ['say hi now', 'hi', 4]);
  assert.deepEqual(fmt('say **hi** now', 4, 10, 'bold'), ['say hi now', 'hi', 4]);
  assert.deepEqual(fmt('say **hi** now', 6, 8, 'italic'), ['say ***hi*** now', 'hi', 7]);
  assert.deepEqual(fmt('say ***hi*** now', 7, 9, 'italic'), ['say **hi** now', 'hi', 6]);
  assert.deepEqual(fmt('say hi now', 4, 7, 'underline'), ['say __hi__ now', 'hi', 6]);
  assert.deepEqual(fmt('ab', 1, 1, 'strike'), ['a~~~~b', '', 3]);
  assert.deepEqual(fmt('a~~~~b', 3, 3, 'strike'), ['ab', '', 1]);
  assert.deepEqual(fmt('- one\n- two', 0, 11, 'bold'), ['- **one**\n- **two**', '- **one**\n- **two**', 0]);
  assert.deepEqual(fmt('- one', 0, 5, 'spoiler'), ['- ||one||', 'one', 4]);
  assert.equal(fmt('a\nb', 0, 3, 'code')[0], '```\na\nb\n```');
  assert.equal(fmt('Title', 2, 2, 'bigger')[0], '### Title');
  assert.equal(fmt('### Title', 6, 6, 'bigger')[0], '## Title');
  assert.equal(fmt('# Title', 3, 3, 'bigger')[0], '# Title');
  assert.equal(fmt('## Title', 3, 3, 'smaller')[0], '### Title');
  assert.equal(fmt('Title', 0, 0, 'smaller')[0], '-# Title');
  assert.equal(fmt('-# Title', 0, 0, 'smaller')[0], '-# Title');
  assert.equal(fmt('-# Title', 0, 0, 'bigger')[0], 'Title');
  assert.equal(fmt('Title', 5, 5, 'bigger')[2], 9, 'the caret stays after the word');
  assert.equal(fmt('', 0, 0, 'bullet')[0], '- ');
  assert.equal(fmt('a\nb\n- [ ] c', 0, 9, 'bullet')[0], '- a\n- b\n- [ ] c');
  assert.equal(fmt('- a\n- b', 0, 7, 'bullet')[0], 'a\nb');
  assert.equal(fmt('a\n\nb', 0, 4, 'numbered')[0], '1. a\n\n2. b');
  assert.equal(fmt('a\nb', 0, 2, 'quote')[0], '> a\nb', 'a selection ending at a line break stays on its line');
  assert.equal(fmt('> a', 0, 0, 'quote')[0], 'a');
  const key = (k, code, shift = false) => tf.formatForKey({ key: k, code, ctrlKey: true, metaKey: false, shiftKey: shift, altKey: false });
  assert.equal(key('b', 'KeyB'), 'bold');
  assert.equal(key('X', 'KeyX', true), 'strike');
  assert.equal(key('>', 'Period', true), 'bigger');
  assert.equal(key('k', 'KeyK'), null, 'Ctrl+K stays the command palette');
  assert.equal(key('и', 'KeyB'), 'bold', 'shortcuts work on a Cyrillic layout');
  assert.equal(keys.keyLetter({ key: 'Я', code: 'KeyS' }), 's');
  assert.equal(keys.keyLetter({ key: 'ś', code: 'KeyS' }), 'ś', 'AltGr letters are typed, not taken as Ctrl+S');
  assert.equal(tf.formatForKey({ key: 'b', code: 'KeyB', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }), null);
  assert.equal(tf.streamToDocMarkdown('-# small __u__ ||s|| `__c__`\n```\n__k__\n```'), 'small <u>u</u> s `__c__`\n```\n__k__\n```');

  // Tasks: tags, lists with a title, daily tasks that open again the next day, and tasks per section.
  // Brain: neighbours, what the View menu hides, sections, and links added and removed for the user.
  const brain = load('lib/brain.ts');
  const gNode = (id, type, extra = {}) => ({ id, type, label: id, color: '', degree: 1, group: '', refId: id.split(':')[1], ...extra });
  const graph = {
    nodes: [gNode('section:a', 'section'), gNode('section:b', 'section'), gNode('channel:r1', 'channel', { group: 'a', label: '#Room' }),
      gNode('channel:r2', 'channel', { group: 'b' }), gNode('memo:m1', 'memo', { group: 'r1' }), gNode('memo:m2', 'memo', { group: 'r2' }),
      gNode('note:n1', 'note', { group: 'r2', label: 'My rules' }), gNode('daily:2026-12-22', 'daily'), gNode('tag:x', 'tag')],
    edges: [['section:a', 'channel:r1', 'hierarchy'], ['section:b', 'channel:r2', 'hierarchy'], ['channel:r1', 'memo:m1', 'memo'],
      ['channel:r2', 'memo:m2', 'memo'], ['channel:r2', 'note:n1', 'contains'], ['memo:m1', 'note:n1', 'wikilink'],
      ['memo:m1', 'daily:2026-12-22', 'daily-memo'], ['memo:m2', 'daily:2026-12-22', 'daily-memo'], ['memo:m2', 'tag:x', 'tag']]
      .map(([source, target, kind]) => ({ source, target, kind })),
  };
  const shownIds = (view, sel = null) => brain.visibleGraph(graph, { ...brain.DEFAULT_VIEW, ...view }, sel).nodes.map(n => n.id).sort().join(' ');
  assert.deepEqual([...brain.nearby(graph.edges, 'memo:m1', 1)].sort(), ['channel:r1', 'daily:2026-12-22', 'memo:m1', 'note:n1']);
  assert.equal(shownIds({ near: 1 }, 'memo:m1'), 'channel:r1 memo:m1 note:n1');
  assert.equal(shownIds({ near: 2 }, 'memo:m1'), 'channel:r1 channel:r2 memo:m1 note:n1 section:a');
  assert.equal(shownIds({ near: 1 }).split(' ').length, 8);
  assert.doesNotMatch(shownIds({ entries: false, tags: false }), /memo|tag|daily/);
  assert.equal(brain.sectionsOf(graph).get('note:n1'), 'b');
  assert.deepEqual(brain.linkedTo(graph, 'note:n1').map(n => n.id), ['memo:m1']);
  assert.deepEqual(brain.insideOf(graph, 'channel:r2').map(n => n.id), ['note:n1', 'memo:m2']);
  assert.equal(brain.findTarget(graph, 'my RULES').id, 'note:n1');
  assert.equal(brain.findTarget(graph, 'm2').id, 'memo:m2');
  assert.equal(brain.findTarget(graph, 'nothing'), undefined);
  const palette = Object.values(brain.sectionColors([{ id: 'a', color: '#E5A94C' }, { id: 'b', color: '#e5a94c' }, { id: 'c', color: '' }]));
  assert.equal(new Set(palette).size, 3);
  assert.deepEqual(brain.readView('{"look":"nope","near":7,"spacing":9999,"dates":true}'), { ...brain.DEFAULT_VIEW, dates: true });
  assert.deepEqual(brain.readView('broken'), brain.DEFAULT_VIEW);
  const one = brain.addLink('An idea\n', 'n1', 'My [rules]');
  assert.equal(one, 'An idea\n\n[[n1|My rules]]');
  assert.equal(brain.addLink(one, 'n1', 'My rules'), one);
  const two = brain.addLink(one, 'm2', '#Other');
  assert.equal(two, 'An idea\n\n[[n1|My rules]] · [[m2|Other]]');
  assert.equal(brain.removeLink(two, ['N1']), 'An idea\n\n[[m2|Other]]');
  assert.equal(brain.removeLink(one, ['n1']), 'An idea');
  assert.equal(brain.removeLink('See [[n1]] first.\n', ['n1']), 'See [[n1]] first.\n');

  // The starter guide from before Brain was redesigned shows the new text in every language.
  const guide = 'knowledge-graph-guide';
  const oldGuide = { id: guide, title: 'Knowledge Graph Guide', body: catalog.oldBrainGuide };
  assert.equal(starter.starterNote('en', oldGuide).body, en['body_' + guide]);
  assert.equal(starter.starterNote('bg', oldGuide).body, catalog.bg['body_' + guide]);
  assert.equal(starter.starterNote('bg', { ...oldGuide, body: oldGuide.body + ' mine' }).body, oldGuide.body + ' mine');
  // So do the tour, the overview and the first daily focus from when there were four views.
  const four = catalog.oldFourViews;
  const overview = 'verriera-notes-overview';
  const seed = fs.readFileSync(path.join(__dirname, '..', 'verriera_notes', 'seed.py'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(seed.includes(JSON.stringify(en.m_tour_welcome)), 'seed.py and starterText.ts have the same tour');
  assert.ok(seed.includes(en['body_' + overview].trim()), 'the same overview');
  assert.ok(seed.includes(JSON.stringify(en.dailyFocus)), 'the same daily focus');
  for (const lang of ['en', 'bg', 'es', 'ru', 'de', 'fr', 'it', 'pt', 'pl']) {
    const texts = catalog[lang];
    const tour = { id: 'm_tour_welcome', body: four.m_tour_welcome, tasks: [] };
    assert.equal(starter.starterMemo(lang, tour).body, texts.m_tour_welcome);
    assert.equal(starter.originalMemoPatch(lang, tour, { body: texts.m_tour_welcome }).body, four.m_tour_welcome);
    assert.equal(starter.starterNote(lang, { id: overview, title: '', body: four['body_' + overview] }).body, texts['body_' + overview]);
    assert.equal(starter.starterFocus(lang, four.dailyFocus), texts.dailyFocus);
    for (const text of [texts.m_tour_welcome, texts['body_' + overview]]) {
      assert.equal(text.match(/^(- |\d\. )\*\*[^*\n]+\*\* — /gm).length, 6, lang + ' lists six views');
    }
  }

  const tk = load('lib/tasks.ts');
  const day = '2026-12-22';
  const next = '2026-12-23';
  const seen = (body, today = day) => tk.parseTasks(body, today).map(x => [x.text, x.done, x.tag, x.heading]);
  assert.deepEqual(seen('Check strategy #hot\n- [ ] playbook\n- [x] backtest #horizon\n\n\n- [ ] alone #hotel'), [
    ['playbook', false, 'hot', 'Check strategy'], ['backtest', true, 'horizon', 'Check strategy'], ['alone #hotel', false, null, '']]);
  assert.equal(tk.toggleTaskLine('a\n- [ ] b', 1, day), 'a\n- [x] b');
  assert.equal(tk.toggleTaskLine('* [X] b', 0, day), '* [ ] b');
  assert.equal(tk.toggleTaskLine('a\n- [ ] b', 0, day), 'a\n- [ ] b', 'a line that is no task stays as it is');
  const ticked = tk.toggleTaskLine('- [ ] b #daily', 0, day);
  assert.equal(ticked, '- [x] b #daily ✅ 2026-12-22');
  assert.deepEqual([seen(ticked)[0][1], seen(ticked, next)[0][1]], [true, false]);
  assert.equal(seen(ticked)[0][0], 'b');
  assert.equal(tk.toggleTaskLine(ticked, 0, day), '- [ ] b #daily');
  assert.equal(tk.toggleTaskLine(ticked, 0, next), '- [x] b #daily ✅ 2026-12-23');
  assert.deepEqual(seen('- [x] old #daily'), [['old', true, 'daily', '']], 'a tick without a date is kept');
  assert.deepEqual(seen('- [x] mine ✅ 2026-01-01'), [['mine ✅ 2026-01-01', true, null, '']], 'other dates are not touched');
  assert.equal(tk.setTaskTag('- [ ] b #hot', 0, 'horizon', day), '- [ ] b #horizon');
  assert.equal(tk.setTaskTag('- [ ] b #hot #other', 0, null, day), '- [ ] b #other');
  assert.equal(tk.setTaskTag('- [x] b', 0, 'daily', day), '- [x] b #daily ✅ 2026-12-22');
  assert.equal(tk.setTaskTag(ticked, 0, 'hot', next), '- [ ] b #hot', 'open again today, so it stays open');
  assert.equal(tk.setTaskTag('T\n- [x] a\n- [ ] b', 0, 'daily', day), 'T #daily\n- [x] a ✅ 2026-12-22\n- [ ] b');
  assert.equal(tk.editTaskText(ticked, 0, ' new  words '), '- [x] new words #daily ✅ 2026-12-22');
  assert.equal(tk.editTaskText('- [ ] b', 0, '  '), '- [ ] b');
  assert.equal(tk.addTaskUnder('- [ ] a #hot', 0, 'b'), 'a #hot\n- [ ] b');
  assert.equal(tk.addTaskUnder('T\n- [ ] a\n- [ ] b\nend', 1, 'c'), 'T\n- [ ] a\n- [ ] b\n- [ ] c\nend');
  assert.deepEqual(seen(tk.addTaskUnder('- [ ] a\n- [ ] b\n- [ ] c', 1, 'x')).map(x => [x[0], x[3]]), [['a', ''], ['x', 'b'], ['c', '']]);
  assert.equal(tk.removeTaskLine('T\n- [ ] a', 1), '');
  assert.equal(tk.removeTaskLine('T\n- [ ] a\n- [ ] b', 1), 'T\n- [ ] b');
  assert.equal(tk.removeTaskLine('Text\n\nT\n- [ ] a', 3), 'Text\n\nT');
  assert.equal(tk.newTaskBody(' call ', 'hot'), '- [ ] call #hot');
  assert.equal(tk.newTaskBody('T\na\n- b\n\n- [ ] c', 'daily'), 'T #daily\n- [ ] a\n- [ ] b\n- [ ] c');
  assert.equal(tk.newTaskBody('- a\n2. b'), '- [ ] a\n- [ ] b');
  assert.equal(tk.newTaskBody(' \n '), '');
  assert.equal(tk.plainText('**Open** [[a|Map]] and [[b]] `x` [y](http://z)'), 'Open Map and b x y');

  const cats = [{ id: 'tr', name: 'Trading' }, { id: 'ai', name: 'AI' }, { id: 'so', name: 'Social' }];
  const tRooms = [
    { id: 'to-do-list', category: 'tr', name: 'To do list', literalName: true }, { id: 'edge', category: 'tr', name: 'Edge' },
    { id: 'to-do-list-2', category: 'ai', name: 'to do list', literalName: true }, { id: 'posts', category: 'so', name: 'Posts' }];
  const isTodo = (room) => tk.isTodoRoom({ category: 'x', ...room });
  assert.deepEqual([{ id: 'to-do-list', name: 'задачи' }, { id: 'x', name: 'To-do', literalName: true },
    { id: 'to-do-list', name: 'Shopping', literalName: true }, { id: 'x', name: 'Задачи', literalName: true, todo: true },
    { id: 'to-do-list', name: 'to-do-list', todo: false }].map(isTodo), [true, true, false, true, false]);
  assert.equal(tk.todoTarget(tRooms, 'edge'), 'to-do-list');
  assert.equal(tk.todoTarget(tRooms, 'to-do-list-2'), 'to-do-list-2');
  assert.equal(tk.todoTarget(tRooms, 'posts'), 'posts', 'with several lists, a section without one keeps its own tasks');
  assert.equal(tk.todoTarget(tRooms.filter(c => c.id !== 'to-do-list-2'), 'posts'), 'to-do-list', 'a single list serves every room');
  const entry = (id, channel, created, body) => ({ id, channel, created, body });
  const groups = tk.taskSections([
    entry('1', 'edge', '2026-12-20', '- [ ] older'), entry('2', 'to-do-list', '2026-12-21', '- [ ] newer\n- [x] ready'),
    entry('3', 'edge', '2026-12-19', '- [ ] first #hot'), entry('4', 'gone', '2026-12-21', '- [ ] lost'),
    entry('5', 'posts', '2026-12-21', 'no tasks')], tRooms, cats, day);
  assert.deepEqual(groups.map(g => [g.id, g.room?.id, g.rows.map(r => r.text)]), [
    ['tr', 'to-do-list', ['first', 'newer', 'ready', 'older']], ['ai', 'to-do-list-2', []], ['so', undefined, []], ['', undefined, ['lost']]]);
  console.log('Task tags, daily reset, lists and sections passed.');

  const checklist = { id: 'm_tour_checklist', body: en.m_tour_checklist, tasks: [{ line: 2, done: false }] };
  const rooms = { categories: [{ id: 'ideas-work', name: en['ideas-work'] }],
    channels: [{ id: 'ideas', name: 'My ideas', description: en.desc_ideas }] };
  for (const lang of ['bg', 'es', 'ru', 'de', 'fr', 'it', 'pt', 'pl']) {
    assert.deepEqual(Object.keys(catalog[lang]).sort(), Object.keys(en).sort(), lang + ' starter texts');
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

  const { emptyItem, readItems, writeItems, scheduleRows, dayBlocks, toTime, toMinutes } = load('lib/calendar.ts');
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

  const slot = (start, end = '') => ({ ...emptyItem, kind: 'event', title: start, start, end });
  const shape = list => dayBlocks(list).map(b => [b.index, b.top, b.height, b.column, b.columns]);
  // Notes and all-day items stay out; no end means an hour, and short items stay tall enough to click.
  assert.deepEqual(shape([notes[0], slot(''), slot('09:00'), slot('11:00', '11:10')]), [[2, 540, 60, 0, 1], [3, 660, 30, 0, 1]]);
  // Overlaps share the width, a freed column is used again, and the next group gets the full width.
  assert.deepEqual(shape([slot('09:00', '11:00'), slot('09:30', '10:00'), slot('10:00', '10:30'), slot('11:00')]),
    [[0, 540, 120, 0, 2], [1, 570, 30, 1, 2], [2, 600, 30, 1, 2], [3, 660, 60, 0, 1]]);
  assert.deepEqual(shape([slot('23:50')]), [[0, 1410, 30, 0, 1]]);
  // A note with a time has a place in the schedule, and keeps the time in the file.
  const timedNote = { ...emptyItem, title: 'Idea', body: 'Text', start: '10:22' };
  assert.deepEqual(shape([notes[0], timedNote]), [[1, 622, 60, 0, 1]]);
  assert.deepEqual(readItems(writeItems([timedNote])), [timedNote]);
  assert.equal(toTime(toMinutes('23:30') + 60), '23:59');
  console.log('Day schedule hours, overlaps and late items passed.');

  const clock = load('lib/clock.ts');
  assert.equal(clock.clockIs12(undefined, 'en-US'), true);
  assert.equal(clock.clockIs12('auto', 'bg-BG'), false);
  clock.setClockFormat({ timeFormat: '24' }, 'en-US');
  assert.equal(clock.clockTime('19:44'), '19:44');
  assert.deepEqual(['10:22', '1022', '922', '10', '7:44 pm', '12 am', '24:00', '10:7', '10:75', '13 pm', 'x'].map(x => clock.readClock(x)),
    ['10:22', '10:22', '09:22', '10:00', '19:44', '00:00', null, null, null, null, null]);
  clock.setClockFormat({ timeFormat: '12' }, 'bg-BG');
  assert.deepEqual(['00:05', '12:00', '19:44', ''].map(clock.clockTime), ['12:05 AM', '12:00 PM', '7:44 PM', '']);
  assert.equal(clock.clockHour('08:00'), '8 AM');
  assert.deepEqual([clock.readClock('3:15', '14:00'), clock.readClock('3:15', '09:00'), clock.readClock('15:15', '09:00'),
    clock.readClock('11:22', '12:00'), clock.readClock('9'), clock.readClock('12:30', '10:00')], ['15:15', '03:15', '15:15', '11:22', '09:00', '12:30']);
  assert.equal(clock.clockSummary('+4 · 10:00–13:00 Meeting'), '+4 · 10:00 AM–1:00 PM Meeting');
  assert.equal(clock.clockSummary('Call at 10:00 today'), 'Call at 10:00 today');
  assert.equal(writeItems([timedNote]).focus, '10:22 Idea'); // the file does not follow the setting
  console.log('Clock formats and typed times passed.');

  const dated = (dateFormat, locale, parts, weekStart) => { clock.setClockFormat({ dateFormat, weekStart }, locale); return clock.dateText('2027-01-05', parts); };
  assert.equal(dated('auto', 'en-US'), 'Jan 5, 2027');
  assert.equal(dated('dmy', 'en-US', { weekday: 'long', month: 'long' }), 'Tuesday, 5 January 2027');
  assert.equal(dated('dmy', 'en-US', { year: false }), '5 Jan');
  assert.match(dated(undefined, 'bg-BG', { month: 'long' }), /^5 януари 2027/);
  assert.equal(dated('mdy', 'ru-RU', { month: 'long' }), 'января 5, 2027');
  assert.deepEqual(['DD.MM.YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'].map(f => dated(f, 'de-DE')), ['05.01.2027', '05/01/2027', '01/05/2027', '2027-01-05']);
  assert.equal(clock.dateText('not a date'), 'not a date');
  const sunday = new Date(2027, 0, 3), monday = new Date(2027, 0, 4);
  assert.deepEqual([clock.weekPosition(monday), clock.weekPosition(sunday), clock.weekOrder()[0]], [0, 6, 0]);
  dated('auto', 'en-US', {}, 'sunday');
  assert.deepEqual([clock.weekPosition(monday), clock.weekPosition(sunday), clock.weekOrder()[0]], [1, 0, 6]);
  console.log('Date formats and the first day of the week passed.');

  global.window = { SpeechRecognition: class {} };
  const { resolveVoiceEngine, limitLocalRecording, addSpoken } = load('lib/voice.ts');
  // The microphone beside a field adds to what is written, at the cursor or at the end.
  assert.equal(addSpoken('', ' Buy milk.\n', true).text, 'Buy milk');
  assert.equal(addSpoken('Buy', 'milk.\nAnd bread', true).text, 'Buy milk. And bread');
  assert.equal(addSpoken('', 'Wait...', true).text, 'Wait...');
  assert.equal(addSpoken('One.', 'Two.').text, 'One. Two.');
  assert.equal(addSpoken('One\n', 'Two').text, 'One\nTwo');
  assert.deepEqual(addSpoken('red car', 'fast', false, [4, 4]), { text: 'red fast car', cursor: 8 });
  assert.deepEqual(addSpoken('a bad, day', 'good', false, [2, 5]), { text: 'a good, day', cursor: 6 });
  const { liveSpot, placeLive } = load('lib/liveSpeech.ts', { '../api': {}, './voice': { addSpoken } });
  let live = placeLive('Note:', liveSpot('Note:'), '', 'Four score');
  assert.equal(live.value, 'Note: Four score');
  live = placeLive(live.value, live, '', 'Fourscore and seven');
  assert.equal(live.value, 'Note: Fourscore and seven');
  live = placeLive(live.value, live, 'Fourscore and seven years ago.', 'We are');
  assert.equal(live.value, 'Note: Fourscore and seven years ago. We are');
  // Words changed by hand while speaking stay, and nothing is written twice.
  live = placeLive('My note: Fourscore and seven years ago. We are', live, '', 'We are met');
  assert.equal(live.value, 'My note: Fourscore and seven years ago. We are met');
  live = placeLive('My note: Eighty-seven years ago. We are met', live, 'We are met here.', '');
  assert.equal(live.value, 'My note: Eighty-seven years ago. We are met here.');
  live = placeLive(live.value + ' Typed', live, '', 'spoken');
  assert.equal(live.value, 'My note: Eighty-seven years ago. We are met here. Typed spoken');
  live = placeLive('My note', live, '', 'again');
  assert.equal(live.value, 'My note again');
  live = placeLive('red car', liveSpot('red car', 4), 'very', 'fast');
  assert.equal(live.value, 'red very fast car');
  assert.equal(placeLive(live.value, live, '', '').value.replace(/ +/g, ' '), 'red very car');
  console.log('Live text placement passed.');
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
  const sync = load('lib/sync.ts', { '../api': { ApiError: class extends Error {} } });
  assert.equal(sync.isNetworkError(new DOMException('Timed out', 'TimeoutError')), true);
  assert.throws(() => sync.recoveryDownload());
  storage.set('atrium.syncQueue', JSON.stringify([{ localId: 'offline-1', queuedAt: '2026-01-02T03:04:05', payload: { body: 'two' } }]));
  const download = sync.recoveryDownload();
  assert.equal(download.data.format, 'verriera-notes-share');
  assert.equal(download.data.includes.memos[0].body, 'two');
  assert.equal(download.data.includes.memos[0].id, 'offline-1');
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
  assert.equal(sync.recoveryDownload().data.raw, 'broken');
  storage.set('atrium.syncQueue', original);
  localStorage.setItem = () => { throw new Error('quota'); };
  console.log('Voice selection, offline queue and quota checks passed.');

  const { activeViews, startupView } = load('types.ts');
  assert.deepEqual(activeViews, ['home', 'docs', 'stream', 'brain', 'canvas', 'calendar']);
  for (const startupScreen of activeViews) assert.equal(startupView({ startupScreen }), startupScreen);
  assert.equal(startupView({}), 'home');
  assert.equal(startupView({ startupScreen: 'unknown' }), 'home');
  const appearance = load('lib/appearance.ts', { react: {} });
  const legacyRoom = { name: 'youtube-library-shorts', id: 'youtube-library-shorts', description: '' };
  const roomNames = starter.starterRooms('en', { categories: [], channels: [
    legacyRoom, { ...legacyRoom, name: 'Hand-picked clips', literalName: true }
  ] }).channels;
  assert.equal(roomNames[0].name, 'youtube library shorts');
  assert.equal(roomNames[0].id, legacyRoom.id);
  assert.equal(roomNames[1].name, 'Hand-picked clips');
  const schedule = { ...appearance.defaults, scheduled: true, theme: 'Nord' };
  const at = (hours, minutes, patch = {}) => appearance.themeAt({ ...schedule, ...patch }, new Date(2026, 1, 1, hours, minutes));
  assert.equal(at(6, 59), 'Dark');
  assert.equal(at(7, 0), 'Light');
  assert.equal(at(18, 59), 'Light');
  assert.equal(at(19, 0), 'Dark');
  assert.equal(at(0, 0, { dayStart: '22:00', nightStart: '05:00' }), 'Light');
  assert.equal(at(9, 0, { dayStart: '19:00' }), 'Nord');
  assert.equal(at(9, 0, { scheduled: false }), 'Nord');
  assert.equal(Object.keys(appearance.themes).length, 10);
  assert.deepEqual(appearance.readAppearance(), appearance.defaults);
  storage.set('verriera.appearance.v1', JSON.stringify({
    theme: 'Nord', paper: 'Letter', landscape: true, zoom: 900, font: 'constructor', margin: -1,
  }));
  assert.deepEqual(appearance.readAppearance(), {
    ...appearance.defaults, theme: 'Nord', paper: 'Letter', landscape: true, zoom: 175, margin: 5,
  });
  // The logo and name options were removed; older saved values are ignored.
  storage.set('verriera.appearance.v1', JSON.stringify({
    sidebarName: 'My library', showSidebarLogo: false, showSidebarName: false,
  }));
  assert.deepEqual(appearance.readAppearance(), appearance.defaults);
  storage.set('verriera.appearance.v1', 'broken');
  assert.deepEqual(appearance.readAppearance(), appearance.defaults);
  console.log('Appearance preferences and recovery passed.');

  // Every language has every text, with the same {placeholders} as English.
  const locales = Object.fromEntries(['fr', 'it', 'pl', 'pt'].map(code => ['./locales/' + code, load(`lib/locales/${code}.ts`)]));
  const i18n = load('lib/i18n.ts', locales);
  const english = locales['./locales/fr'].FR;
  const marks = text => (text.match(/\{\w+\}/g) || []).sort().join();
  assert.equal(i18n.UI_LANGUAGES.length, 9);
  for (const { code, locale } of i18n.UI_LANGUAGES) {
    assert.equal(new Intl.Locale(locale).language, code);
    assert.equal(i18n.weekdaysShort(code).length, 7);
    assert.equal(i18n.weekdaysNarrow(code).length, 7);
    for (const key of Object.keys(english)) {
      assert.ok(i18n.t(code, key).trim(), code + ' ' + key);
      assert.equal(marks(i18n.t(code, key)), marks(i18n.t('en', key)), code + ' ' + key);
    }
  }
  console.log('Interface languages are complete.');

  // An entry with an empty checkbox once froze its room: every line must be drawn and counted.
  const view = require('../app/node_modules/esbuild').buildSync({
    stdin: { resolveDir: path.join(__dirname, '../app'), loader: 'tsx', contents: `
      import { createElement } from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { MarkdownView } from './src/components/MarkdownView';
      export const draw = text => renderToStaticMarkup(createElement(MarkdownView, { text }));` },
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
  }).outputFiles[0].text;
  const drawn = { exports: {} };
  new Function('module', 'exports', 'require', view)(drawn, drawn.exports, require);
  const { draw } = drawn.exports;
  assert.equal((draw('- a\n- [ ]\n- [x] b').match(/type="checkbox"/g) || []).length, 2);
  assert.match(draw('- [x]done'), /\[x\]done/);
  assert.deepEqual(load('lib/tasks.ts').parseTasks('- [ ]', '2026-12-24').map(x => [x.text, x.done]), [['', false]]);
  assert.match(draw('[wiki](https://example.org/A_(b))'), /href="https:\/\/example\.org\/A_\(b\)"[^>]*>wiki<\/a>/);
  assert.match(draw('![p](/api/attachments/p.png)'), /<img[^>]+src="\/api\/attachments\/p\.png"/);
  assert.doesNotMatch(draw('![p](https://example.org/p.png) [x](javascript:alert(1))'), /<img|href="javascript/, 'reading an entry contacts no other site');
  console.log('Entries draw empty checkboxes, links and pictures.');

  // Read aloud picks a voice for the letters of the text, then for its known language.
  const { speechLanguage } = load('lib/tts.ts', { react: {} });
  assert.equal(speechLanguage('Guten Tag', [null, 'de']), 'de');
  assert.equal(speechLanguage('Hello', ['bg']), 'en');
  assert.equal(speechLanguage('Добър ден', ['en', 'bg']), 'bg');
  assert.equal(speechLanguage('Привет, это я', ['bg']), 'ru');

  // Docs: links with brackets in the address, and numbers that are not a list (also as older docs wrote them).
  const md = load('lib/docMarkdown.ts', { './spelling': load('lib/spelling.ts') });
  assert.match(md.markdownToHtml('[w](https://example.org/A_(b)) end'), /href="https:\/\/example\.org\/A_\(b\)">w<\/a> end/);
  for (const text of ['1\\. one', '\\1. one']) assert.equal(md.markdownToHtml(text), '<p>1. one</p>');
  assert.match(md.markdownToHtml('````\na\n```\nb\n````'), /a\n```\nb/);
  // A picture, code or escape written inside an address stays text there and never adds attributes.
  for (const text of ['[[![a](https:/onmouseover=alert(1)//)]]', '[t](https://a/![b](https:/onmouseover=alert(1)//))',
    '![![x](https:/onerror=alert(1)//)](https://a/b)', '[t](https://a/`onclick=alert(1)//`)', '[t](https://a/\u00000\u0000`onclick=x`)',
    '[t](https://a/[^onclick=x])']) {
    const html = md.markdownToHtml(text, new Map([['onclick=x', 'note']]));
    const bare = html.replace(/"[^"]*"/g, '""').match(/<[^>]*>/g).join('');
    assert.doesNotMatch(bare, /\bon\w+=|<[^>]*</, text + ' → ' + html);
    assert.equal((html.match(/"/g) || []).length % 2, 0, html);
  }
  assert.match(md.markdownToHtml('[a](https://x/a\\_b) ![c\\_d](https://x/e\\_f)'), /href="https:\/\/x\/a_b".*src="https:\/\/x\/e_f" alt="c_d"/);
  assert.match(md.markdownToHtml('>'.repeat(50000) + ' deep'), /<p>deep<\/p>/);

  // Text made to be slow (an imported doc can hold it) must not freeze the page. Real text reads as before.
  for (const [text, html] of [['## Title ##', '<h2>Title</h2>'], ['# C#', '<h1>C</h1>'], ['# #', '<h1></h1>'], ['#no', '<p>#no</p>'],
    ['`` a`b ``', '<p><code>a`b</code></p>'], ['```a``', '<p>```a``</p>']]) assert.equal(md.markdownToHtml(text), html);
  const slowStart = performance.now();
  for (const piece of ['[[', '![', '[x', '[^', '[a](', '[[a|', '`', ' ', 'a ', '**a ', '__a ', '<u>', '||a ']) {
    const text = '# a' + piece.repeat(60000 / piece.length) + 'x';
    md.markdownToHtml(text);
    md.splitFootnotes(text + '\n\n[^a]: note');
    load('lib/tasks.ts').plainText(text);
    load('lib/offlineStore.ts', { './tasks': load('lib/tasks.ts') }).extractWikilinksLocal(text);
  }
  assert.ok(performance.now() - slowStart < 20000, 'slow text took ' + (performance.now() - slowStart) + ' ms');
  assert.deepEqual(load('lib/offlineStore.ts', { './tasks': load('lib/tasks.ts') })
    .extractWikilinksLocal('[[a]] [[b|x]] [[c#d]] [[|no]] [[]] [[e] [[f]] [[[g]] [[A]] [[h'), ['a', 'b', 'c', 'f', '[g']);

  // The browser puts a list made from headings inside a heading. The list must be saved, with each item apart.
  const realDom = { Node: global.Node, HTMLElement: global.HTMLElement, HTMLSpanElement: global.HTMLSpanElement, Text: global.Text };
  try {
    global.Node = class { static TEXT_NODE = 3; childNodes = []; };
    global.Text = class extends global.Node { nodeType = 3; constructor(text) { super(); this.textContent = text; } };
    global.HTMLElement = class extends global.Node {
      nodeType = 1; dataset = {}; style = {}; classList = { contains: () => false };
      constructor(tag, ...children) { super(); this.tagName = tag; this.childNodes = children; }
      getAttribute() { return null; }
      querySelector(tags) {
        const wanted = tags.toUpperCase().split(/,\s*/);
        const inside = this.childNodes.filter((n) => n.tagName);
        return inside.find((n) => wanted.includes(n.tagName)) || inside.map((n) => n.querySelector(tags)).find(Boolean) || null;
      }
    };
    global.HTMLSpanElement = class extends global.HTMLElement {};
    const el = (tag, ...children) => new global.HTMLElement(tag, ...children.map((c) => (typeof c === 'string' ? new global.Text(c) : c)));
    assert.equal(md.htmlToMarkdown(el('DIV', el('H2', el('UL', el('LI', 'One'), el('LI', 'Two'))), el('H2', 'Plain'))), '- One\n- Two\n\n## Plain\n');
    assert.equal(md.htmlToMarkdown(el('DIV', el('H1', el('OL', el('LI', 'One'))))), '1. One\n');
  } finally { Object.assign(global, realDom); }

  // Footnotes: texts leave the doc for the editor and come back in the order they are used.
  const footnotes = load('lib/docMarkdown.ts', { './spelling': load('lib/spelling.ts') });
  const noteDoc = 'One[^b] two[^a].\n\n[^a]: First *note*\n    second line\n[^b]: Other\n[^lost]: Nothing points here\n';
  const split = footnotes.splitFootnotes(noteDoc);
  assert.deepEqual([...split.notes], [['a', 'First *note*\nsecond line'], ['b', 'Other']]);
  assert.match(split.body, /^One\[\^b\] two\[\^a\]\./);
  assert.match(split.body, /\[\^lost\]: Nothing points here/);
  const joined = footnotes.joinFootnotes(split.body, split.notes);
  assert.ok(joined.indexOf('[^b]: Other') < joined.indexOf('[^a]: First'));
  assert.deepEqual(new Map(footnotes.splitFootnotes(joined).notes), split.notes);
  const fenced = '```\n[^1]: code\n```\nText[^1]\n';
  assert.equal(footnotes.splitFootnotes(fenced).notes.size, 0);
  assert.equal(footnotes.joinFootnotes('No notes', new Map([['1', 'x']])), 'No notes');
  console.log('Footnotes keep their texts and order.');

  // A page margin without a box of its own gets the browser's date, title or address when printed.
  const { printNumbersCss, readDocPrefs, DOC_FONTS } = load('lib/docPages.ts');
  const styles = fs.readFileSync(path.join(sourceDir, 'styles.css'), 'utf8');
  assert.match(styles, /@page \{\s*margin: 18mm;\s*@top-center \{ content: ''; \}\s*@bottom-center \{ content: ''; \}\s*\}/);
  assert.match(printNumbersCss({ numbers: 'bottom-center', total: false, first: false }), /@page :first \{ @bottom-center \{ content: ''; \} \}/);
  console.log('Printed pages have no browser header or footer.');

  const realStorage = global.localStorage;
  const look = saved => {
    global.localStorage = { getItem: key => (key === 'atrium.docsPage' ? JSON.stringify(saved) : null) };
    const { font, size } = readDocPrefs();
    global.localStorage = realStorage;
    return [font, size];
  };
  assert.deepEqual([{}, { size: 'small', font: 'serif' }, { size: 'large' }, { size: 16, font: 'Verdana' }, { size: 500, font: 'Wingdings' }].map(look),
    [['sans', 11], ['serif', 10], ['sans', 13], ['Verdana', 16], ['sans', 11]]);
  const word = fs.readFileSync(path.join(__dirname, '..', 'verriera_notes', 'docx_io.py'), 'utf8').match(/^_FONTS = .*$/m)[0];
  for (const font of Object.keys(DOC_FONTS)) assert.ok(word.includes(`"${font}"`), font + ' is in the Word list');
  console.log('Fonts and text sizes of docs passed.');

  // Tags in any alphabet are found, shown and suggested whole.
  const token = /const tokenRe =\s*(\/.*\/gu);/.exec(fs.readFileSync(path.join(sourceDir, 'components/MarkdownView.tsx'), 'utf8'))[1];
  const tokens = text => text.match(new Function('return ' + token)()) || [];
  assert.deepEqual(tokens('w #do-uporządkowania, #à-trier #идеи #ok a#no é#no'), ['#do-uporządkowania', '#à-trier', '#идеи', '#ok']);
  console.log('Tags with accented letters passed.');

  const languages = load('lib/languages.ts', { './i18n': i18n });
  assert.equal(languages.englishOnlyConflict('base.en', 'es'), true);
  assert.equal(languages.englishOnlyConflict('base.en', 'auto'), false);
  assert.equal(languages.englishOnlyConflict('base.en', 'en'), false);
  assert.equal(languages.englishOnlyConflict('base', 'es'), false);
  assert.equal(languages.englishOnlyConflict(undefined, 'es'), false);
  assert.match(languages.englishOnlyConflictMessage('small.en', 'bg'), /^Моделът small\.en /);
  assert.equal(languages.externalLanguageCode('jw'), 'jv');
  const quick = languages.quickLanguages('ja', 'bg');
  assert.equal(quick[0], 'auto');
  assert.equal(new Set(quick).size, quick.length);
  for (const code of ['bg', 'en', 'fr', 'ja']) assert.ok(quick.includes(code));
  console.log('English-only model guard and language codes passed.');

  // Minimal in-memory IndexedDB stub to test offlineStore.ts and syncEngine.ts end-to-end.
  function makeMockIndexedDB() {
    const dbs = new Map();
    let failQuota = false;
    const makeReq = (resultFn) => {
      const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      queueMicrotask(() => {
        try {
          req.result = resultFn();
          req.onsuccess?.({ target: req });
        } catch (err) {
          req.error = err;
          req.onerror?.({ target: req });
        }
      });
      return req;
    };
    const keyOf = (storeMeta, val, key) => {
      if (key !== undefined) return JSON.stringify(key);
      if (Array.isArray(storeMeta.keyPath)) return JSON.stringify(storeMeta.keyPath.map(k => val[k]));
      if (typeof storeMeta.keyPath === 'string') return JSON.stringify(val[storeMeta.keyPath]);
      return JSON.stringify(key);
    };
    const idb = {
      setFailQuota: (v) => { failQuota = v; },
      IDBKeyRange: { bound: (lower, upper) => ({ lower, upper }) },
      open: (name) => {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
        queueMicrotask(() => {
          let meta = dbs.get(name);
          const isNew = !meta;
          if (!meta) { meta = new Map(); dbs.set(name, meta); }
          const db = {
            objectStoreNames: { contains: (s) => meta.has(s) },
            createObjectStore: (s, opts = {}) => { meta.set(s, { keyPath: opts.keyPath, rows: new Map() }); },
            close: () => {},
            transaction: (names, mode) => {
              const tx = { error: null, oncomplete: null, onabort: null, onerror: null };
              let pending = 0;
              let doneScheduled = false;
              const finish = () => {
                if (doneScheduled || pending > 0 || tx.error) return;
                doneScheduled = true;
                setImmediate(() => { if (pending === 0 && !tx.error) tx.oncomplete?.(); else doneScheduled = false; });
              };
              const track = (fn) => {
                pending++;
                const r = makeReq(() => {
                  try { return fn(); }
                  catch (e) { tx.error = e; tx.onerror?.(); tx.onabort?.(); throw e; }
                  finally { pending--; finish(); }
                });
                return r;
              };
              tx.objectStore = (s) => {
                const sm = meta.get(s);
                return {
                  get: (k) => track(() => sm.rows.get(JSON.stringify(k))),
                  getAll: (range) => track(() => {
                    const rows = [...sm.rows.values()];
                    if (!range) return rows;
                    if (typeof range.lower === 'string') {
                      return [...sm.rows].map(([k, v]) => [JSON.parse(k), v])
                        .filter(([k]) => k >= range.lower && k <= range.upper).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v);
                    }
                    return rows.filter(r => r.sessionId === range.lower[0]);
                  }),
                  getAllKeys: () => track(() => [...sm.rows.keys()].map(k => JSON.parse(k))),
                  put: (val, k) => track(() => {
                    if (failQuota) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
                    sm.rows.set(keyOf(sm, val, k), val);
                    return undefined;
                  }),
                  delete: (k) => track(() => { sm.rows.delete(JSON.stringify(k)); return undefined; }),
                  openCursor: (range) => {
                    const r = { result: null, onsuccess: null };
                    pending++;
                    queueMicrotask(() => {
                      const matches = [...sm.rows.entries()].filter(([, v]) => !range || v.sessionId === range.lower[0]);
                      let i = 0;
                      const step = () => {
                        if (i >= matches.length) { r.result = null; r.onsuccess?.(); pending--; finish(); return; }
                        const [mk] = matches[i++];
                        r.result = { delete: () => sm.rows.delete(mk), continue: () => queueMicrotask(step) };
                        r.onsuccess?.();
                      };
                      step();
                    });
                    return r;
                  },
                };
              };
              setImmediate(finish);
              return tx;
            },
          };
          req.result = db;
          if (isNew) req.onupgradeneeded?.({ target: req });
          req.onsuccess?.({ target: req });
        });
        return req;
      },
    };
    return idb;
  }

  const mockIdb = makeMockIndexedDB();
  global.indexedDB = mockIdb;
  global.IDBKeyRange = mockIdb.IDBKeyRange;
  global.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };

  const offlineStore = load('lib/offlineStore.ts', { './tasks': load('lib/tasks.ts') });
  assert.match(offlineStore.localIsoNow(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  assert.match(offlineStore.newLocalId(), /^offline-\d+-[a-z0-9]+$/);
  assert.equal(offlineStore.memoKeyLocal('offline-123-abc'), 'offline_123_abc');
  assert.deepEqual(offlineStore.extractTagsLocal('Idea #bulgaria #test/sub https://x.com/#skip'), ['bulgaria', 'test/sub']);
  assert.deepEqual(offlineStore.extractWikilinksLocal('See [[Project#Sec|alias]] and [[Idea]]'), ['Project', 'Idea']);

  const scopeA = { scopeId: 'remote:v_1:p_1', vaultId: 'v_1', pairingId: 'p_1', isRemote: true, updatedAt: offlineStore.localIsoNow() };
  const scopeA2 = { scopeId: 'remote:v_1:p_2', vaultId: 'v_1', pairingId: 'p_2', isRemote: true, updatedAt: offlineStore.localIsoNow() };
  const scopeB = { scopeId: 'remote:v_2:p_x', vaultId: 'v_2', pairingId: 'p_x', isRemote: true, updatedAt: offlineStore.localIsoNow() };

  // Legacy queue migration into IndexedDB.
  storage.set('atrium.syncQueue', JSON.stringify([{ localId: 'offline-100-leg', queuedAt: '2026-12-20T10:00:00+02:00', payload: { body: 'Legacy text #old', channel: 'inbox' } }]));
  assert.equal(await offlineStore.migrateLegacySyncQueue(scopeA), 1);
  assert.equal(storage.get('atrium.syncQueue'), undefined);

  // Interrupted recording chunk recovery.
  await offlineStore.startRecordingSession({
    sessionId: 'rec-1', ...scopeA, channel: 'inbox', created: '2026-12-20T10:05:00+02:00',
    timezone: 'Europe/Sofia', body: 'With note', attachments: [], mime: 'audio/webm',
    filename: 'voice_rec1.webm', whisperLanguage: 'auto', whisperModel: 'large-v3', whisperMixed: true, startedAt: '2026-12-20T10:05:00+02:00',
  });
  await offlineStore.saveRecordingChunk('rec-1', 0, new Blob(['chunk1'], { type: 'audio/webm' }));
  await offlineStore.saveRecordingChunk('rec-1', 1, new Blob(['chunk2'], { type: 'audio/webm' }));
  const recovered = await offlineStore.recoverInterruptedRecordings();
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].body, 'With note');
  assert.equal(recovered[0].recovered, true);
  assert.equal((await offlineStore.getOfflineAudioBlob(recovered[0].localId)).size, 12);

  // Storage quota failure must reject cleanly without losing existing entries.
  mockIdb.setFailQuota(true);
  await assert.rejects(offlineStore.commitOfflineEntry({ ...recovered[0], localId: 'offline-quota-1' }), /full/i);
  mockIdb.setFailQuota(false);
  assert.equal((await offlineStore.listOfflineEntries(scopeA.scopeId)).length, 2);

  // Vault / pairing isolation & syncEngine tests.
  class TestApiError extends Error {
    constructor(msg, status, needsPair = false, data = undefined) { super(msg); this.status = status; this.needsPair = needsPair; this.data = data; }
  }
  const callsLog = [];
  let mode = 'ok';
  const makeRoom = async (payload) => {
    callsLog.push(['room', payload.id]);
    if (mode === 'net') throw new TypeError('Failed to fetch');
    if (mode === 'tunnel') throw new TestApiError('Bad gateway', 502);
    if (mode === 'refuse' && payload.name === 'Bad') throw new TestApiError('No', 400);
    if (mode === 'broken' && payload.name === 'Bad') throw new TestApiError('Disk', 500, false, { error: 'Disk' });
    if (mode === 'crash' && payload.name === 'Bad') throw new TestApiError('Internal Server Error', 500);
    if (mode === 'rename' && payload.id === 'slow-1') {
      const { key, ...room } = (await offlineStore.listPendingRooms()).find((r) => r.id === 'slow-1');
      await offlineStore.setMeta(key, { key, ...room, payload: { name: 'New name' } });
    }
    return {};
  };
  const mockApi = {
    createCategory: makeRoom,
    createChannel: makeRoom,
    updateCategory: async (id, patch) => { callsLog.push(['room', `${id}=${patch.name}`]); return {}; },
    createMemo: async (payload) => {
      callsLog.push(['memo', payload.id]);
      if (mode === 'auth') throw new TestApiError('Pair required', 401, true);
      if (mode === 'net') throw new TypeError('Failed to fetch');
      return { memo: { id: offlineStore.memoKeyLocal(payload.id), channel: payload.channel, body: payload.body, created: payload.created, updated: payload.created, date: payload.created.slice(0, 10), pinned: false, kind: 'text', attachments: [], tags: [], links: [], tasks: [], urls: [], path: '' }, stats: {} };
    },
    createVoiceMemo: async (fd) => {
      callsLog.push(['voice', fd.get('id')]);
      if (mode === 'auth') throw new TestApiError('Pair required', 401, true);
      return { memo: { id: offlineStore.memoKeyLocal(fd.get('id')), channel: fd.get('channel'), body: fd.get('body'), audio: '/api/attachments/v.webm', transcriptStatus: 'queued', created: fd.get('created'), updated: fd.get('created'), date: String(fd.get('created')).slice(0, 10), pinned: false, kind: 'voice', attachments: [], tags: [], links: [], tasks: [], urls: [], path: '' }, stats: {} };
    },
    updateMemo: async (id, patch) => {
      callsLog.push(['patch', id]);
      if (mode === 'conflict') throw new TestApiError('Changed on PC', 409, false, { conflict: true, current: { id, body: 'PC version' } });
      return { memo: { id, body: patch.body }, stats: {} };
    },
    deleteMemo: async (id) => {
      callsLog.push(['delete', id]);
      throw new TestApiError('Missing', 404);
    },
  };
  const syncEngine = load('lib/syncEngine.ts', {
    '../api': { api: mockApi, ApiError: TestApiError },
    './offlineStore': offlineStore,
    './sync': sync,
  });
  assert.equal(syncEngine.isScopeTrusted(scopeA, scopeA), true);
  assert.equal(syncEngine.isScopeTrusted(scopeA, scopeA2), false);
  assert.equal(syncEngine.isScopeTrusted(scopeA, scopeB), false);

  // Entries under scopeA must NEVER be sent to scopeB or scopeA2.
  const qRes = await syncEngine.flushOfflineQueue({ scope: scopeB, force: true });
  assert.equal(qRes.pushed, 0);
  assert.equal(qRes.quarantined, 2);
  assert.equal(callsLog.length, 0);

  // 401 stops sync immediately without dropping items.
  mode = 'auth';
  const aRes = await syncEngine.flushOfflineQueue({ scope: scopeA, force: true });
  assert.equal(aRes.needsPair, true);
  assert.equal(aRes.remaining, 2);

  // Normal online flush uploads text + voice memo and clears blobs after ack.
  mode = 'ok';
  const okRes = await syncEngine.flushOfflineQueue({ scope: scopeA, force: true });
  assert.equal(okRes.pushed, 2);
  assert.equal(okRes.remaining, 0);
  assert.equal(await offlineStore.getOfflineAudioBlob(recovered[0].localId), null);

  // The same deletion batch can include local audio and a memo which synced during Undo.
  const localClip = { ...recovered[0], localId: 'offline-123-clip' };
  await offlineStore.commitOfflineEntry(localClip, new Blob(['voice']));
  await syncEngine.queueStreamDeletes(scopeA, [localClip.localId, 'offline-124-synced']);
  assert.equal(await offlineStore.getOfflineAudioBlob(localClip.localId), null);
  assert.equal((await offlineStore.listOfflineEntries(scopeA.scopeId)).length, 0);
  const deletes = await offlineStore.listPendingEdits(scopeA.scopeId);
  assert.deepEqual(deletes.map(e => [e.memoId, e.op]), [['offline_124_synced', 'delete']]);
  await offlineStore.removePendingEdit(deletes[0].editId);
  // On its way to the PC for the first time: the PC may have it already, so the deletion goes there too.
  await offlineStore.commitOfflineEntry({ ...recovered[0], localId: 'offline-125-sending', syncState: 'syncing', retryCount: 0 });
  await syncEngine.queueStreamDeletes(scopeA, ['offline-125-sending']);
  const [leaving, ...others] = await offlineStore.listPendingEdits(scopeA.scopeId);
  assert.deepEqual([leaving.memoId, leaving.op, others.length], ['offline_125_sending', 'delete', 0]);
  await offlineStore.removePendingEdit(leaving.editId);

  // Tombstone deletion + 404 idempotency + 409 edit conflict preservation.
  await offlineStore.putPendingEdit({ editId: 'memo:m_gone', ...scopeA, memoId: 'm_gone', op: 'delete', retryCount: 0, nextRetryAt: 0, createdAt: '', updatedAt: '' });
  await offlineStore.putPendingEdit({ editId: 'memo:m_conf', ...scopeA, memoId: 'm_conf', op: 'patch', patch: { body: 'Phone edit' }, baseUpdated: 't1', retryCount: 0, nextRetryAt: 0, createdAt: '', updatedAt: '' });
  // Before flush, m_gone is hidden by its local tombstone so pulls cannot resurrect it.
  const preMerged = syncEngine.mergeServerAndLocalMemos(
    [{ id: 'm_gone', body: 'Gone', created: '2026-12-20T09:00:00+02:00' }, { id: 'm_conf', body: 'PC version', created: '2026-12-20T09:01:00+02:00' }],
    [], await offlineStore.listPendingEdits(scopeA.scopeId), scopeA.scopeId, new Map()
  );
  assert.equal(preMerged.length, 1);
  assert.equal(preMerged[0].id, 'm_conf');
  mode = 'conflict';
  const edRes = await syncEngine.flushOfflineQueue({ scope: scopeA, force: true });
  // 404 delete completed idempotently and cleared the tombstone; 409 edit stayed conflicted.
  assert.equal(edRes.conflicts, 1);
  assert.equal(edRes.remaining, 1);
  const merged = syncEngine.mergeServerAndLocalMemos(
    [{ id: 'm_conf', body: 'PC version', created: '2026-12-20T09:01:00+02:00' }],
    [{ ...recovered[0], localId: 'offline-dup-1' }],
    await offlineStore.listPendingEdits(scopeA.scopeId),
    scopeA.scopeId,
    new Map()
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].body, 'Phone edit');
  assert.equal(merged[0].syncState, 'conflict');
  assert.equal(merged[0].conflictServer.body, 'PC version');
  // Deduplicate offline-dup-1 when server copy offline_dup_1 arrives.
  const deduped = syncEngine.mergeServerAndLocalMemos(
    [{ id: 'offline_dup_1', body: 'Server copy', created: '2026-12-20T10:05:00+02:00' }],
    [{ ...recovered[0], localId: 'offline-dup-1' }],
    [],
    scopeA.scopeId,
    new Map()
  );
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].id, 'offline_dup_1');

  // Safe rebind only allowed for same vaultId.
  await offlineStore.commitOfflineEntry({ ...recovered[0], localId: 'offline-rebind-1', syncState: 'quarantined' });
  await assert.rejects(offlineStore.rebindScopeEntries('v_1', scopeB), /different vault/i);
  assert.equal(await offlineStore.rebindScopeEntries('v_1', scopeA2), 2);
  console.log('IndexedDB offline store, recovery, isolation, conflicts and sync engine passed.');

  // Typing again while the previous version is on its way to the PC must not lose the newer text.
  for (const e of await offlineStore.listOfflineEntries()) await offlineStore.removeOfflineEntry(e.localId);
  for (const e of await offlineStore.listPendingEdits()) await offlineStore.removePendingEdit(e.editId);
  const until = async (ready) => { while (!ready()) await new Promise(r => setTimeout(r, 2)); };
  const edit = { editId: 'memo:m1', ...scopeA, memoId: 'm1', op: 'patch', baseUpdated: 'v0', retryCount: 0, nextRetryAt: 0, createdAt: '', updatedAt: '' };
  const patches = [];
  let finishSend;
  mockApi.updateMemo = async (id, patch) => {
    patches.push([patch.body, patch.expectedUpdated]);
    if (patches.length === 1) await new Promise(r => { finishSend = r; });
    return { memo: { id, body: patch.body, contentUpdated: 'v' + patches.length }, stats: {} };
  };
  await offlineStore.putPendingEdit({ ...edit, patch: { body: 'one' } });
  const firstPass = syncEngine.flushOfflineQueue({ scope: scopeA, force: true });
  await until(() => finishSend);
  await offlineStore.putPendingEdit({ ...edit, patch: { body: 'one two' } });
  const secondPass = syncEngine.flushOfflineQueue({ scope: scopeA, force: true });
  finishSend();
  await firstPass;
  assert.equal((await secondPass).remaining, 0);
  assert.deepEqual(patches, [['one', 'v0'], ['one two', 'v1']]);
  // An edit built on the version from before our own save is not someone else's change.
  await offlineStore.putPendingEdit({ ...edit, patch: { body: 'one two three' } });
  await syncEngine.flushOfflineQueue({ scope: scopeA, force: true });
  assert.deepEqual(patches[2], ['one two three', 'v2']);

  // A failed send keeps the newer text too.
  finishSend = undefined;
  mockApi.updateMemo = async () => { await new Promise(r => { finishSend = r; }); throw new TypeError('Failed to fetch'); };
  await offlineStore.putPendingEdit({ ...edit, patch: { body: 'old' } });
  const failing = syncEngine.flushOfflineQueue({ scope: scopeA, force: true });
  await until(() => finishSend);
  await offlineStore.putPendingEdit({ ...edit, patch: { body: 'new' } });
  finishSend();
  await failing;
  assert.equal((await offlineStore.listPendingEdits())[0].patch.body, 'new');
  await offlineStore.removePendingEdit('memo:m1');

  // The same for a new entry corrected while it uploads: the correction follows as an edit.
  finishSend = undefined;
  mockApi.createMemo = async (p) => {
    await new Promise(r => { finishSend = r; });
    return { memo: { id: offlineStore.memoKeyLocal(p.id), body: p.body, contentUpdated: 'c1' }, stats: {} };
  };
  const followUp = [];
  mockApi.updateMemo = async (id, p) => { followUp.push([id, p.body, p.expectedUpdated]); return { memo: { id, body: p.body }, stats: {} }; };
  await offlineStore.commitOfflineEntry({ ...recovered[0], ...scopeA, localId: 'offline-9-new', hasAudio: false, kind: 'text', body: 'draft', syncState: 'waiting', nextRetryAt: 0 });
  const upload = syncEngine.flushOfflineQueue({ scope: scopeA, force: true });
  await until(() => finishSend);
  await offlineStore.updateOfflineEntry('offline-9-new', { body: 'draft, corrected' });
  finishSend();
  assert.equal((await upload).remaining, 0);
  assert.deepEqual(followUp, [['offline_9_new', 'draft, corrected', 'c1']]);
  console.log('Edits made during a sync are kept passed.');
  if (typeof syncEngine.closeSyncTabChannel === 'function') syncEngine.closeSyncTabChannel();

  // A stand-in for the PC with the same version rules as save_note and save_canvas.
  const makePc = (stored) => {
    const pc = { stored: { ...stored, updated: 'v0' }, count: 0, sent: [], lose: '' };
    pc.write = (data) => { pc.stored = { ...pc.stored, ...data, updated: 'v' + ++pc.count }; return pc.stored; };
    pc.save = async (id, { expectedUpdated, updated, ...data }) => {
      pc.sent.push(expectedUpdated);
      if (pc.lose === 'request') throw new TypeError('Failed to fetch');
      const plain = ({ viewport, updated: _, ...rest }) => JSON.stringify(Object.entries(rest).sort());
      if (plain({ ...pc.stored, ...data }) !== plain(pc.stored)) {
        if (expectedUpdated && expectedUpdated !== pc.stored.updated) {
          throw new TestApiError('Changed', 409, false, { conflict: true, current: pc.stored });
        }
        pc.write(data);
      }
      if (pc.lose === 'reply') throw new TypeError('Failed to fetch');
      return pc.stored;
    };
    return pc;
  };

  // Notes: a stale save returns the other version; a lost reply is recognised as our own save.
  const noteSaves = load('lib/noteSaves.ts');
  const note0 = { id: 'n1', title: 'Plan', body: 'Start', channel: 'ideas', updated: 'v0' };
  let pc = makePc(note0);
  const saveNote = async (id, payload) => ({ note: await pc.save(id, payload) });
  let base = noteSaves.noteBase(note0);
  const text = (body, title = 'Plan') => ({ title, body, channel: 'ideas' });
  pc.write({ body: 'PC text' });
  const stale = await noteSaves.saveNoteEdit(base, text('Phone text'), saveNote);
  assert.equal(stale.conflict.body, 'PC text');
  assert.equal(pc.stored.body, 'PC text');
  assert.equal((await noteSaves.saveNoteEdit({ ...base, updated: stale.conflict.updated }, text('Phone text'), saveNote)).note.body, 'Phone text');
  pc = makePc(note0);
  base = noteSaves.noteBase(note0);
  pc.lose = 'reply';
  await assert.rejects(noteSaves.saveNoteEdit(base, text('One'), saveNote), /fetch/);
  pc.lose = '';
  assert.equal((await noteSaves.saveNoteEdit(base, text('One two'), saveNote)).note.body, 'One two');
  // A starter guide shown translated keeps its stored title when only the text changed.
  pc = makePc(note0);
  base = noteSaves.noteBase(note0, { title: 'План', body: 'Начало' });
  assert.equal((await noteSaves.saveNoteEdit(base, text('Ново', 'План'), saveNote)).note.title, 'Plan');

  // Copied canvas shapes: new ids, arrows that follow them, and nothing unknown from text written elsewhere.
  const canvasShapes = load('lib/canvasShapes.ts');
  for (const c of ['#fff', '#e5a94c80', 'transparent', 'rgba(24,28,38,0.95)', 'hsl(10 20% 30% / 0.5)']) assert.equal(canvasShapes.safeColour(c), c);
  for (const c of ['url(https://a.example/x)', 'red, url(//a.example)', "image-set('x' 1x)", 'var(--x)', '', 5, null]) assert.equal(canvasShapes.safeColour(c), undefined);
  // A frame is drawn behind the rest, so a click finds it last, whenever it was made.
  assert.deepEqual(canvasShapes.frontFirst([{ id: 'f1', type: 'frame' }, { id: 'r1', type: 'rect' }, { id: 'r2', type: 'rect' }, { id: 'f2', type: 'frame' }])
    .map((n) => n.id), ['r2', 'r1', 'f2', 'f1']);
  // The title of a copied canvas, and a link that still has the title from before a rename.
  assert.equal(canvasShapes.nextTitle('Plan', ['Plan']), 'Plan (2)');
  assert.equal(canvasShapes.nextTitle('Plan (2)', ['Plan', 'plan (2)']), 'Plan (3)');
  assert.equal(canvasShapes.nextTitle('Report (2026)', []), 'Report (2026) (2)');
  assert.equal(canvasShapes.byFirstTitle([{ id: 'my-plan' }], 'My Plan!').id, 'my-plan');
  assert.equal(canvasShapes.byFirstTitle([{ id: 'my-plan' }], '!'), undefined);
  const shapes = load('lib/canvasClipboard.ts', { './canvasShapes': canvasShapes });
  const boardShapes = [
    { id: 'a', type: 'rect', x: 0, y: 0, w: 100, h: 50, text: 'One', fill: 'rgba(24,28,38,0.95)', dashed: true },
    { id: 'b', type: 'ellipse', x: 200, y: 0, w: 100, h: 50, text: 'Two', stroke: '#e5a94c' },
    { id: 'e', type: 'arrow', x: 100, y: 25, x2: 200, y2: 25, fromId: 'a', toId: 'b' },
    { id: 'lost', type: 'line', x: 1, y: 2, x2: 3, y2: 4, fromId: 'a', toId: 'not-copied' },
    { id: 'p', type: 'pen', x: 5, y: 5, pts: [[5, 5], [9, 9]], strokeWidth: 3 },
  ];
  const plain = (nodes) => JSON.parse(JSON.stringify(nodes));
  const pastedShapes = plain(shapes.shapesFromText(shapes.shapesToText(boardShapes), 'n'));
  assert.deepEqual(pastedShapes, [
    { ...boardShapes[0], id: 'n_0' }, { ...boardShapes[1], id: 'n_1' },
    { ...boardShapes[2], id: 'n_2', fromId: 'n_0', toId: 'n_1' },
    { id: 'n_3', type: 'line', x: 1, y: 2, x2: 3, y2: 4, fromId: 'n_0' }, { ...boardShapes[4], id: 'n_4' }]);
  const fromAi = 'Here it is:\n```json\n{"nodes":[{"type":"text","x":1,"y":2,"text":"Hi"}]}\n```\nEnjoy';
  assert.deepEqual(plain(shapes.shapesFromText(fromAi, 'n')), [{ id: 'n_0', type: 'text', x: 1, y: 2, text: 'Hi' }]);
  assert.deepEqual(plain(shapes.shapesFromText(JSON.stringify({ nodes: [null, 7, { type: 'script' }, { type: 'pen', pts: 'x' },
    { type: 'rect', x: 'left', y: 1e99, w: -5, text: {}, fill: 'url(https://a.example/x)', imageUrl: 'https://a.example/x', onclick: 'x' }] }), 'n')),
  [{ id: 'n_0', type: 'rect', x: 0, y: 1e6, w: 10 }]);
  for (const text of ['', 'hello', '{broken}', '{}', '{"nodes":[]}', '{"nodes":5}', 'null']) assert.equal(shapes.shapesFromText(text, 'n'), null);
  const styled = { id: 'n_0', type: 'text', x: 0, y: 0, w: 90, h: 30, text: 'Hi', font: 'Arial', bold: false, italic: true, underline: true,
    align: 'left', letterSpacing: 0.1, wordSpacing: 0.5, lineHeight: 2, textColor: '#112233' };
  assert.deepEqual(plain(shapes.shapesFromText(shapes.shapesToText([styled]), 'n')), [styled]);
  const canvasText = load('lib/canvasText.ts', { './docPages': load('lib/docPages.ts') });
  const looks = (n) => { const s = canvasText.canvasTextStyle(n); return [s.fontWeight, s.fontStyle, s.textAlign, s.letterSpacing, s.lineHeight]; };
  // Text from before there was formatting looks as it did.
  assert.deepEqual(looks({ type: 'text' }), [650, 'normal', 'center', 'normal', 1.3]);
  assert.deepEqual(looks({ type: 'rect' }), [500, 'normal', 'center', 'normal', 1.3]);
  assert.deepEqual(looks(styled), [400, 'italic', 'left', '0.1em', 2]);
  assert.equal(canvasText.textFontOf({ font: 'constructor' }), 'sans');
  assert.equal(canvasText.stepped(0.1, 0.2, 0, 1), 0.3);
  assert.equal(canvasText.stepped(199, 4, 8, 200), 200);
  console.log('Copied canvas shapes and text formatting passed.');

  // Canvases save by themselves, so one device's own saves must never conflict with each other.
  const canvasSaves = load('lib/canvasSaves.ts');
  const board = { id: 'b1', title: 'Board', channel: 'projects', description: '', background: 'dots', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], updated: 'v0' };
  const node = (id) => ({ id, type: 'rect', x: 0, y: 0 });
  const settle = () => new Promise(r => setTimeout(r, 15));
  const start = async () => {
    pc = makePc(board);
    const shown = [];
    const queue = canvasSaves.createCanvasSaves(async (id, d) => ({ canvas: await pc.save(id, d), list: [] }), 1);
    queue.listen({ onNewer: d => { shown.push(d); return true; } });
    const opened = await queue.open('b1', async () => pc.stored);
    const draw = async (...names) => { queue.schedule({ ...opened, nodes: names.map(node) }); await settle(); };
    return { queue, opened, draw, shown, names: () => pc.stored.nodes.map(n => n.id).join(' ') };
  };
  let c = await start();
  await c.draw('a');
  await c.draw('a', 'b');
  await c.draw('a', 'b', 'c');
  assert.deepEqual(pc.sent, ['v0', 'v1', 'v2']);
  assert.equal(c.names(), 'a b c');
  assert.equal(c.queue.status(), 'saved');
  // The reply to one save is lost and the next sends fail; the drawing goes on.
  pc.lose = 'reply';
  await c.draw('a', 'b', 'c', 'd');
  pc.lose = 'request';
  await c.draw('a', 'b', 'c', 'd', 'e');
  assert.equal(c.queue.status(), 'unsaved');
  assert.equal((await c.queue.open('b1', async () => assert.fail('must not load'))).nodes.length, 5, 'unsaved work is shown again');
  pc.lose = '';
  await c.draw('a', 'b', 'c', 'd', 'e', 'f');
  assert.equal(c.queue.conflict('b1'), null);
  assert.equal(c.names(), 'a b c d e f');

  // The other device drew something: keep mine.
  pc.write({ nodes: [node('other')] });
  await c.draw('mine');
  assert.equal(c.names(), 'other');
  assert.equal(c.queue.conflict('b1').nodes[0].id, 'other');
  assert.equal(c.queue.status(), 'unsaved');
  const sentBefore = pc.sent.length;
  await c.draw('mine', 'more');
  assert.equal(pc.sent.length, sentBefore, 'nothing is sent until the user chooses');
  c.queue.keepMine('b1');
  await settle();
  assert.equal(c.names(), 'mine more');
  await c.draw('mine', 'more', 'again');
  assert.equal(c.names(), 'mine more again');
  assert.equal(c.queue.status(), 'saved');

  // Keep the other version, then draw on it.
  c = await start();
  pc.write({ nodes: [node('other')] });
  await c.draw('mine');
  const other = c.queue.keepOther('b1');
  assert.equal(other.nodes[0].id, 'other');
  assert.equal(c.queue.status(), 'saved');
  c.queue.schedule({ ...other, nodes: [...other.nodes, node('new')] });
  await settle();
  assert.equal(c.names(), 'other new');
  // A leftover change based on the replaced drawing cannot slip through.
  await c.draw('mine', 'late');
  assert.equal(c.names(), 'other new');
  assert.ok(c.queue.conflict('b1'));

  // Only the view moved here: show the newer drawing without a question.
  c = await start();
  pc.write({ nodes: [node('other')] });
  c.queue.schedule({ ...c.opened, viewport: { x: 9, y: 9, zoom: 2 } });
  await settle();
  assert.equal(c.shown[0].nodes[0].id, 'other');
  assert.equal(c.shown[0].viewport.x, 9);
  assert.equal(c.queue.conflict('b1'), null);
  assert.equal(c.names(), 'other');

  // A new title is saved without a new drawing, and drawing goes on from the version it was opened with.
  c = await start();
  c.queue.schedule({ ...c.opened, title: 'Renamed' });
  await c.queue.flush();
  assert.equal(pc.stored.title, 'Renamed');
  c.queue.schedule({ ...c.opened, title: 'Renamed', nodes: [node('a')] });
  await c.queue.flush();
  assert.equal(c.queue.conflict('b1'), null);
  assert.deepEqual([pc.stored.title, c.names()], ['Renamed', 'a']);

  // Changes are saved together on a clock, or at once with flush. Moving the view is never shown as unsaved.
  pc = makePc(board);
  const lists = [];
  const slow = canvasSaves.createCanvasSaves(async (id, d) => ({ canvas: await pc.save(id, d), list: [] }), 200);
  slow.listen({ onSaved: l => lists.push(l), onError: () => assert.fail('a lost view is not an error') });
  const slowDoc = await slow.open('b1', async () => pc.stored);
  slow.schedule({ ...slowDoc, viewport: { x: 1, y: 1, zoom: 1 } });
  assert.equal(slow.status(), 'saved');
  await slow.flush();
  assert.equal(pc.sent.length, 1);
  assert.equal(lists.length, 0);
  pc.lose = 'request';
  slow.schedule({ ...slowDoc, viewport: { x: 2, y: 2, zoom: 1 } });
  await slow.flush();
  assert.equal(slow.status(), 'saved');
  pc.lose = '';
  for (const names of [['a'], ['a', 'b'], ['a', 'b', 'c']]) {
    slow.schedule({ ...slowDoc, nodes: names.map(node) });
    await settle();
  }
  assert.equal(slow.status(), 'saving');
  await new Promise(r => setTimeout(r, 260));
  assert.equal(pc.sent.length, 3, 'three quick edits are one save');
  assert.equal(pc.stored.nodes.length, 3);
  assert.equal(slow.status(), 'saved');
  // An edit undone while it is being sent still has to be saved back.
  const opened3 = { ...slowDoc, nodes: ['a', 'b', 'c'].map(node) };
  slow.schedule(opened3);
  await slow.flush();
  slow.schedule({ ...slowDoc, nodes: [node('x')] });
  const sending = slow.flush();
  await Promise.resolve();
  slow.schedule(opened3);
  assert.equal(slow.status(), 'saving');
  await sending;
  await slow.flush();
  assert.equal(pc.stored.nodes.length, 3);
  // flush leaves a failed save alone unless asked to retry.
  slow.listen({});
  pc.lose = 'request';
  slow.schedule({ ...slowDoc, nodes: [node('y')] });
  await slow.flush();
  assert.equal(slow.status(), 'unsaved');
  pc.lose = '';
  await slow.flush();
  assert.equal(slow.status(), 'unsaved');
  await slow.flush(true);
  assert.equal(slow.status(), 'saved');
  assert.equal(pc.stored.nodes[0].id, 'y');
  console.log('Notes and canvases edited on two devices passed.');

  // Dictation: a lost answer is asked for again, a restarted PC gets the recording again, a real error ends it.
  const { waitForText } = load('lib/dictation.ts');
  const lost = () => new TypeError('Load failed');
  const refused = (status, error) => Object.assign(new Error(error), { status, data: { error } });
  const dictate = async (sends, asks) => {
    const next = (list) => async () => {
      const step = list.shift();
      if (step instanceof Error) throw step;
      return step;
    };
    const text = await waitForText(next(sends), next(asks), async () => {}).then(r => r.text, e => 'error: ' + e.message);
    return [text, sends.length, asks.length];
  };
  const busy = { pending: true };
  assert.deepEqual(await dictate([{ text: 'now' }], []), ['now', 0, 0]);
  assert.deepEqual(await dictate([lost(), busy], [busy, lost(), lost(), busy, { text: 'late' }]), ['late', 0, 0]);
  assert.deepEqual(await dictate([busy, busy], [refused(404, 'unknown'), { text: 'again' }]), ['again', 0, 0]);
  assert.deepEqual(await dictate([busy, busy], [refused(500, 'broken'), busy]), ['error: broken', 1, 1]);
  assert.deepEqual(await dictate(Array.from({ length: 8 }, lost), []), ['error: Load failed', 2, 0]);
  console.log('Dictation over an unreliable connection passed.');

  // Rooms made while the PC is off: shown at once, sent before the entries in them, and never sent twice.
  const { overlayRooms } = load('lib/rooms.ts');
  const phone = { scopeId: 'remote:v_9:p_1', vaultId: 'v_9', pairingId: 'p_1', isRemote: true, updatedAt: '' };
  assert.match(offlineStore.newRoomId(' Нови идеи! '), /^нови-идеи-[a-z0-9]+$/);
  assert.match(offlineStore.newRoomId('🔥'), /^room-[a-z0-9]+$/);
  await offlineStore.putPendingRoom(phone, { id: 'cat-1', kind: 'category', payload: { name: 'Cat' } });
  await new Promise(r => setTimeout(r, 3));
  await offlineStore.putPendingRoom(phone, { id: 'room-1', kind: 'room', payload: { name: 'Room', category: 'cat-1' } });
  await offlineStore.commitOfflineEntry({ ...recovered[0], ...phone, localId: 'offline-900-in', channel: 'room-1', hasAudio: false, syncState: 'saved_local' });
  const queued = await offlineStore.listPendingRooms(phone.scopeId);
  const pcRooms = { categories: [{ id: 'home', name: 'Home' }], channels: [{ id: 'inbox', category: 'home', name: 'inbox' }] };
  const shown = overlayRooms(pcRooms, queued, phone.scopeId);
  assert.equal(ids(shown, 'categories'), 'home cat-1');
  assert.equal(shown.channels[1].category, 'cat-1');
  assert.equal(overlayRooms(pcRooms, queued, 'other'), pcRooms);
  assert.equal(overlayRooms(pcRooms, [queued[1]], phone.scopeId).channels[1].category, 'home');
  assert.equal(ids(overlayRooms(shown, queued, phone.scopeId)), 'inbox room-1');
  mockApi.createMemo = async (payload) => { callsLog.push(['memo', payload.id]); return { memo: { id: payload.id }, stats: {} }; };
  const flushRoomsAs = async (next) => {
    mode = next;
    callsLog.length = 0;
    const res = await syncEngine.flushOfflineQueue({ scope: phone, force: true });
    return [callsLog.map(c => c[1]).join(' '), res.pushed, res.remaining];
  };
  assert.deepEqual(await flushRoomsAs('net'), ['cat-1', 0, 3]);
  assert.deepEqual(await flushRoomsAs('tunnel'), ['cat-1', 0, 3]);
  // A new pairing with the same PC takes the waiting rooms along.
  const paired = { ...phone, scopeId: 'remote:v_9:p_2', pairingId: 'p_2' };
  assert.equal(await offlineStore.rebindScopeEntries('v_9', paired), 3);
  assert.equal((await offlineStore.listPendingRooms(phone.scopeId)).length, 0);
  Object.assign(phone, paired);
  assert.deepEqual(await flushRoomsAs('ok'), ['cat-1 room-1 offline-900-in', 3, 0]);
  assert.deepEqual(await flushRoomsAs('ok'), ['', 0, 0]);
  assert.equal((await offlineStore.listPendingRooms(phone.scopeId)).every(r => r.sentAt), true);
  // A room the PC refuses does not hold up the next one.
  await offlineStore.putPendingRoom(phone, { id: 'bad-1', kind: 'category', payload: { name: 'Bad' } });
  await new Promise(r => setTimeout(r, 3));
  await offlineStore.putPendingRoom(phone, { id: 'good-1', kind: 'category', payload: { name: 'Good' } });
  assert.deepEqual(await flushRoomsAs('refuse'), ['bad-1 good-1', 1, 1]);
  // Nor does one the PC itself fails on, and a new name given during the sending reaches the PC.
  await offlineStore.putPendingRoom(phone, { id: 'slow-1', kind: 'category', payload: { name: 'Old name' } });
  assert.deepEqual(await flushRoomsAs('broken'), ['bad-1 slow-1', 1, 1]);
  await new Promise(r => setTimeout(r, 3));
  const slowRoom = (await offlineStore.listPendingRooms(phone.scopeId)).find((r) => r.id === 'slow-1');
  await offlineStore.setMeta(slowRoom.key, { ...slowRoom, sentAt: undefined });
  assert.deepEqual(await flushRoomsAs('rename'), ['bad-1 slow-1 slow-1=New name', 2, 0]);
  // A room waits for its category: sent alone, the PC would put it in the first category for good.
  await offlineStore.putPendingRoom(phone, { id: 'bad-2', kind: 'category', payload: { name: 'Bad' } });
  await new Promise(r => setTimeout(r, 3));
  await offlineStore.putPendingRoom(phone, { id: 'inside-2', kind: 'room', payload: { name: 'Inside', category: 'bad-2' } });
  assert.deepEqual(await flushRoomsAs('broken'), ['bad-2', 0, 2]);
  // A crash on the PC answers with plain text. That is not a PC that is off, so entries still go out.
  await offlineStore.commitOfflineEntry({ ...recovered[0], ...phone, localId: 'offline-901-crash', channel: 'inbox', hasAudio: false, syncState: 'saved_local' });
  assert.deepEqual(await flushRoomsAs('crash'), ['bad-2 offline-901-crash', 1, 2]);
  assert.deepEqual(await flushRoomsAs('ok'), ['bad-2 inside-2', 2, 0]);
  console.log('Rooms made while the PC is off passed.');
}
let frontendTestFinished = false;
process.on('beforeExit', () => {
  if (!frontendTestFinished) {
    console.error('ERROR: tests/frontend.cjs exited before completing all async assertions!');
    process.exitCode = 1;
  }
});
test().then(() => { frontendTestFinished = true; }).catch(error => { frontendTestFinished = true; console.error(error); process.exitCode = 1; });
