import React from 'react';
import {
  BookMarked,
  Captions,
  Check,
  Edit3,
  ExternalLink,
  Highlighter,
  Image as ImageIcon,
  Loader2,
  Play,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Highlight, LinkPreview, TranscriptLine, UILanguage } from '../types';
import { api } from '../api';
import { t } from '../lib/i18n';

const previewCache = new Map<string, LinkPreview>();

function parseTimestampSeconds(ts: string): number | null {
  const clean = ts.trim();
  if (!clean) return null;
  const parts = clean.split(':').map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 1) return parts[0];
  return null;
}

export function buildTimestampUrl(baseUrl: string, timestamp?: string): string {
  if (!/^https?:\/\//i.test(baseUrl)) return '';
  const secs = timestamp ? parseTimestampSeconds(timestamp) : null;
  if (secs === null) return baseUrl;
  try {
    const u = new URL(baseUrl);
    if (u.hostname.includes('youtube.com') || u.hostname.includes('youtu.be')) {
      u.searchParams.set('t', `${secs}s`);
      return u.toString();
    }
  } catch {}
  return baseUrl;
}

function parsePastedTranscript(raw: string): TranscriptLine[] {
  const rows = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out: TranscriptLine[] = [];
  let pendingTs = '';
  for (const row of rows) {
    // Line is solely a timestamp (e.g. "0:14" or "1:02:30")
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(row)) {
      pendingTs = row;
      continue;
    }
    // Line starts with timestamp + text (e.g. "0:14 hello world")
    const m = row.match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+)$/);
    if (m) {
      out.push({ start: parseTimestampSeconds(m[1]) || 0, timestamp: m[1], text: m[2].trim() });
      pendingTs = '';
    } else if (pendingTs) {
      out.push({ start: parseTimestampSeconds(pendingTs) || 0, timestamp: pendingTs, text: row });
      pendingTs = '';
    } else {
      out.push({ start: 0, timestamp: '', text: row });
    }
  }
  return out;
}

export function detectLinkMeta(url: string): { provider: 'youtube' | 'x' | 'reddit' | 'web'; site: string; videoId: string | null } {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host.includes('youtu.be')) {
      const vid = u.pathname.replace(/^\/+/, '').split('/')[0];
      return { provider: 'youtube', site: 'YouTube', videoId: /^[A-Za-z0-9_-]{11}$/.test(vid) ? vid : null };
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      const v = u.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return { provider: 'youtube', site: 'YouTube', videoId: v };
      const m = u.pathname.match(/\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
      return { provider: 'youtube', site: 'YouTube', videoId: m ? m[1] : null };
    }
    if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com' || host === 'fxtwitter.com') {
      return { provider: 'x', site: 'X', videoId: null };
    }
    if (host.includes('reddit.com') || host === 'redd.it') {
      return { provider: 'reddit', site: 'Reddit', videoId: null };
    }
    return { provider: 'web', site: host || url, videoId: null };
  } catch {
    return { provider: 'web', site: url, videoId: null };
  }
}

interface DisabledLinkCardProps {
  url: string;
  lang: UILanguage;
  onEnablePreviews: () => void;
  onAddNote: (url: string, isYoutube: boolean) => void;
}

export const DisabledLinkCard: React.FC<DisabledLinkCardProps> = ({
  url,
  lang,
  onEnablePreviews,
  onAddNote,
}) => {
  const meta = detectLinkMeta(url);
  const isYt = meta.provider === 'youtube';
  return (
    <div className={`rich-link-card disabled-link-card provider-${meta.provider}`}>
      <div className="rl-main" style={{ alignItems: 'center' }}>
        <div className="rl-body">
          <div className="rl-meta">
            <span className={`rl-badge ${meta.provider}`}>{meta.site}</span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Previews are off for privacy
            </span>
          </div>
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="rl-title"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.6, fontWeight: 500, color: 'var(--sky)' }}
            onClick={(e) => e.stopPropagation()}
          >
            {url}
          </a>
          <div className="rl-actions" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className="rl-act-btn highlight"
              onClick={onEnablePreviews}
              title={t(lang, 'tipPreview')}
            >
              <ImageIcon size={12} /> {isYt ? 'Show thumbnail' : 'Show preview'}
            </button>
            <button
              type="button"
              className="rl-act-btn"
              onClick={() => onAddNote(url, isYt)}
              title={t(lang, 'addHighlightTip')}
            >
              <Highlighter size={12} /> Note / Highlight
            </button>
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="rl-act-btn"
              style={{ marginLeft: 'auto', textDecoration: 'none' }}
              title={t(lang, 'tipBrowser')}
            >
              <ExternalLink size={12} />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};

