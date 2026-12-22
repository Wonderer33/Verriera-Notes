import React from 'react';
import { ExternalLink, FileText, Hash, Sparkles } from 'lucide-react';
import { DAY_MARK, parseTasks } from '../lib/tasks';

interface MarkdownProps {
  text: string;
  onWikilink?: (target: string) => void;
  onTag?: (tag: string) => void;
  onChannel?: (slug: string) => void;
  onToggleTask?: (lineIndex: number) => void;
}

/** Text hidden behind a bar until it is clicked, like a Discord spoiler. */
const Spoiler: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [open, setOpen] = React.useState(false);
  const toggle = (e: React.SyntheticEvent) => {
    e.stopPropagation();
    setOpen((v) => !v);
  };
  return (
    <span
      className={`md-spoiler ${open ? 'open' : ''}`}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={toggle}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle(e);
        }
      }}
    >
      <span className="md-spoiler-text">{children}</span>
    </span>
  );
};

export function renderInline(
  line: string,
  opts: Omit<MarkdownProps, 'text' | 'onToggleTask'>,
  keyPrefix: string
): React.ReactNode[] {
  // Match wikilinks, inline code, spoilers, bold italic, bold, italic, underline (__x__ or <u>x</u>),
  // strikethrough, URLs, #tags (any alphabet, as in offlineStore)
  const tokenRe =
    /(\[\[[^\]]+\]\]|\[\^[^\]\s]+\](?!:)|`[^`]+`|\|\|(?!\s)[^\n]*?[^\s|]\|\||\*\*\*[^\s*](?:[^*\n]*?[^\s*])?\*\*\*|\*\*[^\s*](?:(?:[^*\n]|\*(?!\*))*?[^\s*])?\*\*|\*[^\s*](?:[^*\n]*?[^\s*])?\*|(?<!\w)__[^\s_](?:[^\n]*?[^\s_])?__(?!\w)|<u>[^\n]+?<\/u>|~~[^\s~](?:[^\n]*?[^\s~])?~~|https?:\/\/[^\s<>()]+|(?<![\p{L}\p{N}_&/])#[\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;
  const parts: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) {
      parts.push(line.slice(last, m.index));
    }
    const tok = m[0];
    const k = `${keyPrefix}_${idx++}`;

    if (tok.startsWith('[[')) {
      const inner = tok.slice(2, -2);
      const [target, alias] = inner.split('|').map((s) => s.trim());
      parts.push(
        <button
          key={k}
          type="button"
          className="wikilink-chip"
          onClick={(e) => {
            e.stopPropagation();
            opts.onWikilink?.(target);
          }}
        >
          <FileText size={11} />
          {alias || target}
        </button>
      );
    } else if (tok.startsWith('[^')) {
      parts.push(<sup key={k}>{tok.slice(2, -1)}</sup>);
    } else if (tok.startsWith('`')) {
      parts.push(<code key={k}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith('||')) {
      parts.push(<Spoiler key={k}>{renderInline(tok.slice(2, -2), opts, k)}</Spoiler>);
    } else if (tok.startsWith('***')) {
      parts.push(<strong key={k}><em>{renderInline(tok.slice(3, -3), opts, k)}</em></strong>);
    } else if (tok.startsWith('**')) {
      parts.push(<strong key={k}>{renderInline(tok.slice(2, -2), opts, k)}</strong>);
    } else if (tok.startsWith('__')) {
      parts.push(<u key={k}>{renderInline(tok.slice(2, -2), opts, k)}</u>);
    } else if (tok.startsWith('<u>')) {
      parts.push(<u key={k}>{renderInline(tok.slice(3, -4), opts, k)}</u>);
    } else if (tok.startsWith('~~')) {
      parts.push(<s key={k}>{renderInline(tok.slice(2, -2), opts, k)}</s>);
    } else if (tok.startsWith('*')) {
      parts.push(<em key={k}>{renderInline(tok.slice(1, -1), opts, k)}</em>);
    } else if (tok.startsWith('http://') || tok.startsWith('https://')) {
      parts.push(
        <a
          key={k}
          href={tok}
          target="_blank"
          rel="noreferrer"
          style={{ color: 'var(--sky)', textDecoration: 'none' }}
          onClick={(e) => e.stopPropagation()}
        >
          {tok.length > 52 ? `${tok.slice(0, 49)}…` : tok}
        </a>
      );
    } else if (tok.startsWith('#')) {
      const tag = tok.slice(1);
      if (/^\d+$/.test(tag)) {
        parts.push(tok);
      } else {
        parts.push(
          <button
            key={k}
            type="button"
            className="tag-chip"
            style={{ marginLeft: 1, marginRight: 2, padding: '0px 6px', fontSize: 11.5 }}
            onClick={(e) => {
              e.stopPropagation();
              opts.onTag?.(tag);
            }}
          >
            #{tag}
          </button>
        );
      }
    }
    last = m.index + tok.length;
  }
  if (last < line.length) {
    parts.push(line.slice(last));
  }
  return parts;
}

