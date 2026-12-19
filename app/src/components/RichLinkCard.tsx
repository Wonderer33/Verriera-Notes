import React from 'react';
import {
  BookMarked,
  Captions,
  ExternalLink,
  Highlighter,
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

  React.useEffect(() => {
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
        previewCache.set(url, data);
        if (alive) setPreview(data);
      })
      .catch(() => {
        if (alive) {
          let host = url;
          try { host = new URL(url).hostname; } catch {}
          setPreview({
            url,
            provider: 'web',
            site: host,
            title: host,
            description: '',
            author: '',
            image: '',
            partial: true,
          });
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [url]);

  const openTranscript = async () => {
    if (showTranscript) {
      setShowTranscript(false);
      return;
    }
    setShowTranscript(true);
    if (txLines.length || txLoading) return;
    setTxLoading(true);
    setTxNote('');
    try {
      const res = await api.youtubeTranscript(url, preferredCaptionLang);
      if (res.available) {
        setTxLines(res.lines);
        setTxLang(res.language);
      } else {
        setTxNote(res.note || t(lang, 'noTranscript'));
      }
    } catch {
      setTxNote(t(lang, 'noTranscript'));
    } finally {
      setTxLoading(false);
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
    if (!quote.trim()) return;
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
  const filteredLines = txSearch.trim()
    ? txLines.filter((l) => l.text.toLowerCase().includes(txSearch.toLowerCase()))
    : txLines;

  return (
    <div className={`rich-link-card provider-${p.provider}`}>
      <div className="rl-main">
        {p.image && (
          <a href={url} target="_blank" rel="noreferrer" className={`rl-thumb ${isYt ? 'yt' : ''}`} onClick={(e) => e.stopPropagation()}>
            <img src={p.image} alt={p.title || p.site} loading="lazy" />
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
              <Highlighter size={12} /> {t(lang, 'addHighlight')}
            </button>
            {isYt && (
              <button
                type="button"
                className={`rl-act-btn ${showTranscript ? 'active' : ''}`}
                onClick={openTranscript}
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

      {/* Inline Book-Underline Form */}
      {showAdd && (
        <div className="hl-editor">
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
          <div className="hl-editor-row">
            {isYt && (
              <input
                className="field-input"
                style={{ width: 92, fontFamily: 'var(--font-mono)', fontSize: 12 }}
                placeholder="04:12"
                value={timestamp}
                onChange={(e) => setTimestamp(e.target.value)}
              />
            )}
            <input
              className="field-input"
              style={{ flex: 1, fontSize: 12.5 }}
              placeholder={t(lang, 'whyResonatedPh')}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') saveHighlight(); }}
            />
            <button type="button" className="btn btn-ghost" style={{ height: 30 }} onClick={() => setShowAdd(false)}>
              {t(lang, 'cancel')}
            </button>
            <button type="button" className="btn btn-primary" style={{ height: 30 }} disabled={!quote.trim()} onClick={saveHighlight}>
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
              <textarea
                rows={3}
                className="field-textarea"
                style={{ fontSize: 11.8 }}
                placeholder="Paste copied transcript here (Ctrl+V auto-parses & saves locally for this video)…"
                value={txPaste}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text');
                  const parsed = parsePastedTranscript(pasted);
                  if (parsed.length) {
                    e.preventDefault();
                    setTxLines(parsed);
                    setTxLang('saved');
                    setTxNote('');
                    setTxPaste('');
                    api.saveYoutubeTranscript({ url, lines: parsed, language: 'saved' }).catch(() => {});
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
                  disabled={!txPaste.trim()}
                  onClick={() => {
                    const parsed = parsePastedTranscript(txPaste);
                    if (parsed.length) {
                      setTxLines(parsed);
                      setTxLang('saved');
                      setTxNote('');
                      setTxPaste('');
                      api.saveYoutubeTranscript({ url, lines: parsed, language: 'saved' }).catch(() => {});
                    }
                  }}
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
  onDelete: (id: string) => void;
}

export const HighlightList: React.FC<HighlightListProps> = ({ highlights, lang, onDelete }) => {
  if (!highlights?.length) return null;
  return (
    <div className="hl-list">
      {highlights.map((h) => {
        const jumpUrl = h.url ? buildTimestampUrl(h.url, h.timestamp) : '';
        return (
          <div key={h.id} className="hl-item">
            <div className="hl-quote-row">
              <BookMarked size={12} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 3 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="hl-quote">{h.quote}</div>
                {(h.timestamp || h.note) && (
                  <div className="hl-meta">
                    {h.timestamp &&
                      (jumpUrl ? (
                        <a href={jumpUrl} target="_blank" rel="noreferrer" className="hl-ts-pill">
                          {h.timestamp}
                        </a>
                      ) : (
                        <span className="hl-ts-pill">{h.timestamp}</span>
                      ))}
                    {h.note && <span className="hl-note">{h.note}</span>}
                  </div>
                )}
              </div>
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
        );
      })}
    </div>
  );
};
