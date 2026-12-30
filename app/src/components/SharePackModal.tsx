import { dateText } from '../lib/clock';
import React from 'react';
import {
  Check,
  Download,
  FileJson,
  Share2,
  Upload,
  X,
} from 'lucide-react';
import type { CanvasSummary, Channel, ChannelsDoc, Memo, Note, StatsData, UILanguage } from '../types';
import { appConfirm } from './AppDialog';
import { api, ApiError, type RoomZipPreview } from '../api';
import { t } from '../lib/i18n';

export function triggerDownload(filename: string, obj: any) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

export async function downloadSharePack(res: Awaited<ReturnType<typeof api.shareExport>>, lang: UILanguage) {
  if (res.omitted && !await appConfirm({
    title: t(lang, 'shareExportTab'),
    message: t(lang, 'shareOmitted').replace('{count}', String(res.omitted)),
    confirmText: t(lang, 'download'), cancelText: t(lang, 'cancel'),
  })) return false;
  triggerDownload(res.filename, res.pack);
  return true;
}

interface SharePackModalProps {
  lang: UILanguage;
  open: boolean;
  initialTab?: 'export' | 'import';
  /** The contents of a dropped pack, or a dropped ZIP. */
  droppedPack?: any | null;
  channels: Channel[];
  notes: Note[];
  canvases: CanvasSummary[];
  currentDailyDate: string;
  onClose: () => void;
  onImported: (data: {
    channelsDoc: ChannelsDoc;
    memos: Memo[];
    notes: Note[];
    canvases: CanvasSummary[];
    stats: StatsData;
  }) => void;
  onToast: (msg: string) => void;
}

