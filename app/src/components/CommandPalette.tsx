import { starterMemo } from '../lib/starter';
import React from 'react';
import {
  CalendarDays,
  Copy,
  FilePen,
  FileText,
  Hash,
  Network,
  PenTool,
  Search,
  Share2,
  Sparkles,
} from 'lucide-react';
import type { CanvasSummary, Channel, DocSummary, Memo, Note, UILanguage } from '../types';
import { api } from '../api';
import { entryText } from './SendToDialogs';
import { t, type MessageKey } from '../lib/i18n';

interface CommandPaletteProps {
  lang: UILanguage;
  open: boolean;
  channels: Channel[];
  memos: Memo[];
  notes: Note[];
  canvases: CanvasSummary[];
  docs: DocSummary[];
  onClose: () => void;
  onOpenChannel: (id: string, memoId?: string) => void;
  onOpenNote: (id: string) => void;
  onOpenCanvas: (id: string) => void;
  onOpenDoc: (id: string) => void;
  onTogglePen: () => void;
  onOpenCalendar: () => void;
  onCopyLlmBundle: () => void;
  onOpenShare: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  lang,
  open,
  channels,
  memos,
  notes,
  canvases,
  docs,
  onClose,
  onOpenChannel,
  onOpenNote,
  onOpenCanvas,
  onOpenDoc,
  onTogglePen,
  onOpenCalendar,
  onCopyLlmBundle,
  onOpenShare,
}) => {
  const [q, setQ] = React.useState('');
  const [memoHits, setMemoHits] = React.useState<Memo[]>([]);
  const [idx, setIdx] = React.useState(0);

  React.useEffect(() => {
    if (!open) {
      setQ('');
      setMemoHits([]);
      setIdx(0);
      return;
    }
  }, [open]);

  React.useEffect(() => {
    const needle = q.trim().toLowerCase();
    if (!open || needle.length < 2) {
      setMemoHits([]);
      return;
    }
    // Always search the local snapshot + pending offline entries immediately (works offline!).
    const localMatches = memos
      .filter((m) => {
        const hl = (m.highlights || []).map((h) => `${h.quote || ''} ${h.note || ''}`).join(' ');
        const tr = `${m.transcript || ''} ${m.transcriptCorrection || ''}`;
        return (
          m.body.toLowerCase().includes(needle) ||
          tr.toLowerCase().includes(needle) ||
          hl.toLowerCase().includes(needle) ||
          String(m.source || '').toLowerCase().includes(needle) ||
          m.channel.toLowerCase().includes(needle) ||
          m.tags.some((tg) => tg.toLowerCase().includes(needle))
        );
      })
      .reverse()
      .slice(0, 25);
    setMemoHits(localMatches);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    let active = true;
    const timer = window.setTimeout(() => {
      api
        .search(q)
        .then((res) => {
          if (!active) return;
          const seen = new Set(localMatches.map((m) => m.id));
          setMemoHits([...localMatches, ...res.memos.filter((m) => !seen.has(m.id))].slice(0, 25));
        })
        .catch(() => {});
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, q, memos]);

  const items = React.useMemo(() => {
    const low = q.trim().toLowerCase();
    const actions = [
      { key: 'act_share', label: t(lang, 'shareModalTitle'), hint: t(lang, 'hintAction'), icon: 'share', run: onOpenShare },
      { key: 'act_pen', label: t(lang, 'actTogglePen'), hint: t(lang, 'hintAction'), icon: 'pen', run: onTogglePen },
      { key: 'act_cal', label: t(lang, 'actOpenCal'), hint: t(lang, 'hintView'), icon: 'cal', run: onOpenCalendar },
      { key: 'act_llm', label: t(lang, 'actCopyLlm'), hint: t(lang, 'hintExport'), icon: 'copy', run: onCopyLlmBundle },
    ].filter((a) => !low || a.label.toLowerCase().includes(low));

    const chItems = channels
      .filter((c) => !low || c.name.toLowerCase().includes(low) || (c.description || '').toLowerCase().includes(low))
      .slice(0, 6)
      .map((c) => ({
        key: `ch_${c.id}`,
        label: `#${c.name}`,
        hint: t(lang, 'hintChannel'),
        icon: 'hash',
        run: () => onOpenChannel(c.id),
      }));

    // Where an entry came from, shown beside its result so the field stays useful.
    const sourceLabel = (source?: string) => {
      const known: Record<string, MessageKey> = {
        'desktop-memo': 'sourceThisPc',
        'lan-memo': 'sourceOtherDevice',
        'obsidian-import': 'sourceObsidian',
        'daily-entry': 'sourceDaily',
      };
      const value = String(source || '').trim();
      if (!value || value === 'memo' || value === 'note') return '';
      return known[value] ? t(lang, known[value]) : value;
    };
    const withSource = (hint: string, source?: string) => {
      const label = sourceLabel(source);
      return label ? `${hint} · ${label}` : hint;
    };

    const noteItems = notes
      .filter((n) => !low || n.title.toLowerCase().includes(low) || n.body.toLowerCase().includes(low) || String(n.source || "").toLowerCase().includes(low))
      .slice(0, 5)
      .map((n) => ({
        key: `note_${n.id}`,
        label: n.title,
        hint: withSource(t(lang, 'hintNote'), n.source),
        icon: 'note',
        run: () => onOpenNote(n.id),
      }));

    const docItems = docs
      .filter((d) => !low || d.title.toLowerCase().includes(low) || d.excerpt.toLowerCase().includes(low) || d.folder.toLowerCase().includes(low))
      .slice(0, 5)
      .map((d) => ({
        key: `doc_${d.id}`,
        label: d.title,
        hint: d.folder ? `${t(lang, 'docs')} · ${d.folder}` : t(lang, 'docs'),
        icon: 'doc',
        run: () => onOpenDoc(d.id),
      }));

    const cvItems = canvases
      .filter((c) => !low || c.title.toLowerCase().includes(low))
      .slice(0, 4)
      .map((c) => ({
        key: `cv_${c.id}`,
        label: c.title,
        hint: t(lang, 'hintCanvas'),
        icon: 'canvas',
        run: () => onOpenCanvas(c.id),
      }));

    const mItems = memoHits.map((m) => ({
      key: `memo_${m.id}`,
      label: entryText(starterMemo(lang, m)).replace(/\s+/g, ' ').slice(0, 68) || m.attachments?.[0]?.name || m.date,
      hint: withSource(`#${channels.find(c => c.id === m.channel)?.name || m.channel}`, m.source),
      icon: 'memo',
      run: () => onOpenChannel(m.channel, m.id),
    }));

    return [...chItems, ...docItems, ...noteItems, ...cvItems, ...mItems, ...actions];
  }, [q, lang, channels, notes, docs, canvases, memoHits, onTogglePen, onOpenCalendar, onCopyLlmBundle, onOpenChannel, onOpenNote, onOpenDoc, onOpenCanvas]);

  if (!open) return null;

  const exec = (item: (typeof items)[number]) => {
    item.run();
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ alignItems: 'flex-start', paddingTop: '12vh' }}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: 'min(540px, 100%)' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 16px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <Search size={16} style={{ color: 'var(--accent)' }} />
          <input
            autoFocus
            placeholder={t(lang, 'palettePh')}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIdx((i) => (i + 1) % Math.max(1, items.length));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIdx((i) => (i - 1 + Math.max(1, items.length)) % Math.max(1, items.length));
              }
              if (e.key === 'Enter' && items[idx]) {
                exec(items[idx]);
              }
            }}
            style={{
              flex: 1,
              border: 0,
              outline: 0,
              background: 'transparent',
              fontSize: 14,
              color: 'var(--text-primary)',
            }}
          />
          <span className="kbd">Esc</span>
        </div>

        <div style={{ maxHeight: 360, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {items.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
              {t(lang, 'noMatches')}
            </div>
          ) : (
            items.map((it, i) => (
              <button
                key={it.key}
                type="button"
                className={`ac-item ${i === idx ? 'active' : ''}`}
                style={{ padding: '8px 10px' }}
                onMouseEnter={() => setIdx(i)}
                onClick={() => exec(it)}
              >
                {it.icon === 'hash' && <Hash size={14} style={{ color: 'var(--accent)' }} />}
                {it.icon === 'note' && <FileText size={14} style={{ color: 'var(--violet)' }} />}
                {it.icon === 'doc' && <FilePen size={14} style={{ color: 'var(--emerald)' }} />}
                {it.icon === 'canvas' && <Network size={14} style={{ color: 'var(--sky)' }} />}
                {it.icon === 'share' && <Share2 size={14} style={{ color: 'var(--accent)' }} />}
                {it.icon === 'pen' && <PenTool size={14} style={{ color: 'var(--emerald)' }} />}
                {it.icon === 'cal' && <CalendarDays size={14} style={{ color: 'var(--accent)' }} />}
                {it.icon === 'copy' && <Copy size={14} style={{ color: 'var(--text-secondary)' }} />}
                {it.icon === 'memo' && <Sparkles size={13} style={{ color: 'var(--text-muted)' }} />}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.label}</span>
                <span style={{ marginLeft: 'auto', flexShrink: 0, whiteSpace: 'nowrap', fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                  {it.hint}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
