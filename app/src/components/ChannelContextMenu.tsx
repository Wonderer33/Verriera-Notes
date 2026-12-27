import { RoomMark } from './RoomEditor';
import React from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  FolderInput,
  FolderOpen,
  GitFork,
  Mail,
  MailOpen,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Share2,
  Trash2,
} from 'lucide-react';
import type { Category, Channel, UILanguage } from '../types';
import { t } from '../lib/i18n';
import { keyLetter } from '../lib/keys';
import type { Step } from '../lib/roomOrder';
import { StepItems } from './CategoryContextMenu';

interface ChannelContextMenuProps {
  lang: UILanguage;
  channel?: Channel;
  onShare: () => void;
  onCopyLlm: () => void;
  categories: Category[];
  x: number;
  y: number;
  onClose: () => void;
  onOpenNewWindow: (ch: Channel) => void;
  /** Only on the PC that holds the vault. */
  onOpenInExplorer?: (ch: Channel) => void;
  onCopyMarkdown: (ch: Channel) => void;
  onDownloadMarkdown: (ch: Channel) => void;
  onShareRoom: (ch: Channel) => void;
  onTogglePin: (ch: Channel) => void;
  onToggleUnread: (ch: Channel) => void;
  onRename: (ch: Channel) => void;
  onMove: (ch: Channel, categoryId: string) => void;
  onFork: (ch: Channel) => void;
  onClearMemos: (ch: Channel) => void;
  onToggleArchive: (ch: Channel) => void;
  onDelete: (ch: Channel) => void;
  /** Which way the room can still move inside its category. */
  steps?: { up: boolean; down: boolean };
  onStep?: (ch: Channel, step: Step) => void;
}