interface RichLinkCardProps {
  url: string;
  lang: UILanguage;
  preferredCaptionLang?: string;
  onAddHighlight: (hl: Highlight) => void;
}

export const RichLinkCard: React.FC<RichLinkCardProps> = ({
  url,
  lang,
  preferredCaptionLang = 'auto',
  onAddHighlight,
}) => {
  const [preview, setPreview] = React.useState<LinkPreview | null>(() => previewCache.get(url) || null);
  const [loading, setLoading] = React.useState(!previewCache.has(url));
  const [showAdd, setShowAdd] = React.useState(false);
  const [quote, setQuote] = React.useState('');
  const [timestamp, setTimestamp] = React.useState('');
  const [note, setNote] = React.useState('');

  // Lightweight YouTube transcript drawer
  const [showTranscript, setShowTranscript] = React.useState(false);
  const [txLoading, setTxLoading] = React.useState(false);
  const [txLines, setTxLines] = React.useState<TranscriptLine[]>([]);
  const [txNote, setTxNote] = React.useState('');
  const [txLang, setTxLang] = React.useState('');
  const [txSearch, setTxSearch] = React.useState('');
  const [txPaste, setTxPaste] = React.useState('');
  const [imgFailed, setImgFailed] = React.useState(false);

  React.useEffect(() => {
    setImgFailed(false);
    if (previewCache.has(url)) {
      setPreview(previewCache.get(url)!);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    api
      .linkPreview(url)
      .then((data) => {
        if (!data.partial) previewCache.set(url, data);
        if (alive) setPreview(data);
      })
      .catch(() => {
        if (alive) {
          const meta = detectLinkMeta(url);
          setPreview({
            url,
            provider: meta.provider,
            site: meta.site,
            title: meta.site,
            description: '',
            author: '',
            image: meta.videoId ? `https://i.ytimg.com/vi/${meta.videoId}/hqdefault.jpg` : '',
            videoId: meta.videoId,
            partial: true,
          });
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [url]);

  const [txSaving, setTxSaving] = React.useState(false);
  const [txError, setTxError] = React.useState('');
  const pasted = txLang === 'saved';
  const hasDraft = !!txPaste || txSaving;

  React.useEffect(() => {
    if (!showTranscript || pasted || hasDraft) return;
    let active = true;
    setTxLoading(true);
    setTxLines([]);
    setTxLang('');
    setTxNote('');
    const load = async () => {
      try {
        const res = await api.youtubeTranscript(url, preferredCaptionLang);
        if (!active) return;
        if (res.available) {
          setTxLines(res.lines);
          setTxLang(res.source === 'pasted' ? 'saved' : res.language);
        } else {
          setTxNote(res.note || t(lang, 'noTranscript'));
        }
      } catch {
        if (active) setTxNote(t(lang, 'noTranscript'));
      } finally {
        if (active) setTxLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [url, preferredCaptionLang, showTranscript, pasted, hasDraft, lang]);

  const saveTranscript = async (raw: string) => {
    const lines = parsePastedTranscript(raw);
    if (txSaving) return;
    if (!lines.length) {
      setTxPaste(raw);
      setTxError(t(lang, 'txSaveError'));
      return;
    }
    setTxPaste(raw);
    setTxSaving(true);
    setTxError('');
    try {
      const saved = await api.saveYoutubeTranscript({ url, lines, language: 'saved' });
      if (saved.lines.length !== lines.length) throw new Error(t(lang, 'txSaveError'));
      setTxLines(saved.lines);
      setTxLang('saved');
      setTxNote('');
      setTxPaste('');
    } catch (error) {
      const message = t(lang, 'txSaveError');
      setTxError(error instanceof Error && error.message !== message ? message + ' ' + error.message : message);
    } finally {
      setTxSaving(false);
    }
  };

  const openHighlightForm = (prefillQuote = '', prefillTs = '') => {
    const sel = window.getSelection()?.toString().trim() || '';
    setQuote(prefillQuote || sel);
    setTimestamp(prefillTs);
    setNote('');
    setShowAdd(true);
  };

  const saveHighlight = () => {
    if (!quote.trim() && !note.trim()) return;
    onAddHighlight({
      id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      quote: quote.trim(),
      note: note.trim() || undefined,
      timestamp: timestamp.trim() || undefined,
      url,
    });
    setQuote('');
    setTimestamp('');
    setNote('');
    setShowAdd(false);
  };

  if (loading && !preview) {
    return (
      <div className="rich-link-card loading">
        <Loader2 size={13} className="spin" />
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{url.slice(0, 62)}</span>
      </div>
    );
  }

  const p = preview!;
  const isYt = p.provider === 'youtube';
  const thumbSrc = p.image || (p.videoId ? `https://i.ytimg.com/vi/${p.videoId}/hqdefault.jpg` : '');
  const filteredLines = txSearch.trim()
    ? txLines.filter((l) => l.text.toLowerCase().includes(txSearch.toLowerCase()))
    : txLines;

  return (
    <div className={`rich-link-card provider-${p.provider}`}>
      <div className="rl-main">
        {thumbSrc && !imgFailed && (
          <a href={url} target="_blank" rel="noreferrer" className={`rl-thumb ${isYt ? 'yt' : ''}`} onClick={(e) => e.stopPropagation()}>
            <img
              src={thumbSrc}
              alt={p.title || p.site}
              loading="lazy"
              onError={(e) => {
                const fallback = p.videoId ? `https://i.ytimg.com/vi/${p.videoId}/hqdefault.jpg` : '';
                if (fallback && e.currentTarget.src !== fallback) {
                  e.currentTarget.src = fallback;
                } else {
                  setImgFailed(true);
                }
              }}
            />
            {isYt && (
              <span className="rl-play-badge">
                <Play size={14} fill="currentColor" />
              </span>
            )}
          </a>
        )}
        <div className="rl-body">
          <div className="rl-meta">
            <span className={`rl-badge ${p.provider}`}>{p.site || p.provider}</span>
            {p.author && <span className="rl-author">{p.author}</span>}
          </div>
          <a href={url} target="_blank" rel="noreferrer" className="rl-title" onClick={(e) => e.stopPropagation()}>
            {p.title || url}
          </a>
          {p.description && <p className="rl-desc">{p.description}</p>}

          <div className="rl-actions">
            <button
              type="button"
              className="rl-act-btn highlight"
              onClick={() => openHighlightForm()}
              title={t(lang, 'addHighlightTip')}
            >
              <Highlighter size={12} /> Note / Highlight
            </button>
            {isYt && (
              <button
                type="button"
                className={`rl-act-btn ${showTranscript ? 'active' : ''}`}
                onClick={() => setShowTranscript((open) => !open)}
              >
                <Captions size={12} /> {t(lang, 'transcript')}
              </button>
            )}
            <a href={url} target="_blank" rel="noreferrer" className="rl-act-btn" style={{ marginLeft: 'auto', textDecoration: 'none' }}>
              <ExternalLink size={12} />
            </a>
          </div>
        </div>
      </div>

      {/* Inline Quote / Personal Note Editor */}
      {showAdd && (
        <div className="hl-editor">
          <div className="hl-field">
            <label className="hl-field-lbl">Quote / sentence (optional)</label>
            <textarea
              autoFocus
              rows={2}
              className="field-textarea"
              placeholder={t(lang, 'highlightQuotePh')}
              value={quote}
              onChange={(e) => setQuote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveHighlight();
                if (e.key === 'Escape') setShowAdd(false);
              }}
            />
          </div>
          <div className="hl-field">
            <label className="hl-field-lbl">Your note / thoughts</label>
            <textarea
              rows={3}
              className="field-textarea"
              placeholder="Write your thoughts, takeaways, or why this mattered… (Ctrl+Enter to save)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveHighlight();
                if (e.key === 'Escape') setShowAdd(false);
              }}
            />
          </div>
          <div className="hl-editor-row">
            {isYt && (
              <input
                className="field-input"
                style={{ width: 96, fontFamily: 'var(--font-mono)', fontSize: 12 }}
                placeholder="04:12"
                title={t(lang, 'tipTime')}
                value={timestamp}
                onChange={(e) => setTimestamp(e.target.value)}
              />
            )}
            <span style={{ flex: 1, fontSize: 11, color: 'var(--text-muted)' }}>
              Enter = new line · Ctrl+Enter = save
            </span>
            <button type="button" className="btn btn-ghost" style={{ height: 30 }} onClick={() => setShowAdd(false)}>
              {t(lang, 'cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ height: 30 }}
              disabled={!quote.trim() && !note.trim()}
              onClick={saveHighlight}
            >
              <Highlighter size={12} /> {t(lang, 'save')}
            </button>
          </div>
        </div>
      )}

      {/* Lightweight YouTube Transcript Drawer */}
      {showTranscript && (
        <div className="tx-drawer">
          <div className="tx-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 11.5 }}>
              <Captions size={13} style={{ color: 'var(--accent)' }} />
              {t(lang, 'transcript')} {txLang ? `(${txLang.toUpperCase()})` : ''}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, maxWidth: 210 }}>
              <Search size={12} style={{ color: 'var(--text-muted)' }} />
              <input
                className="field-input"
                style={{ height: 24, fontSize: 11.5, padding: '2px 7px' }}
                placeholder={t(lang, 'searchTranscriptPh')}
                value={txSearch}
                onChange={(e) => setTxSearch(e.target.value)}
              />
            </div>
            <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => setShowTranscript(false)}>
              <X size={13} />
            </button>
          </div>

          {txLoading ? (
            <div style={{ padding: 14, display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-muted)', fontSize: 12 }}>
              <Loader2 size={13} className="spin" /> {t(lang, 'loadingTranscript')}
            </div>
          ) : txNote && txLines.length === 0 ? (
            <div style={{ padding: 11, display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 11.8, color: 'var(--text-secondary)', lineHeight: 1.45 }}>{txNote}</div>
              {txError && <div role="alert">{txError}</div>}
              <textarea
                disabled={txSaving}
                rows={3}
                className="field-textarea"
                style={{ fontSize: 11.8 }}
                placeholder="Paste copied transcript here (Ctrl+V auto-parses & saves locally for this video)…"
                value={txPaste}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text');
                  if (!txPaste && pasted.trim()) {
                    e.preventDefault();
                    void saveTranscript(pasted);
                  }
                }}
                onChange={(e) => setTxPaste(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="rl-act-btn"
                  style={{ textDecoration: 'none' }}
                >
                  <ExternalLink size={11} /> Open video
                </a>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 26, fontSize: 11.5 }}
                  disabled={txSaving || !txPaste.trim()}
                  onClick={() => void saveTranscript(txPaste)}
                >
                  Save & Parse Lines
                </button>
              </div>
            </div>
          ) : (
            <div className="tx-list">
              {filteredLines.map((ln, idx) => (
                <button
                  key={`${ln.start}_${idx}`}
                  type="button"
                  className="tx-line"
                  title={t(lang, 'clickToUnderline')}
                  onClick={() => openHighlightForm(ln.text, ln.timestamp)}
                >
                  <span className="tx-ts">{ln.timestamp}</span>
                  <span className="tx-text">{ln.text}</span>
                  <Highlighter size={12} className="tx-icon" />
                </button>
              ))}
              {filteredLines.length === 0 && (
                <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>{t(lang, 'noMatches')}</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface HighlightListProps {
  highlights: Highlight[];
  lang: UILanguage;
  onUpdate?: (hl: Highlight) => void;
  onDelete: (id: string) => void;
}

export const HighlightList: React.FC<HighlightListProps> = ({ highlights, lang, onUpdate, onDelete }) => {
  const [editId, setEditId] = React.useState<string | null>(null);
  const [eQuote, setEQuote] = React.useState('');
  const [eNote, setENote] = React.useState('');
  const [eTs, setETs] = React.useState('');

  if (!highlights?.length) return null;

  const startEdit = (h: Highlight) => {
    setEditId(h.id);
    setEQuote(h.quote || '');
    setENote(h.note || '');
    setETs(h.timestamp || '');
  };

  const commitEdit = (h: Highlight) => {
    if (!eQuote.trim() && !eNote.trim()) return;
    onUpdate?.({
      ...h,
      quote: eQuote.trim(),
      note: eNote.trim() || undefined,
      timestamp: eTs.trim() || undefined,
    });
    setEditId(null);
  };

  return (
    <div className="hl-list">
      {highlights.map((h) => {
        const jumpUrl = h.url ? buildTimestampUrl(h.url, h.timestamp) : '';
        const isYt = h.url ? detectLinkMeta(h.url).provider === 'youtube' : Boolean(h.timestamp);
        if (editId === h.id && onUpdate) {
          return (
            <div key={h.id} className="hl-editor" style={{ borderRadius: 9, border: '1px solid rgba(229, 169, 76, 0.35)' }}>
              <div className="hl-field">
                <label className="hl-field-lbl">Quote / sentence (optional)</label>
                <textarea
                  autoFocus
                  rows={2}
                  className="field-textarea"
                  placeholder={t(lang, 'highlightQuotePh')}
                  value={eQuote}
                  onChange={(e) => setEQuote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commitEdit(h);
                    if (e.key === 'Escape') setEditId(null);
                  }}
                />
              </div>
              <div className="hl-field">
                <label className="hl-field-lbl">Your note / thoughts</label>
                <textarea
                  rows={3}
                  className="field-textarea"
                  placeholder="Write your thoughts, takeaways, or why this mattered…"
                  value={eNote}
                  onChange={(e) => setENote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commitEdit(h);
                    if (e.key === 'Escape') setEditId(null);
                  }}
                />
              </div>
              <div className="hl-editor-row">
                {isYt && (
                  <input
                    className="field-input"
                    style={{ width: 96, fontFamily: 'var(--font-mono)', fontSize: 12 }}
                    placeholder="04:12"
                    value={eTs}
                    onChange={(e) => setETs(e.target.value)}
                  />
                )}
                <span style={{ flex: 1 }} />
                <button type="button" className="btn btn-ghost" style={{ height: 28 }} onClick={() => setEditId(null)}>
                  {t(lang, 'cancel')}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 28 }}
                  disabled={!eQuote.trim() && !eNote.trim()}
                  onClick={() => commitEdit(h)}
                >
                  <Check size={12} /> {t(lang, 'save')}
                </button>
              </div>
            </div>
          );
        }

        return (
          <div key={h.id} className="hl-item">
            <div className="hl-quote-row">
              <BookMarked size={12} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 3 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                {h.quote && <div className="hl-quote">{h.quote}</div>}
                {h.note && (
                  <div
                    className="hl-note"
                    style={{
                      marginTop: h.quote ? 4 : 0,
                      whiteSpace: 'pre-wrap',
                      color: h.quote ? 'var(--text-secondary)' : 'var(--text-primary)',
                      fontSize: h.quote ? 12.2 : 13,
                      lineHeight: 1.5,
                    }}
                  >
                    {h.note}
                  </div>
                )}
                {h.timestamp && (
                  <div className="hl-meta">
                    {jumpUrl ? (
                      <a href={jumpUrl} target="_blank" rel="noreferrer" className="hl-ts-pill">
                        {h.timestamp}
                      </a>
                    ) : (
                      <span className="hl-ts-pill">{h.timestamp}</span>
                    )}
                  </div>
                )}
              </div>
              <div className="hl-actions">
                {onUpdate && (
                  <button
                    type="button"
                    className="memo-act-btn hl-del"
                    title={t(lang, 'edit')}
                    onClick={() => startEdit(h)}
                  >
                    <Edit3 size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="memo-act-btn hl-del"
                  title={t(lang, 'delete')}
                  onClick={() => onDelete(h.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
