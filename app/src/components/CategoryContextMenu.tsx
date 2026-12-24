import React from 'react';
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, FolderPlus, ListTodo, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { Category, UILanguage } from '../types';
import { t, type MessageKey } from '../lib/i18n';
import { keyLetter } from '../lib/keys';
import type { Step } from '../lib/roomOrder';

interface CategoryContextMenuProps {
  lang: UILanguage;
  category: Category | null;
  canDelete: boolean;
  x: number;
  y: number;
  onClose: () => void;
  onNewChannel: (categoryId: string) => void;
  onRename: (cat: Category) => void;
  hasTodoList?: boolean;
  /** Open this section's to-do list, or add one. */
  onTodoList?: (cat: Category) => void;
  onCreateCategory: () => void;
  onDelete: (cat: Category) => void;
  onRefresh?: () => void;
  /** Which way the category can still move in the list. */
  steps?: { up: boolean; down: boolean };
  onStep?: (cat: Category, step: Step) => void;
}

/** Move to top / Move up / Move down / Move to bottom, greyed out where it can't go further. */
export function StepItems({ lang, steps, onStep, size = 14 }: {
  lang: UILanguage; steps: { up: boolean; down: boolean }; onStep: (step: Step) => void; size?: number;
}) {
  const rows: [Step, React.ReactNode, MessageKey, boolean][] = [
    ['top', <ArrowUpToLine size={size} />, 'moveToTop', steps.up],
    ['up', <ArrowUp size={size} />, 'moveUp', steps.up],
    ['down', <ArrowDown size={size} />, 'moveDown', steps.down],
    ['bottom', <ArrowDownToLine size={size} />, 'moveToBottom', steps.down],
  ];
  return <>
    {rows.map(([step, icon, label, ok]) => (
      <button
        key={step}
        type="button"
        role="menuitem"
        className="ctx-item"
        disabled={!ok}
        style={ok ? undefined : { opacity: 0.45, cursor: 'default' }}
        onClick={() => { if (ok) onStep(step); }}
      >
        <span className="ctx-ico" aria-hidden="true">{icon}</span>
        <span>{t(lang, label)}</span>
      </button>
    ))}
  </>;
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
  hasTodoList,
  onTodoList,
  onCreateCategory,
  onDelete,
  onRefresh,
  steps,
  onStep,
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
      const k = keyLetter(e);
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
          {onTodoList && (
            <button type="button" role="menuitem" className="ctx-item" onClick={() => { onClose(); onTodoList(category); }}>
              <ListTodo size={14} className="ctx-ico" />
              <span>{t(lang, hasTodoList ? 'todoOpenList' : 'todoAddList')}</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => { onClose(); onRename(category); }}
          >
            <Pencil size={14} className="ctx-ico" />
            <span>{t(lang, 'editGroup')}</span>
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
          {steps && onStep && (
            <>
              <div className="ctx-sep" />
              <StepItems lang={lang} steps={steps} onStep={(step) => { onClose(); onStep(category, step); }} />
            </>
          )}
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