export const MarkdownView: React.FC<MarkdownProps> = ({
  text,
  onWikilink,
  onTag,
  onChannel,
  onToggleTask,
}) => {
  const lines = (text || '').split('\n');
  const elements: React.ReactNode[] = [];
  const tasks = new Map(/\[[ xX]\]/.test(text || '') ? parseTasks(text).map((x) => [x.line, x]) : []);
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3);
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      elements.push(
        <pre key={`code_${i}`}>
          <code data-lang={lang}>{buf.join('\n')}</code>
        </pre>
      );
      i++;
      continue;
    }

    // Small text (Discord's -# subtext)
    const sm = line.match(/^-#\s+(.*)$/);
    if (sm) {
      elements.push(
        <p key={`sm_${i}`} className="md-subtext">{renderInline(sm[1], { onWikilink, onTag, onChannel }, `sm_${i}`)}</p>
      );
      i++;
      continue;
    }

    // Heading
    const hm = line.match(/^(#{1,3})\s+(.*)$/);
    if (hm) {
      const Tag = hm[1].length === 1 ? 'h1' : hm[1].length === 2 ? 'h2' : 'h3';
      elements.push(
        <Tag key={`h_${i}`}>{renderInline(hm[2], { onWikilink, onTag, onChannel }, `h_${i}`)}</Tag>
      );
      i++;
      continue;
    }

    // Task checkbox
    const tm = line.match(/^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (tm) {
      const lineIdx = i;
      // A daily task is ticked only for the day it was done, so ask the task rules.
      const task = tasks.get(i);
      const done = task ? task.done : tm[2].toLowerCase() === 'x';
      elements.push(
        <div key={`t_${i}`} className={`task-row ${done ? 'done' : ''}`} style={{ paddingLeft: tm[1].length * 8 }}>
          <input
            type="checkbox"
            checked={done}
            onChange={() => onToggleTask?.(lineIdx)}
          />
          <span>{renderInline(task?.tag === 'daily' ? tm[3].replace(DAY_MARK, '') : tm[3], { onWikilink, onTag, onChannel }, `t_${i}`)}</span>
        </div>
      );
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      const qBuf: string[] = [];
      while (i < lines.length && lines[i].startsWith('> ')) {
        qBuf.push(lines[i].slice(2));
        i++;
      }
      elements.push(
        <blockquote key={`q_${i}`}>
          {qBuf.map((ql, qi) => (
            <p key={qi}>{renderInline(ql, { onWikilink, onTag, onChannel }, `q_${i}_${qi}`)}</p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Bullet list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: { txt: string; key: number }[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]) && !/^\s*[-*]\s+\[[ xX]\]/.test(lines[i])) {
        items.push({ txt: lines[i].replace(/^\s*[-*]\s+/, ''), key: i });
        i++;
      }
      elements.push(
        <ul key={`ul_${i}`}>
          {items.map((it) => (
            <li key={it.key}>{renderInline(it.txt, { onWikilink, onTag, onChannel }, `li_${it.key}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Numbered list
    const om = line.match(/^\s*(\d{1,9})[.)]\s+/);
    if (om) {
      const items: { txt: string; key: number }[] = [];
      while (i < lines.length && /^\s*\d{1,9}[.)]\s+/.test(lines[i])) {
        items.push({ txt: lines[i].replace(/^\s*\d{1,9}[.)]\s+/, ''), key: i });
        i++;
      }
      elements.push(
        <ol key={`ol_${i}`} start={Number(om[1]) || 1}>
          {items.map((it) => (
            <li key={it.key}>{renderInline(it.txt, { onWikilink, onTag, onChannel }, `oli_${it.key}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    elements.push(
      <p key={`p_${i}`}>{renderInline(line, { onWikilink, onTag, onChannel }, `p_${i}`)}</p>
    );
    i++;
  }

  return <div className="md-body">{elements}</div>;
};
