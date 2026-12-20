import React from 'react';
import { FolderPlus, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { Category, UILanguage } from '../types';
import { t } from '../lib/i18n';

interface CategoryContextMenuProps {
  lang: UILanguage;
  category: Category | null;
  canDelete: boolean;
  x: number;
  y: number;
  onClose: () => void;
  onNewChannel: (categoryId: string) => void;
  onRename: (cat: Category) => void;
  onCreateCategory: () => void;
  onDelete: (cat: Category) => void;
  onRefresh?: () => void;
}

export const CategoryContextMenu: React.FC<CategoryContextMenuProps> = ({
  lang,
  category,
  canDelete,
  x,
  y,
  onClose,
  onNewChannel,
  onRename,
  onCreateCategory,
  onDelete,
  onRefresh,
}) => {
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  React.useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const place = () => {
      const left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8));
      const top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [x, y, lang, category]);

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onScroll = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'n') { onClose(); onCreateCategory(); }
      else if (category && k === 'r') { onClose(); onRename(category); }
      else if (category && canDelete && (e.key === 'Backspace' || e.key === 'Delete')) {
        onClose();
        onDelete(category);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [category, canDelete, onClose, onCreateCategory, onRename, onDelete]);

  return (
    <div
      ref={menuRef}
      className="ctx-menu"
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
    >
      {category ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => { onClose(); onNewChannel(category.id); }}
          >
            <Plus size={14} className="ctx-ico" />
            <span>{t(lang, 'newChannel')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => { onClose(); onRename(category); }}
          >
            <Pencil size={14} className="ctx-ico" />
            <span>{t(lang, 'renameCategory')}</span>
            <span className="ctx-key">R</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => { onClose(); onCreateCategory(); }}
          >
            <FolderPlus size={14} className="ctx-ico" />
            <span>{t(lang, 'newCategory')}</span>
            <span className="ctx-key">N</span>
          </button>
          <div className="ctx-sep" />
          <button
            type="button"
            role="menuitem"
            className="ctx-item danger"
            disabled={!canDelete}
            title={!canDelete ? t(lang, 'keepOneCategory') : undefined}
            style={!canDelete ? { opacity: 0.45, cursor: 'default' } : undefined}
            onClick={() => {
              if (!canDelete) return;
              onClose();
              onDelete(category);
            }}
          >
            <Trash2 size={14} className="ctx-ico" />
            <span>{t(lang, 'deleteCategory')}</span>
            <span className="ctx-key">Del</span>
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => { onClose(); onCreateCategory(); }}
          >
            <FolderPlus size={14} className="ctx-ico" />
            <span>{t(lang, 'newCategory')}</span>
            <span className="ctx-key">N</span>
          </button>
          {onRefresh && (
            <>
              <div className="ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="ctx-item"
                onClick={() => { onClose(); onRefresh(); }}
              >
                <RefreshCw size={14} className="ctx-ico" />
                <span>{t(lang, 'refreshStream')}</span>
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
};
