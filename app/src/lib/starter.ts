import type { ChannelsDoc, Memo, Note, CanvasSummary, UILanguage, GraphNode } from '../types';
import { en, bg, es, ru, de, fr, it, pt, pl, oldBrainGuide, oldFourViews } from './starterText';

const catalogs = { en, bg, es, ru, de, fr, it, pt, pl };
const boards = ['verriera-notes-overview-map', 'idea-to-action-template'];
const guides = ['verriera-notes-overview', 'knowledge-graph-guide', 'visual-thinking-and-canvas'];

// Starter texts from older versions, brought up to date.
const updated = (value: string) => {
  if (value === oldBrainGuide) return en['body_knowledge-graph-guide'];
  const text = value.replaceAll('**Note Studio**', '**note panel**').replace('Graph & Note Studio', 'Graph & Notes').replace('(LLM Bundle)', '(For your AI)')
    .replace('(EN / BG / ES / RU / DE)', '(EN / BG / ES / RU / DE / FR / IT / PT / PL)');
  const four = (Object.keys(oldFourViews) as (keyof typeof oldFourViews)[]).find(key => oldFourViews[key] === text);
  return four ? en[four] : text;
};

// The vault stays in its original language. A renamed or rewritten field is user content.
function field(lang: UILanguage, key: string, value: string) {
  const id = key as keyof typeof en;
  return Object.hasOwn(en, id) && en[id] === updated(value) ? catalogs[lang][id] : value;
}

export function starterRooms(lang: UILanguage, doc: ChannelsDoc): ChannelsDoc {
  return {
    categories: doc.categories.map(c => ({ ...c, name: field(lang, c.id, c.name) })),
    channels: doc.channels.map(c => ({ ...c,
      // Older versions saved room names as slugs. Keep their IDs and raw link targets intact.
      name: c.literalName ? c.name : field(lang, c.id, c.name).replace(/-+/g, ' '),
      description: field(lang, 'desc_' + c.id, c.description) })),
  };
}

export function starterNote(lang: UILanguage, n: Note): Note {
  if (!guides.includes(n.id)) return n;
  return { ...n, title: field(lang, n.id, n.title), body: field(lang, 'body_' + n.id, n.body) };
}

export function starterBoard(lang: UILanguage, c: CanvasSummary): CanvasSummary {
  if (lang === 'en' || !boards.includes(c.id)) return c;
  return { ...c, title: field(lang, c.id, c.title), description: field(lang, 'desc_' + c.id, c.description) };
}

export function starterShape(lang: UILanguage, board: string, id: string, value: string) {
  return boards.includes(board) ? field(lang, id, value) : value;
}

// Store a stable target when a translated suggestion is inserted into a new entry.
export function starterTarget(lang: UILanguage, id: string, title: string) {
  const key = id as keyof typeof en;
  return lang !== 'en' && (guides.includes(id) || boards.includes(id)) && catalogs[lang][key] === title
    ? id + '|' + title : title;
}

export function starterLink(lang: UILanguage, title: string) {
  const key = [...guides, ...boards].find(id => field(lang, id, title) !== title);
  return key ? field(lang, key, title) : title;
}

export function starterGraphLabel(lang: UILanguage, n: GraphNode) {
  if (lang === 'en' || !n.refId) return n.label;
  if (n.type === 'section') return field(lang, n.refId, n.label);
  if (n.type === 'channel') return '#' + field(lang, n.refId, n.label.slice(1));
  if (n.type === 'note' || n.type === 'canvas') return field(lang, n.refId, n.label);
  if (n.type === 'memo' && n.refId.startsWith('m_tour_')) {
    const key = n.refId as keyof typeof en;
    const short = (s: string) => s.split('\n')[0].replace(/[#*_`\[\]]+/g, '').trim().slice(0, 60);
    if (en[key] && short(en[key]) === n.label) return short(catalogs[lang][key]);
  }
  return n.label;
}

// Checkboxes are progress, not edits to the tutorial wording.
function checklist(body: string, source: string, target: string) {
  const boxes = /^- \[[xX ]\]/gm;
  if (updated(body).replace(boxes, '') !== source.replace(boxes, '')) return body;
  const states = body.match(boxes) || [];
  let i = 0;
  return target.replace(boxes, () => states[i++] || '- [ ]');
}

export function starterMemo(lang: UILanguage, m: Memo): Memo {
  if (!m.id.startsWith('m_tour_')) return m;
  const body = m.id === 'm_tour_checklist'
    ? checklist(m.body, en.m_tour_checklist, catalogs[lang].m_tour_checklist)
    : field(lang, m.id, m.body);
  const lines = body.split('\n');
  const tasks = body === m.body ? m.tasks : m.tasks.map(task => ({
    ...task, text: lines[task.line].replace(/^- \[[xX ]\] /, '').replace(/\[\[[^|]+\|([^\]]+)\]\]/g, '$1'),
  }));
  const highlights = m.highlights?.map(h => h.id !== 'hl_demo_1' ? h : {
    ...h, quote: field(lang, 'hl_quote', h.quote), note: h.note && field(lang, 'hl_note', h.note),
  });
  return { ...m, body, tasks, highlights };
}

export function originalMemoPatch(lang: UILanguage, raw: Memo, patch: Partial<Memo>) {
  const shown = starterMemo(lang, raw);
  if (shown === raw) return patch;
  const next = { ...patch };
  if (next.body === shown.body) next.body = raw.body;
  else if (raw.id === 'm_tour_checklist' && next.body && shown.body !== raw.body) {
    next.body = checklist(next.body, shown.body, raw.body);
  }
  if (next.highlights) next.highlights = next.highlights.map(h => {
    const before = raw.highlights?.find(x => x.id === h.id);
    const display = shown.highlights?.find(x => x.id === h.id);
    return before && display ? { ...h, quote: h.quote === display.quote ? before.quote : h.quote,
      note: h.note === display.note ? before.note : h.note } : h;
  });
  return next;
}

export function starterFocus(lang: UILanguage, title: string) {
  return title.replace(/^(\+\d+ · )?(.+)$/, (_, count, text) => (count || '') + field(lang, 'dailyFocus', text));
}

export function starterDaily(lang: UILanguage, date: string, title: string, body: string) {
  const original = en.dailyBody.replace('{date}', date);
  return { title: starterFocus(lang, title),
    body: body === original ? catalogs[lang].dailyBody.replace('{date}', date) : body };
}