export const SharePackModal: React.FC<SharePackModalProps> = ({
  lang,
  open,
  initialTab = 'export',
  droppedPack,
  channels,
  notes,
  canvases,
  currentDailyDate,
  onClose,
  onImported,
  onToast,
}) => {
  const [tab, setTab] = React.useState<'export' | 'import'>(initialTab);
  const [title, setTitle] = React.useState('My Verriera Notes Pack');
  const [selChannels, setSelChannels] = React.useState<Set<string>>(new Set());
  const [selNotes, setSelNotes] = React.useState<Set<string>>(new Set());
  const [selCanvases, setSelCanvases] = React.useState<Set<string>>(new Set());
  const [includeDaily, setIncludeDaily] = React.useState(false);
  const [includeAssets, setIncludeAssets] = React.useState(false);
  const [exportAll, setExportAll] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const [importPack, setImportPack] = React.useState<any | null>(null);
  const [importError, setImportError] = React.useState<string | null>(null);
  const [zip, setZip] = React.useState<{ file: File; info: RoomZipPreview | null } | null>(null);
  const [zipCopies, setZipCopies] = React.useState(false);
  const latestZip = React.useRef<File | null>(null);
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  const pickZip = (file: File | null) => {
    latestZip.current = file;
    setZip(file && { file, info: null });
    setZipCopies(false);
  };

  const zipError = (err: any) => setImportError(
    err instanceof ApiError && [400, 413].includes(err.status) ? t(lang, 'zipInvalid') : err.message || t(lang, 'importUnreadable'));

  const readZip = async (file: File) => {
    setImportPack(null);
    pickZip(file);
    try {
      const info = await api.roomZipPreview(file);
      if (latestZip.current === file) setZip({ file, info });
    } catch (err: any) {
      if (latestZip.current !== file) return; // Another file was picked meanwhile.
      pickZip(null);
      zipError(err);
    }
  };

  React.useEffect(() => {
    if (!open) return;
    setExportAll(false);
    setIncludeAssets(false);
    setIncludeDaily(false);
    setSelChannels(new Set());
    setSelNotes(new Set());
    setSelCanvases(new Set());
    setImportError(null);
    if (droppedPack instanceof File) {
      void readZip(droppedPack);
    } else {
      setImportPack(droppedPack || null);
      pickZip(null);
    }
    if (droppedPack) {
      setTab('import');
    } else {
      setTab(initialTab);
    }
  }, [open, droppedPack, initialTab]);

  if (!open) return null;

  const toggleIn = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExport = async () => {
    if (!exportAll && selChannels.size === 0 && selNotes.size === 0 && selCanvases.size === 0 && !includeDaily) {
      onToast(t(lang, 'sharePickOne'));
      return;
    }
    setBusy(true);
    try {
      const res = await api.shareExport({
        title: title.trim() || 'Verriera Notes Share Pack',
        all: exportAll,
        channels: Array.from(selChannels),
        notes: Array.from(selNotes),
        canvases: Array.from(selCanvases),
        dailies: includeDaily ? [currentDailyDate] : [],
        dailyWithMemos: [],
        includeAttachments: includeAssets,
      });
      if (!await downloadSharePack(res, lang)) return;
      onToast(t(lang, 'toastDownloaded').replace('{name}', () => res.filename));
      onClose();
    } catch (err: any) {
      onToast(err.message || t(lang, 'exportFailed'));
    } finally {
      setBusy(false);
    }
  };

  const readFile = (file: File) => {
    setImportError(null);
    if (/\.zip$/i.test(file.name)) {
      void readZip(file);
      return;
    }
    pickZip(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        if (!['verriera-notes-share', 'atrium-share'].includes(parsed?.format) || !parsed?.includes) {
          setImportError(t(lang, 'packInvalid'));
          setImportPack(null);
          return;
        }
        setImportPack(parsed);
      } catch {
        setImportError(t(lang, 'importUnreadable'));
        setImportPack(null);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  const counts = (rooms: number, entries: number, noteCount: number, boards: number) => t(lang, 'packCounts')
    .replace('{rooms}', String(rooms)).replace('{entries}', String(entries))
    .replace('{notes}', String(noteCount)).replace('{canvases}', String(boards));

  const handleImport = async () => {
    if (!importPack && !zip) return;
    setBusy(true);
    try {
      const res = zip ? await api.roomZipImport(zip.file, zipCopies) : await api.shareImport(importPack);
      onImported({
        channelsDoc: res.channelsDoc,
        memos: res.memos,
        notes: res.notes,
        canvases: res.canvases,
        stats: res.stats,
      });
      const c = res.imported;
      onToast(
        `${t(lang, 'packImported')}. ${counts(c.channels, c.memos, c.notes, c.canvases)}` +
          (c.skipped ? ` · ${t(lang, 'packSkipped').replace('{n}', String(c.skipped))}` : '')
      );
      setImportPack(null);
      pickZip(null);
      onClose();
    } catch (err: any) {
      if (zip) zipError(err);
      else setImportError(err.message || t(lang, 'importUnreadable'));
    } finally {
      setBusy(false);
    }
  };

  const inc = importPack?.includes;
  const found = zip?.info;
  const zipAdds = !!found && (!found.room.exists || Object.values(found.new).some((n) => n > 0) || (zipCopies && found.different.length > 0));
  const assetCount = importPack?.attachments ? Object.keys(importPack.attachments).length : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: 'min(580px, 100%)' }}>
        <div className="modal-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Share2 size={15} style={{ color: 'var(--accent)' }} /> {t(lang, 'shareModalTitle')}
          </span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, padding: '10px 18px 0', borderBottom: '1px solid var(--border)' }}>
          <button
            type="button"
            className={`pill-tab ${tab === 'export' ? 'active' : ''}`}
            style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}
            onClick={() => setTab('export')}
          >
            <Download size={13} /> {t(lang, 'shareExportTab')}
          </button>
          <button
            type="button"
            className={`pill-tab ${tab === 'import' ? 'active' : ''}`}
            style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}
            onClick={() => setTab('import')}
          >
            <Upload size={13} /> {t(lang, 'shareImportTab')}
          </button>
        </div>

        <div className="modal-body">
          {tab === 'export' ? (
            <>
              <div style={{ fontSize: 12.2, color: 'var(--text-secondary)' }}>
                {t(lang, 'shareExportDesc')}
              </div>

              <label className="field-label">
                {t(lang, 'sharePackName')}
                <input className="field-input" value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 500, cursor: 'pointer', padding: '7px 10px', borderRadius: 9, background: 'rgba(229,169,76,0.08)', border: '1px solid rgba(229,169,76,0.28)' }}>
                <input
                  type="checkbox"
                  style={{ accentColor: 'var(--accent)' }}
                  checked={exportAll}
                  onChange={(e) => setExportAll(e.target.checked)}
                />
                {t(lang, 'shareIncludeAll')}
              </label>

              {!exportAll && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <div className="cat-header" style={{ paddingLeft: 0 }}>{t(lang, 'stream')}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {channels.filter((c) => !c.archived).map((ch) => (
                        <button
                          key={ch.id}
                          type="button"
                          className={`pill-tab ${selChannels.has(ch.id) ? 'active' : ''}`}
                          onClick={() => toggleIn(setSelChannels, ch.id)}
                        >
                          {selChannels.has(ch.id) && <Check size={11} style={{ color: 'var(--accent)' }} />}
                          #{ch.name}
                        </button>
                      ))}
                    </div>
                  </div>

                  {notes.length > 0 && (
                    <div>
                      <div className="cat-header" style={{ paddingLeft: 0 }}>{t(lang, 'brainNotes')}</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                        {notes.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            className={`pill-tab ${selNotes.has(n.id) ? 'active' : ''}`}
                            onClick={() => toggleIn(setSelNotes, n.id)}
                          >
                            {selNotes.has(n.id) && <Check size={11} style={{ color: 'var(--accent)' }} />}
                            {n.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {canvases.length > 0 && (
                    <div>
                      <div className="cat-header" style={{ paddingLeft: 0 }}>{t(lang, 'canvases')}</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                        {canvases.map((cv) => (
                          <button
                            key={cv.id}
                            type="button"
                            className={`pill-tab ${selCanvases.has(cv.id) ? 'active' : ''}`}
                            onClick={() => toggleIn(setSelCanvases, cv.id)}
                          >
                            {selCanvases.has(cv.id) && <Check size={11} style={{ color: 'var(--accent)' }} />}
                            {cv.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      style={{ accentColor: 'var(--accent)' }}
                      checked={includeDaily}
                      onChange={(e) => setIncludeDaily(e.target.checked)}
                    />
                    {t(lang, 'calendar')}: {dateText(currentDailyDate!)}
                  </label>
                </div>
              )}

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  style={{ accentColor: 'var(--accent)' }}
                  checked={includeAssets}
                  onChange={(e) => setIncludeAssets(e.target.checked)}
                />
                {t(lang, 'shareIncludeAssets')}
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-ghost" onClick={onClose}>
                  {t(lang, 'cancel')}
                </button>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={handleExport}>
                  <Download size={13} /> {t(lang, 'shareDownloadBtn')}
                </button>
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: 12.2, color: 'var(--text-secondary)' }}>
                {t(lang, 'shareImportDesc')}
              </div>

              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) readFile(f);
                }}
                onClick={() => fileRef.current?.click()}
                style={{
                  border: '1.5px dashed var(--border-strong)',
                  borderRadius: 12,
                  padding: '24px 16px',
                  textAlign: 'center',
                  cursor: 'pointer',
                  background: 'rgba(255,255,255,0.02)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <FileJson size={24} style={{ color: 'var(--accent)' }} />
                <span style={{ fontSize: 13, fontWeight: 500 }}>
                  {zip ? zip.file.name : importPack ? importPack.title || t(lang, 'readyToImport') : t(lang, 'shareDropHint')}
                </span>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {zip && !found ? t(lang, 'zipChecking') : '.verriera-notes.json · .zip'}
                </span>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".json,.verriera-notes.json,application/json,.zip,application/zip"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) readFile(f);
                  e.target.value = '';
                }}
              />

              {importError && (
                <div style={{ fontSize: 12.2, color: 'var(--rose)' }}>{importError}</div>
              )}

              {inc && (
                <div style={{ padding: 12, borderRadius: 10, background: 'rgba(52,201,139,0.08)', border: '1px solid rgba(52,201,139,0.28)', fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <strong style={{ color: 'var(--emerald)' }}>{importPack.title || 'Verriera Notes Share Pack'}</strong>
                  <div style={{ color: 'var(--text-secondary)' }}>
                    {counts(inc.channels?.length || 0, inc.memos?.length || 0, inc.notes?.length || 0, inc.canvases?.length || 0)}
                    {' · '}{t(lang, 'packMore').replace('{days}', String(inc.dailies?.length || 0)).replace('{files}', String(assetCount))}
                  </div>
                </div>
              )}

              {found && (
                <div style={{ padding: 12, borderRadius: 10, background: 'rgba(52,201,139,0.08)', border: '1px solid rgba(52,201,139,0.28)', fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 6, overflowWrap: 'anywhere' }}>
                  <strong style={{ color: 'var(--emerald)' }}>
                    {t(lang, found.room.exists ? 'zipIntoRoom' : 'zipNewRoom').replace('{room}', () => found.room.name)}
                  </strong>
                  <div style={{ color: 'var(--text-secondary)' }}>
                    {t(lang, 'zipCounts').replace('{entries}', String(found.new.memos)).replace('{notes}', String(found.new.notes))
                      .replace('{canvases}', String(found.new.canvases)).replace('{files}', String(found.new.files))}
                  </div>
                  {found.same > 0 && <div style={{ color: 'var(--text-secondary)' }}>{t(lang, 'packSkipped').replace('{n}', String(found.same))}</div>}
                  {found.different.length > 0 && (
                    <>
                      <div>{t(lang, 'zipDifferent').replace('{n}', String(found.different.length))}</div>
                      <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)', maxHeight: 96, overflowY: 'auto' }}>
                        {found.different.map((d, i) => <li key={i}>{d.title}</li>)}
                      </ul>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                        <input type="checkbox" style={{ accentColor: 'var(--accent)' }} checked={zipCopies} onChange={(e) => setZipCopies(e.target.checked)} />
                        {t(lang, 'zipAddCopies')}
                      </label>
                    </>
                  )}
                  {found.leftOut.length > 0 && (
                    <div style={{ color: 'var(--rose)' }} title={found.leftOut.slice(0, 30).join('\n')}>
                      {t(lang, 'zipLeftOut').replace('{n}', String(found.leftOut.length))}
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-ghost" onClick={onClose}>
                  {t(lang, 'cancel')}
                </button>
                <button type="button" className="btn btn-primary" disabled={busy || !(importPack || zipAdds)} onClick={handleImport}>
                  <Upload size={13} /> {busy ? t(lang, 'importing') : t(lang, 'shareMergeBtn')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
