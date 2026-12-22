import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface MenuItem {
  key: string;
  label: string;
  icon: React.ReactNode;
  run?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Opens a second page of rows in the same menu, with a Back row at the top. */
  submenu?: MenuEntry[];
}

/** A row in the menu, or 'sep' for a divider line. */
export type MenuEntry = MenuItem | 'sep';

interface EntryContextMenuProps {
  x: number;
  y: number;
  items: MenuEntry[];
  label: string;
  backLabel: string;
  /** Open upwards from y, for a button at the bottom of the screen. */
  above?: boolean;
  onClose: () => void;
}

/** Right-click menu for a Stream entry: placed at the pointer, kept on screen, keyboard friendly. */
export const EntryContextMenu: React.FC<EntryContextMenuProps> = ({ x, y, items, label, backLabel, above, onClose }) => {
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  // Keys of the submenus opened, in order; the last one is the page shown.
  const [path, setPath] = React.useState<string[]>([]);
  const fromKeyboard = React.useRef(false);

  const pages: { title: string; items: MenuEntry[] }[] = [{ title: label, items }];
  for (const key of path) {
    const parent = pages[pages.length - 1].items.find((it): it is MenuItem => it !== 'sep' && it.key === key);
    if (!parent?.submenu) break;
    pages.push({ title: parent.label, items: parent.submenu });
  }
  const page = pages[pages.length - 1];
  const depth = pages.length - 1;

  React.useLayoutEffect(() => {
    const menu = menuRef.current!;
    menu.style.left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    const top = above ? y - menu.offsetHeight : y;
    menu.style.top = Math.max(8, Math.min(top, window.innerHeight - menu.offsetHeight - 8)) + 'px';
    menu.scrollTop = 0;
    const first = menu.querySelector<HTMLButtonElement>(depth ? '.ctx-item:not(.ctx-back):not(:disabled)' : '.ctx-item:not(:disabled)');
    if (fromKeyboard.current && first) first.focus({ preventScroll: true });
    else menu.focus({ preventScroll: true });
  }, [x, y, above, depth, path.join('/')]);

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onScroll = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const goBack = () => setPath((p) => p.slice(0, -1));

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && depth) {
      e.preventDefault();
      fromKeyboard.current = true;
      goBack();
      return;
    }
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      onClose();
      return;
    }
    if ((e.key === 'ArrowLeft' || e.key === 'Backspace') && depth) {
      e.preventDefault();
      fromKeyboard.current = true;
      goBack();
      return;
    }
    if (e.key === 'ArrowRight') {
      const key = (document.activeElement as HTMLElement | null)?.dataset.submenu;
      if (key) {
        e.preventDefault();
        fromKeyboard.current = true;
        setPath((p) => [...p, key]);
      }
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('.ctx-item:not(:disabled)') || []);
    if (!buttons.length) return;
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? buttons.length - 1
      : e.key === 'ArrowDown' ? (at + 1) % buttons.length
      : (at <= 0 ? buttons.length : at) - 1;
    buttons[next].focus();
  };

  return (
    <div
      ref={menuRef}
      className="ctx-menu entry-menu"
      role="menu"
      aria-label={page.title}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {depth > 0 && (
        <>
          <button
            type="button"
            className="ctx-item ctx-back"
            aria-label={`${backLabel}: ${pages[depth - 1].title}`}
            onClick={(e) => {
              fromKeyboard.current = e.detail === 0;
              goBack();
            }}
          >
            <span className="ctx-ico" aria-hidden="true"><ChevronLeft size={14} /></span>
            <span>{page.title}</span>
          </button>
          <div className="ctx-sep" role="separator" />
        </>
      )}
      {page.items.map((item, i) =>
        item === 'sep' ? (
          <div key={`sep-${i}`} className="ctx-sep" role="separator" />
        ) : (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            className={`ctx-item ${item.danger ? 'danger' : ''}`}
            disabled={item.disabled}
            aria-haspopup={item.submenu ? 'menu' : undefined}
            data-submenu={item.submenu ? item.key : undefined}
            onClick={(e) => {
              if (item.submenu) {
                // A click with detail 0 came from Enter or Space.
                fromKeyboard.current = e.detail === 0;
                setPath((p) => [...p, item.key]);
                return;
              }
              onClose();
              item.run?.();
            }}
          >
            <span className="ctx-ico" aria-hidden="true">{item.icon}</span>
            <span>{item.label}</span>
            {item.submenu && <ChevronRight size={13} className="ctx-right" aria-hidden="true" />}
          </button>
        )
      )}
    </div>
  );
};

/** Copy text, also on plain-HTTP pages (like a phone on the local network) where the clipboard API is missing. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall back below */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}
