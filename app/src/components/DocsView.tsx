import React from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Files,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { DOC_UPLOAD_ACCEPT, DocFileError, UnsupportedFileError, readDocFile } from '../lib/docFiles';
import { localeOf, t } from '../lib/i18n';
import { useColumnResize } from '../lib/useColumnResize';
import type { Doc, DocSummary, DocsLibrary, UILanguage } from '../types';
import { appConfirm, appPrompt } from './AppDialog';
import { DocEditor, fill } from './DocEditor';
import { EntryContextMenu, type MenuEntry } from './EntryContextMenu';
import { fieldMenuItems, menuPoint } from './textMenu';

/** '' = all docs, TRASH = the Trash, anything else = a folder path. */
export const DOCS_ALL = '';
export const DOCS_TRASH = '\u0000trash';

const LIST_MIN_WIDTH = 220;
const LIST_MAX_WIDTH = 640;
const LIST_COLLAPSED_KEY = 'atrium.docsListCollapsed';

const folderLabel = (folder: string) => folder.split('/').pop() || folder;

export function relativeDate(iso: string, lang: UILanguage): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString(localeOf(lang), { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(localeOf(lang), { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

// ---------------------------------------------------------------- sidebar (folders + Trash)

interface SidebarProps {
  lang: UILanguage;
  lib: DocsLibrary | null;
  selection: string;
  onSelect: (selection: string) => void;
  onLibChange: (lib: DocsLibrary) => void;
  onToast: (msg: string) => void;
}

export const DocsSidebar: React.FC<SidebarProps> = ({ lang, lib, selection, onSelect, onLibChange, onToast }) => {
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const folders = lib?.folders ?? [];
  const counts = React.useMemo(() => {
    const map: Record<string, number> = {};
    (lib?.docs ?? []).forEach((d) => { map[d.folder] = (map[d.folder] || 0) + 1; });
    return map;
  }, [lib]);

  const newFolder = async (parent: string) => {
    const name = await appPrompt({ title: t(lang, 'newFolder'), label: t(lang, 'folderName') });
    if (!name?.trim()) return;
    try {
      const res = await api.createDocFolder(parent ? `${parent}/${name}` : name);
      onLibChange(res);
      onSelect(res.folder);
    } catch (err: any) { onToast(err?.message || t(lang, 'folderNameInvalid')); }
  };
  const renameFolder = async (folder: string) => {
    const name = await appPrompt({ title: t(lang, 'renameFolder'), label: t(lang, 'folderName'), defaultValue: folderLabel(folder) });
    if (!name?.trim() || name.trim() === folderLabel(folder)) return;
    try {
      const res = await api.renameDocFolder(folder, name);
      onLibChange(res);
      if (selection === folder || selection.startsWith(folder + '/')) onSelect(res.folder + selection.slice(folder.length));
    } catch (err: any) { onToast(err?.message || t(lang, 'folderNameInvalid')); }
  };
  const deleteFolder = async (folder: string) => {
    const ok = await appConfirm({
      context: <><Folder size={16} aria-hidden />{t(lang, 'docs')}</>,
      title: t(lang, 'deleteNamed').replace('{name}', () => folderLabel(folder)),
      message: t(lang, 'deleteFolderConfirm'),
      cancelText: t(lang, 'cancel'),
      confirmText: t(lang, 'deleteFolder'),
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.deleteDocFolder(folder);
      onLibChange(res);
      if (selection === folder || selection.startsWith(folder + '/')) onSelect(DOCS_ALL);
    } catch (err: any) { onToast(err?.message || t(lang, 'docSaveFailed')); }
  };

  // Right-click: folder actions on a folder, New folder anywhere else in the sidebar.
  const [menu, setMenu] = React.useState<{ x: number; y: number; folder: string } | null>(null);
  const closeMenu = React.useCallback(() => setMenu(null), []);
  const openMenu = (e: React.MouseEvent<HTMLElement>, folder: string) => {
    const at = e.defaultPrevented ? null : menuPoint(e);
    if (!at) return;
    e.preventDefault();
    setMenu({ ...at, folder });
  };
  const menuItems = (folder: string): MenuEntry[] => {
    if (!folder) return [{ key: 'new', label: t(lang, 'newFolder'), icon: <FolderPlus size={14} />, run: () => void newFolder('') }];
    return [
      ...(folder.split('/').length <= 3
        ? [{ key: 'sub', label: t(lang, 'newSubfolder'), icon: <FolderPlus size={14} />, run: () => void newFolder(folder) }]
        : []),
      { key: 'rename', label: t(lang, 'renameFolder'), icon: <Pencil size={14} />, run: () => void renameFolder(folder) },
      'sep',
      { key: 'delete', label: t(lang, 'deleteFolder'), icon: <Trash2 size={14} />, danger: true, run: () => void deleteFolder(folder) },
    ];
  };

  const children = (parent: string) =>
    folders.filter((f) => (parent ? f.startsWith(parent + '/') && !f.slice(parent.length + 1).includes('/') : !f.includes('/')));

  const renderFolder = (folder: string, depth: number): React.ReactNode => {
    const kids = children(folder);
    const open = !collapsed.has(folder);
    return (
      <React.Fragment key={folder}>
        <div className={`docs-folder-row ${selection === folder ? 'active' : ''}`} style={{ paddingLeft: 6 + depth * 14 }} onContextMenu={(e) => openMenu(e, folder)}>
          <button
            type="button"
            className="docs-folder-twisty"
            aria-label={open ? t(lang, 'collapse') : t(lang, 'expand')}
            style={{ visibility: kids.length ? 'visible' : 'hidden' }}
            onClick={() => setCollapsed((prev) => {
              const next = new Set(prev);
              if (next.has(folder)) next.delete(folder); else next.add(folder);
              return next;
            })}
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          <button type="button" className="docs-folder-name" onClick={() => onSelect(folder)} title={folder}>
            {selection === folder ? <FolderOpen size={14} /> : <Folder size={14} />}
            <span>{folderLabel(folder)}</span>
            {counts[folder] ? <span className="docs-count">{counts[folder]}</span> : null}
          </button>
          <span className="docs-folder-actions">
            {depth < 3 && (
              <button type="button" title={t(lang, 'newSubfolder')} aria-label={t(lang, 'newSubfolder')} onClick={() => void newFolder(folder)}>
                <FolderPlus size={12} />
              </button>
            )}
            <button type="button" title={t(lang, 'renameFolder')} aria-label={t(lang, 'renameFolder')} onClick={() => void renameFolder(folder)}>
              <Pencil size={12} />
            </button>
            <button type="button" title={t(lang, 'deleteFolder')} aria-label={t(lang, 'deleteFolder')} onClick={() => void deleteFolder(folder)}>
              <Trash2 size={12} />
            </button>
          </span>
        </div>
        {open && kids.map((k) => renderFolder(k, depth + 1))}
      </React.Fragment>
    );
  };

  return (
    <div className="channels-scroll docs-sidebar" onContextMenu={(e) => openMenu(e, '')}>
      <button type="button" className={`ch-item ${selection === DOCS_ALL ? 'active' : ''}`} onClick={() => onSelect(DOCS_ALL)}>
        <Files size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <span className="ch-name">{t(lang, 'allDocs')}</span>
        <span className="docs-count">{lib?.docs.length ?? ''}</span>
      </button>
      <div className="docs-section-head">
        <span>{t(lang, 'docsFolders')}</span>
        <button type="button" title={t(lang, 'newFolder')} aria-label={t(lang, 'newFolder')} onClick={() => void newFolder('')}>
          <FolderPlus size={13} />
        </button>
      </div>
      {folders.length === 0 && <div className="docs-hint">{t(lang, 'noFoldersYet')}</div>}
      {children('').map((f) => renderFolder(f, 0))}
      <div className="docs-sidebar-gap" />
      <button type="button" className={`ch-item ${selection === DOCS_TRASH ? 'active' : ''}`} onClick={() => onSelect(DOCS_TRASH)}>
        <Trash2 size={14} style={{ flexShrink: 0 }} />
        <span className="ch-name">{t(lang, 'docsTrash')}</span>
        <span className="docs-count">{lib?.trash.length || ''}</span>
      </button>
      {menu && (
        <EntryContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.folder)}
          label={menu.folder ? folderLabel(menu.folder) : t(lang, 'docsFolders')}
          backLabel={t(lang, 'menuBack')}
          onClose={closeMenu}
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------- list + editor

interface ViewProps {
  lang: UILanguage;
  lib: DocsLibrary | null;
  loading: boolean;
  selection: string;
  activeDocId: string | null;
  onSelectDoc: (id: string | null) => void;
  onLibChange: (lib: DocsLibrary) => void;
  onDocSaved: (doc: DocSummary) => void;
  onWikilink: (target: string) => void;
  onToast: (msg: string) => void;
}

export const DocsView: React.FC<ViewProps> = ({
  lang, lib, loading, selection, activeDocId, onSelectDoc, onLibChange, onDocSaved, onWikilink, onToast,
}) => {
  const [query, setQuery] = React.useState('');
  const [openDoc, setOpenDoc] = React.useState<Doc | null>(null);
  const [docError, setDocError] = React.useState<string | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [dragOver, setDragOver] = React.useState(false);
  const uploadRef = React.useRef<HTMLInputElement | null>(null);
  const inTrash = selection === DOCS_TRASH;

  // The doc list can be dragged wider or narrower, like the left sidebar.
  // Leave at least 360px for the page being written.
  const viewRef = React.useRef<HTMLDivElement>(null);
  const [viewWidth, setViewWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const measure = () => setViewWidth(view.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    return () => observer.disconnect();
  }, []);
  const maxListWidth = Math.max(LIST_MIN_WIDTH, Math.min(LIST_MAX_WIDTH, viewWidth - 360));
  const listResize = useColumnResize({
    storageKey: 'atrium.docsListWidth',
    defaultSize: 300,
    min: LIST_MIN_WIDTH,
    max: maxListWidth,
    direction: 'left',
  });
  const listWidth = viewWidth ? Math.min(listResize.size, maxListWidth) : listResize.size;

  // Hide the doc list so the page gets the whole width (desktop only; phones already show one at a time).
  const [listCollapsed, setListCollapsed] = React.useState(() => {
    try { return localStorage.getItem(LIST_COLLAPSED_KEY) === '1'; } catch { return false; }
  });
  const toggleList = () => {
    setListCollapsed((was) => {
      try { localStorage.setItem(LIST_COLLAPSED_KEY, was ? '0' : '1'); } catch {}
      return !was;
    });
  };

  React.useEffect(() => {
    let live = true;
    setDocError(null);
    if (!activeDocId) { setOpenDoc(null); return; }
    if (openDoc?.id === activeDocId) return;
    api.getDoc(activeDocId)
      .then((res) => { if (live) setOpenDoc(res.doc); })
      .catch((err) => { if (live) { setOpenDoc(null); setDocError(err?.message || t(lang, 'docsOffline')); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDocId]);

  const items = React.useMemo(() => {
    const source = inTrash ? lib?.trash ?? [] : (lib?.docs ?? []).filter((d) => selection === DOCS_ALL || d.folder === selection);
    const low = query.trim().toLowerCase();
    return low ? source.filter((d) => d.title.toLowerCase().includes(low) || d.excerpt.toLowerCase().includes(low) || d.tags.some((tag) => tag.toLowerCase().includes(low))) : source;
  }, [lib, selection, inTrash, query]);

  const heading = inTrash ? t(lang, 'docsTrash') : selection === DOCS_ALL ? t(lang, 'allDocs') : folderLabel(selection);

  const createDoc = async () => {
    try {
      const res = await api.createDoc({ title: t(lang, 'untitledDoc'), folder: inTrash ? '' : selection });
      onLibChange(res);
      setOpenDoc(res.doc);
      onSelectDoc(res.doc.id);
      window.setTimeout(() => {
        const titleInput = document.querySelector<HTMLInputElement>('.doc-title');
        titleInput?.focus();
        titleInput?.select();
      }, 50);
    } catch (err: any) { onToast(err?.message || t(lang, 'docsOffline')); }
  };

  // Upload: each .md, .txt, .html or Word file becomes a doc in the folder being viewed.
  const importFiles = async (files: File[]) => {
    if (!files.length || importing) return;
    setImporting(true);
    let lastId: string | null = null;
    let imported = 0;
    for (const file of files) {
      try {
        const parsed = await readDocFile(file);
        const res = await api.createDoc({ title: parsed.title, folder: inTrash ? '' : selection, body: parsed.body });
        onLibChange(res);
        lastId = res.doc.id;
        imported++;
      } catch (err: any) {
        onToast(err instanceof UnsupportedFileError
          ? fill(t(lang, 'importUnsupported'), { name: file.name })
          : fill(t(lang, 'importFailed'), { name: file.name, error: err instanceof DocFileError ? t(lang, err.key) : err?.message || '' }));
      }
    }
    setImporting(false);
    if (lastId) {
      onSelectDoc(lastId);
      onToast(fill(t(lang, 'importedDocs'), { n: imported }));
    }
  };

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types || []).includes('Files');

  const trashDoc = async (id: string) => {
    try {
      const res = await api.trashDoc(id);
      onLibChange(res);
      if (activeDocId === id) onSelectDoc(null);
      onToast(t(lang, 'movedToTrash'));
    } catch (err: any) { onToast(err?.message || t(lang, 'docSaveFailed')); }
  };

  const restoreDoc = async (id: string) => {
    try {
      const res = await api.restoreDoc(id);
      onLibChange(res);
      setOpenDoc(null);
      onSelectDoc(null);
      onToast(fill(t(lang, 'restoredTo'), { folder: res.doc.folder || t(lang, 'docFolderTop') }));
    } catch (err: any) { onToast(err?.message || t(lang, 'docSaveFailed')); }
  };

  const purgeDoc = async (d: DocSummary) => {
    const ok = await appConfirm({
      context: <><FileText size={16} aria-hidden />{t(lang, 'docs')} · {t(lang, 'docsTrash')}</>,
      title: t(lang, 'deleteNamed').replace('{name}', () => d.title),
      message: t(lang, 'deleteForeverConfirm'),
      cancelText: t(lang, 'cancel'),
      confirmText: t(lang, 'deleteForever'),
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.purgeDoc(d.id);
      onLibChange(res);
      if (activeDocId === d.id) onSelectDoc(null);
    } catch (err: any) { onToast(err?.message || t(lang, 'docSaveFailed')); }
  };

  const emptyTrash = async () => {
    const ok = await appConfirm({
      context: <><Files size={16} aria-hidden />{t(lang, 'docs')} · {lib?.trash.length ?? 0}</>,
      title: t(lang, 'emptyTrash'),
      cancelText: t(lang, 'cancel'),
      message: t(lang, 'emptyTrashConfirm'),
      confirmText: t(lang, 'emptyTrash'),
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.emptyDocTrash();
      onLibChange(res);
      onSelectDoc(null);
    } catch (err: any) { onToast(err?.message || t(lang, 'docSaveFailed')); }
  };

  const showEditor = !!activeDocId;
  const trashButton = React.useRef<HTMLButtonElement>(null);
  const editorDoc = openDoc && openDoc.id === activeDocId ? openDoc : null;
  const editorInTrash = !!editorDoc && (lib?.trash ?? []).some((d) => d.id === editorDoc.id);

  // The open doc saves its latest text before it goes to the Trash or to another folder.
  const moveOpenDoc = React.useRef<((folder: string) => Promise<void>) | null>(null);
  const deleteFromList = (id: string) => {
    if (editorDoc?.id === id && trashButton.current) trashButton.current.click();
    else void trashDoc(id);
  };
  const moveDoc = async (d: DocSummary, folder: string) => {
    if (editorDoc?.id === d.id && moveOpenDoc.current) return moveOpenDoc.current(folder);
    try {
      const res = await api.saveDoc(d.id, { folder, expectedUpdated: d.updated });
      onDocSaved(res.doc);
      onToast(fill(t(lang, 'docMovedTo'), { folder: folder || t(lang, 'docFolderTop') }));
    } catch (err: any) { onToast(err?.message || t(lang, 'docSaveFailed')); }
  };
  const refreshList = async () => {
    try { onLibChange(await api.listDocs()); } catch (err: any) { onToast(err?.message || t(lang, 'docsOffline')); }
  };

  // Right-click anywhere in Docs. The page being written has its own menu, in DocEditor.
  const [menu, setMenu] = React.useState<{ x: number; y: number; doc?: DocSummary; field?: HTMLInputElement } | null>(null);
  const closeMenu = React.useCallback(() => setMenu(null), []);
  const openMenu = (e: React.MouseEvent<HTMLElement>, d?: DocSummary) => {
    const at = e.defaultPrevented ? null : menuPoint(e);
    if (!at) return;
    e.preventDefault();
    setMenu({ ...at, doc: d, field: e.target instanceof HTMLInputElement ? e.target : undefined });
  };
  const menuItems = (): MenuEntry[] => {
    if (menu?.field) return fieldMenuItems(menu.field, lang, onToast);
    const d = menu?.doc;
    if (d && inTrash) {
      return [
        { key: 'restore', label: t(lang, 'restore'), icon: <RotateCcw size={14} />, run: () => void restoreDoc(d.id) },
        'sep',
        { key: 'purge', label: t(lang, 'deleteForever'), icon: <Trash2 size={14} />, danger: true, run: () => void purgeDoc(d) },
      ];
    }
    if (d) {
      return [
        {
          key: 'move',
          label: t(lang, 'moveToFolder'),
          icon: <FolderInput size={14} />,
          disabled: !lib?.folders.length,
          submenu: ['', ...(lib?.folders ?? [])].map((f) => ({
            key: `to:${f}`,
            label: f ? f.split('/').join(' › ') : t(lang, 'docFolderTop'),
            icon: <Folder size={14} />,
            disabled: f === d.folder,
            run: () => void moveDoc(d, f),
          })),
        },
        'sep',
        { key: 'trash', label: t(lang, 'moveToTrash'), icon: <Trash2 size={14} />, danger: true, run: () => deleteFromList(d.id) },
      ];
    }
    return [
      ...(inTrash ? [] : [
        { key: 'new', label: t(lang, 'newDoc'), icon: <FilePlus2 size={14} />, run: () => void createDoc() },
        { key: 'upload', label: t(lang, 'uploadDocs'), icon: <FolderOpen size={14} />, disabled: importing, run: () => uploadRef.current?.click() },
      ]),
      { key: 'refresh', label: t(lang, 'refreshStream'), icon: <RefreshCw size={14} />, run: () => void refreshList() },
      'sep',
      {
        key: 'list',
        label: t(lang, listCollapsed ? 'showDocList' : 'hideDocList'),
        icon: listCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />,
        run: toggleList,
      },
    ];
  };

  return (
    <div
      ref={viewRef}
      onContextMenu={(e) => openMenu(e)}
      className={`docs-view ${showEditor ? 'has-doc' : ''} ${listCollapsed ? 'list-collapsed' : ''}`}
      style={{ '--docs-list-w': `${listWidth}px` } as React.CSSProperties}
    >
      {listCollapsed && (
        <div className="docs-strip">
          <button type="button" className="icon-btn" title={t(lang, 'showDocList')} aria-label={t(lang, 'showDocList')} onClick={toggleList}>
            <PanelLeftOpen size={15} />
          </button>
          {!inTrash && (
            <button type="button" className="icon-btn" title={t(lang, 'newDoc')} aria-label={t(lang, 'newDoc')} onClick={() => void createDoc()}>
              <FilePlus2 size={15} />
            </button>
          )}
        </div>
      )}
      <section
        className={`docs-list ${dragOver ? 'drag-over' : ''}`}
        aria-label={heading}
        onDragOver={(e) => { if (!inTrash && hasFiles(e)) { e.preventDefault(); setDragOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
        onDrop={(e) => {
          if (inTrash || !hasFiles(e)) return;
          e.preventDefault();
          setDragOver(false);
          void importFiles(Array.from(e.dataTransfer.files || []));
        }}
      >
        <header className="docs-list-head">
          <h2 title={selection && !inTrash ? selection : undefined}>{heading}</h2>
          {inTrash ? (
            (lib?.trash.length ?? 0) > 0 && (
              <button type="button" className="btn docs-empty-trash" onClick={() => void emptyTrash()}>
                {t(lang, 'emptyTrash')}
              </button>
            )
          ) : (
            <>
              <button
                type="button"
                className="btn docs-upload"
                title={t(lang, 'uploadDocsHint')}
                aria-label={t(lang, 'uploadDocs')}
                disabled={importing}
                onClick={() => uploadRef.current?.click()}
              >
                {importing ? <Loader2 size={14} className="spin" /> : <FolderOpen size={14} />}
              </button>
              <button type="button" className="btn btn-primary docs-new" onClick={() => void createDoc()}>
                <FilePlus2 size={14} /> {t(lang, 'newDoc')}
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-btn docs-collapse-btn"
            title={t(lang, 'hideDocList')}
            aria-label={t(lang, 'hideDocList')}
            onClick={toggleList}
          >
            <PanelLeftClose size={15} />
          </button>
          <input
            ref={uploadRef}
            type="file"
            accept={DOC_UPLOAD_ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = '';
              void importFiles(files);
            }}
          />
        </header>
        <label className="docs-search">
          <Search size={13} />
          <input value={query} placeholder={t(lang, 'searchDocs')} aria-label={t(lang, 'searchDocs')} onChange={(e) => setQuery(e.target.value)} />
          {query && <button type="button" aria-label={t(lang, 'clear')} onClick={() => setQuery('')}><X size={12} /></button>}
        </label>
        <div className="docs-items">
          {loading && !lib && <div className="docs-empty"><Loader2 size={16} className="spin" /></div>}
          {lib && items.length === 0 && (
            <div className="docs-empty">
              <FileText size={22} />
              <div>{inTrash ? t(lang, 'trashEmpty') : query ? t(lang, 'noMatches') : t(lang, 'docsEmpty')}</div>
              {!inTrash && !query && (
                <>
                  <button type="button" className="btn" onClick={() => void createDoc()}><FilePlus2 size={13} /> {t(lang, 'newDoc')}</button>
                  <button type="button" className="btn" onClick={() => uploadRef.current?.click()}><FolderOpen size={13} /> {t(lang, 'uploadDocs')}</button>
                  <div className="docs-drop-hint">{t(lang, 'dropToImport')}</div>
                </>
              )}
            </div>
          )}
          {items.map((d) => (
            <div
              key={d.id}
              role="button"
              tabIndex={0}
              className={`docs-item ${activeDocId === d.id ? 'active' : ''}`}
              onClick={() => onSelectDoc(d.id)}
              onContextMenu={(e) => openMenu(e, d)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectDoc(d.id);
                } else if (e.key === 'Delete' && !e.repeat && !inTrash && editorDoc?.id === d.id) {
                  e.preventDefault();
                  trashButton.current?.click();
                }
              }}
            >
              <div className="docs-item-title">{d.title}</div>
              {!inTrash && (
                <button
                  type="button"
                  className="docs-item-trash"
                  title={t(lang, 'moveToTrash')}
                  aria-label={t(lang, 'moveToTrash')}
                  onClick={(e) => { e.stopPropagation(); deleteFromList(d.id); }}
                >
                  <Trash2 size={14} />
                </button>
              )}
              <div className="docs-item-excerpt">{d.excerpt || t(lang, 'docEmptyExcerpt')}</div>
              <div className="docs-item-meta">
                <span>{relativeDate(inTrash ? d.deletedAt || d.updated : d.updated, lang)}</span>
                {selection === DOCS_ALL && d.folder && <span className="docs-item-folder"><Folder size={10} /> {folderLabel(d.folder)}</span>}
                {d.tags.slice(0, 3).map((tag) => <span key={tag} className="docs-item-tag">#{tag}</span>)}
                {inTrash && (
                  <span className="docs-item-actions">
                    <button type="button" title={t(lang, 'restore')} aria-label={t(lang, 'restore')} onClick={(e) => { e.stopPropagation(); void restoreDoc(d.id); }}>
                      <RotateCcw size={12} />
                    </button>
                    <button type="button" title={t(lang, 'deleteForever')} aria-label={t(lang, 'deleteForever')} onClick={(e) => { e.stopPropagation(); void purgeDoc(d); }}>
                      <Trash2 size={12} />
                    </button>
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <div
        className={`split-handle docs-split-handle ${listResize.dragging ? 'dragging' : ''}`}
        title={t(lang, 'tipResize')}
        onPointerDown={listResize.onPointerDown}
        onDoubleClick={listResize.reset}
      />

      <section className="docs-editor-pane">
        {showEditor && (
          <button type="button" className="docs-back" onClick={() => onSelectDoc(null)}>
            <ChevronLeft size={15} /> {heading}
          </button>
        )}
        {editorDoc ? (
          <DocEditor
            key={editorDoc.id}
            doc={editorDoc}
            lang={lang}
            folders={lib?.folders ?? []}
            trashed={editorInTrash}
            trashButtonRef={trashButton}
            moveRef={moveOpenDoc}
            onSaved={(doc) => {
              // Keep title/folder/version current; the editor itself holds the text being written.
              setOpenDoc((prev) => (prev && prev.id === doc.id ? { ...prev, ...doc, body: prev.body } : prev));
              onDocSaved(doc);
            }}
            onTrash={(id) => void trashDoc(id)}
            onRestore={(id) => void restoreDoc(id)}
            onWikilink={onWikilink}
            onToast={onToast}
            onImportFiles={(files) => void importFiles(files)}
          />
        ) : (
          <div className="docs-placeholder">
            {docError ? <span>{docError}</span> : activeDocId ? <Loader2 size={18} className="spin" /> : (
              <>
                <FileText size={34} strokeWidth={1.4} />
                <div className="docs-placeholder-title">{t(lang, 'docsPlaceholderTitle')}</div>
                <div className="docs-placeholder-text">{t(lang, 'docsPlaceholderText')}</div>
                {!inTrash && <button type="button" className="btn btn-primary" onClick={() => void createDoc()}><FilePlus2 size={14} /> {t(lang, 'newDoc')}</button>}
              </>
            )}
          </div>
        )}
      </section>
      {menu && (
        <EntryContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems()}
          label={menu.doc?.title || heading}
          backLabel={t(lang, 'menuBack')}
          onClose={closeMenu}
        />
      )}
    </div>
  );
};