export const ChannelContextMenu: React.FC<ChannelContextMenuProps> = ({
  lang,
  channel,
  categories,
  x,
  y,
  onClose,
  onOpenNewWindow,
  onOpenInExplorer,
  onCopyMarkdown,
  onDownloadMarkdown,
  onShare,
  onCopyLlm,
  onShareRoom,
  onTogglePin,
  onToggleUnread,
  onRename,
  onMove,
  onFork,
  onClearMemos,
  onToggleArchive,
  onDelete,
  steps,
  onStep,
}) => {
  const [sub, setSub] = React.useState<'open' | 'move' | 'more' | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  const [flipSubLeft, setFlipSubLeft] = React.useState(false);
  React.useLayoutEffect(() => {
    const menu = menuRef.current!;
    const place = () => {
      const left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8));
      menu.style.left = left + 'px';
      menu.style.top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)) + 'px';
      setFlipSubLeft(left + menu.offsetWidth + 200 > window.innerWidth);
      const child = menu.querySelector<HTMLElement>('.ctx-submenu');
      if (child) {
        child.style.marginTop = '0';
        const overflow = child.getBoundingClientRect().bottom + 8 - window.innerHeight;
        if (overflow > 0) child.style.marginTop = -overflow + 'px';
      }
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [x, y, lang, channel, sub]);

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (!channel || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = keyLetter(e);
      if (sub === 'open' && (k === '1' || k === '2' || k === '3')) {
        (k === '1' ? onOpenNewWindow : k === '2' ? onOpenInExplorer : onCopyMarkdown)?.(channel);
        onClose();
      } else if (k === 'p') { onTogglePin(channel); onClose(); }
      else if (k === 'u') { onToggleUnread(channel); onClose(); }
      else if (k === 'r') { onRename(channel); onClose(); }
      else if (k === 'f') { onFork(channel); onClose(); }
      else if (k === 'a') { onToggleArchive(channel); onClose(); }
      else if (e.key === 'Backspace' || e.key === 'Delete') { onDelete(channel); onClose(); }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [channel, sub, onClose, onTogglePin, onToggleUnread, onRename, onFork, onToggleArchive, onDelete, onOpenNewWindow, onOpenInExplorer, onCopyMarkdown]);

  return (
    <div
      ref={menuRef}
      className="ctx-menu"
      role="menu"
    >
      <button type="button" className="ctx-item" title={t(lang, 'shareModalTitle')} onClick={() => { onClose(); onShare(); }}>
        <Share2 size={14} className="ctx-ico" />
        <span>{t(lang, 'shareBtn')}</span>
      </button>
      <button type="button" className="ctx-item" title={t(lang, 'copyLlmBtn')} onClick={() => { onClose(); onCopyLlm(); }}>
        <Copy size={14} className="ctx-ico" />
        <span>{t(lang, 'llmBundle')}</span>
      </button>
      {channel && <>
        <div className="ctx-sep" />
        {/* Open in > */}
        <div
          className="ctx-row-wrap"
          onMouseEnter={() => setSub('open')}
          onMouseLeave={() => setSub((s) => (s === 'open' ? null : s))}
        >
          <button type="button" className={`ctx-item ${sub === 'open' ? 'hover' : ''}`}>
            <ExternalLink size={14} className="ctx-ico" />
            <span>{t(lang, 'openIn')}</span>
            <ChevronRight size={13} className="ctx-right" />
          </button>
          {sub === 'open' && (
            <div className={`ctx-submenu ${flipSubLeft ? 'left' : ''}`}>
              <button type="button" className="ctx-item" onClick={() => { onOpenNewWindow(channel); onClose(); }}>
                <ExternalLink size={13} className="ctx-ico" />
                <span>{t(lang, 'newWindow')}</span>
                <span className="ctx-key">1</span>
              </button>
              {onOpenInExplorer && <button type="button" className="ctx-item" onClick={() => { onOpenInExplorer(channel); onClose(); }}>
                <FolderOpen size={13} className="ctx-ico" />
                <span>{t(lang, 'explorerVault')}</span>
                <span className="ctx-key">2</span>
              </button>}
              <button type="button" className="ctx-item" onClick={() => { onCopyMarkdown(channel); onClose(); }}>
                <Copy size={13} className="ctx-ico" />
                <span>{t(lang, 'copyMd')}</span>
                <span className="ctx-key">3</span>
              </button>
            </div>
          )}
        </div>

        <button type="button" className="ctx-item" onClick={() => { onTogglePin(channel); onClose(); }}>
          {channel.pinned ? <PinOff size={14} className="ctx-ico" /> : <Pin size={14} className="ctx-ico" />}
          <span>{channel.pinned ? t(lang, 'unpin') : t(lang, 'pin')}</span>
          <span className="ctx-key">P</span>
        </button>

        <button type="button" className="ctx-item" onClick={() => { onToggleUnread(channel); onClose(); }}>
          {channel.unread ? <MailOpen size={14} className="ctx-ico" /> : <Mail size={14} className="ctx-ico" />}
          <span>{channel.unread ? t(lang, 'markRead') : t(lang, 'markUnread')}</span>
          <span className="ctx-key">U</span>
        </button>

        <button type="button" className="ctx-item" onClick={() => { onRename(channel); onClose(); }}>
          <Pencil size={14} className="ctx-ico" />
          <span>{t(lang, 'editRoom')}</span>
          <span className="ctx-key">R</span>
        </button>

        <div className="ctx-sep" />

        {/* Move > */}
        <div
          className="ctx-row-wrap"
          onMouseEnter={() => setSub('move')}
          onMouseLeave={() => setSub((s) => (s === 'move' ? null : s))}
        >
          <button type="button" className={`ctx-item ${sub === 'move' ? 'hover' : ''}`}>
            <FolderInput size={14} className="ctx-ico" />
            <span>{t(lang, 'move')}</span>
            <ChevronRight size={13} className="ctx-right" />
          </button>
          {sub === 'move' && (
            <div className={`ctx-submenu ${flipSubLeft ? 'left' : ''}`}>
              {!channel.archived && onStep && (
                <>
                  <StepItems lang={lang} size={13} steps={steps || { up: false, down: false }}
                    onStep={(step) => { onStep(channel, step); onClose(); }} />
                  <div className="ctx-sep" />
                  <div className="ctx-label">{t(lang, 'moveToCategory')}</div>
                </>
              )}
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className="ctx-item"
                  disabled={cat.id === channel.category}
                  style={cat.id === channel.category ? { opacity: 0.45 } : undefined}
                  onClick={() => { onMove(channel, cat.id); onClose(); }}
                >
                  <RoomMark icon={cat.icon || "dot"} color={cat.color} />
                  <span>{cat.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <button type="button" className="ctx-item" onClick={() => { onFork(channel); onClose(); }}>
          <GitFork size={14} className="ctx-ico" />
          <span>{t(lang, 'fork')}</span>
          <span className="ctx-key">F</span>
        </button>

        {/* More > */}
        <div
          className="ctx-row-wrap"
          onMouseEnter={() => setSub('more')}
          onMouseLeave={() => setSub((s) => (s === 'more' ? null : s))}
        >
          <button type="button" className={`ctx-item ${sub === 'more' ? 'hover' : ''}`}>
            <MoreHorizontal size={14} className="ctx-ico" />
            <span>{t(lang, 'more')}</span>
            <ChevronRight size={13} className="ctx-right" />
          </button>
          {sub === 'more' && (
            <div className={`ctx-submenu ${flipSubLeft ? 'left' : ''}`}>
              <button type="button" className="ctx-item" onClick={() => { onShareRoom(channel); onClose(); }}>
                <Share2 size={13} className="ctx-ico" style={{ color: 'var(--accent)' }} />
                <span>{t(lang, 'shareRoomPack')}</span>
              </button>
              <button type="button" className="ctx-item" onClick={() => {
                const link = document.createElement('a');
                link.href = '/api/channels/' + encodeURIComponent(channel.id) + '/export?format=zip';
                link.download = channel.id + '.zip';
                link.click();
                onClose();
              }}>
                <Download size={13} className="ctx-ico" />
                <span>{t(lang, 'exportZip')}</span>
              </button>
              <button type="button" className="ctx-item" onClick={() => { onDownloadMarkdown(channel); onClose(); }}>
                <Download size={13} className="ctx-ico" />
                <span>{t(lang, 'exportMd')}</span>
              </button>
              <button type="button" className="ctx-item" onClick={() => { onClearMemos(channel); onClose(); }}>
                <Eraser size={13} className="ctx-ico" />
                <span>{t(lang, 'clearAllMemos')}</span>
              </button>
            </div>
          )}
        </div>

        <div className="ctx-sep" />

        <button type="button" className="ctx-item" onClick={() => { onToggleArchive(channel); onClose(); }}>
          {channel.archived ? <ArchiveRestore size={14} className="ctx-ico" /> : <Archive size={14} className="ctx-ico" />}
          <span>{channel.archived ? t(lang, 'restore') : t(lang, 'archive')}</span>
          <span className="ctx-key">A</span>
        </button>

        <button type="button" className="ctx-item danger" onClick={() => { onDelete(channel); onClose(); }}>
          <Trash2 size={14} className="ctx-ico" />
          <span>{t(lang, 'delete')}</span>
          <span className="ctx-key">Backspace</span>
        </button>
      </>}
    </div>
  );
};
