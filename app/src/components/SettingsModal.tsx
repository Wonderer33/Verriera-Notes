import React from 'react';
import { AppearancePanel } from './AppearancePanel';
import { appConfirm } from './AppDialog';
import type { useAppearance } from '../lib/appearance';
import QRCode from 'qrcode';
import { CalendarClock, ChevronDown, ChevronRight, Cloud, Copy, Cpu, ExternalLink, FolderOpen, Globe, Mic, RefreshCw, Settings2, Smartphone, Volume2, X } from 'lucide-react';
import { activeViews, startupView, type ActiveView, type PhoneInfo, type Settings, type UILanguage, type WhisperStatus } from '../types';
import { api, type StorageInfo } from '../api';
import { requestPersistence } from '../lib/sync';
import { browserSpeechSupported, getBrowserCapabilities, resolveVoiceEngine, voiceEngineBadge } from '../lib/voice';
import { APP_VERSION } from '../lib/updates';
import { formatReport } from '../lib/report';
import { clockIs12, dateFormatOf, dateText, dateTimeText, DATE_FORMATS, onMinute } from '../lib/clock';
import { localeOf, t, UI_LANGUAGES } from '../lib/i18n';
import { languageName, sortedLanguages, type DictationLanguage } from '../lib/languages';

function StoragePanel({ lang, host }: { lang: UILanguage; host: boolean }) {
  const [info, setInfo] = React.useState<StorageInfo>();
  const [persistent, setPersistent] = React.useState<boolean>();
  const [used, setUsed] = React.useState<number>();
  const [busy, setBusy] = React.useState(host);
  const [error, setError] = React.useState('');
  const browser = navigator.storage;
  const refreshBrowser = async () => {
    try {
      setPersistent(await browser?.persisted?.());
      setUsed((await browser?.estimate?.())?.usage);
    } catch { setPersistent(undefined); }
  };
  React.useEffect(() => {
    void refreshBrowser();
    if (!host) return;
    let active = true;
    api.storage().then(data => { if (active) setInfo(data); })
      .catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [host]);
  const backup = async () => {
    setBusy(true);
    setError('');
    try { setInfo(await api.storage(true)); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const size = (n: number) => n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  return (
    <div className="storage-panel">
      {host && <>
        <div role="note">{t(lang, 'writerWarning')}</div>
        {info && <>
          <div>{t(lang, 'vaultFiles')} · {info.fileCount} · {size(info.vaultBytes)}</div>
          <div>{t(lang, 'backups')} · {info.backups} {info.latest && ' · ' + dateTimeText(new Date(info.latest * 1000))}</div>
          <code>{info.backupPath}</code>
          <span>{t(lang, 'backupHint')}</span>
        </>}
        {(error || info?.error) && <div role="alert">{error || info?.error}</div>}
        <button type="button" className="btn" disabled={busy} onClick={backup}>{busy ? '…' : t(lang, 'backupNow')}</button>
      </>}
      <div>{t(lang, 'browserSpace')} · {used != null && size(used) + ' · '}
        {t(lang, persistent == null ? 'unknownStorage' : persistent ? 'persisted' : 'evictable')}
      </div>
      {!persistent && typeof browser?.persist === 'function' &&
        <button type="button" className="btn" onClick={async () => { await requestPersistence(); await refreshBrowser(); }}>
          {t(lang, 'protectStorage')}
        </button>}
    </div>
  );
}

interface SettingsModalProps {
  appearance: ReturnType<typeof useAppearance>;
  open: boolean;
  /** Opened to connect a device: start at the phone section. */
  showPhone?: boolean;
  confirmStreamDelete: boolean;
  onConfirmStreamDeleteChange: (confirm: boolean) => void;
  filterByDate: boolean;
  onDateModeChange: (filter: boolean) => void;
  settings: Settings;
  whisper: WhisperStatus;
  vaultPath: string;
  screenPenAvailable: boolean;
  canInstallPwa?: boolean;
  isStandalone?: boolean;
  updates?: 'github' | 'store' | null;
  onCheckUpdates: () => Promise<void>;
  onInstallPwa?: () => void;
  onClose: () => void;
  onSave: (patch: Partial<Settings>) => void | Promise<unknown>;
  onWhisperStatusChange: (status: WhisperStatus) => void;
  onCopyLlmBundle: () => void;
  onToast: (msg: string) => void;
}

type SectionKey = 'general' | 'appearance' | 'voice' | 'cloud' | 'tts' | 'phone' | 'vault';

const HARDWARE = {
  gpu: ['hwGpu', 'hwGpuWhy'],
  balanced: ['hwBalanced', 'hwBalancedWhy'],
  light: ['hwLight', 'hwLightWhy'],
} as const;

const DEFAULT_SECTIONS: Record<SectionKey, boolean> = {
  general: true,
  appearance: false,
  voice: true,
  cloud: false,
  tts: false,
  phone: true,
  vault: false,
};

function loadOpenSections(): Record<SectionKey, boolean> {
  try {
    const raw = localStorage.getItem('atrium.settingsOpen');
    if (!raw) return DEFAULT_SECTIONS;
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SECTIONS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return DEFAULT_SECTIONS;
  }
}

/** Time, date and week together. Every choice shows the present time or date in that format. */
function ClockSettingsGroup({ settings, lang, onSave }: { settings: Settings; lang: UILanguage; onSave: (patch: Partial<Settings>) => void }) {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => onMinute(() => setNow(new Date())), []);
  const locale = localeOf(lang);
  const time = (hourCycle: 'h12' | 'h23') => now.toLocaleTimeString('en-US', { hour: hourCycle === 'h12' ? 'numeric' : '2-digit', minute: '2-digit', hourCycle });
  // 4 January 2026 was a Sunday.
  const dayName = (day: number) => new Date(2026, 0, day).toLocaleDateString(locale, { weekday: 'long' });
  const row = (id: string, label: string, value: string, options: [string, string][], save: (value: string) => void) => (
    <div className="settings-row">
      <label className="settings-row-label" htmlFor={id}>{label}</label>
      <select id={id} className="field-select" value={value} onChange={(e) => save(e.target.value)}>
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </div>
  );
  return (
    <div className="settings-section settings-group" role="group" aria-labelledby="clock-group">
      <span className="settings-row-label" id="clock-group"><CalendarClock size={13} /> {t(lang, 'clockCalendar')}</span>
      {row('time-format', t(lang, 'timeFormat'), clockIs12(settings.timeFormat, locale) ? '12' : '24',
        [['24', `${time('h23')} · ${t(lang, 'timeFormat24')}`], ['12', `${time('h12')} · AM/PM`]],
        (value) => onSave({ timeFormat: value as Settings['timeFormat'] }))}
      {row('date-format', t(lang, 'dateFormat'), dateFormatOf(settings.dateFormat, locale),
        DATE_FORMATS.map((format) => [format, dateText(now, { month: 'long' }, format, locale) + (format.length > 3 ? ` · ${format}` : '')]),
        (value) => onSave({ dateFormat: value as Settings['dateFormat'] }))}
      {row('week-start', t(lang, 'weekStart'), settings.weekStart || 'monday',
        [['monday', dayName(5)], ['sunday', dayName(4)]],
        (value) => onSave({ weekStart: value as Settings['weekStart'] }))}
    </div>
  );
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  showPhone,
  appearance,
  confirmStreamDelete,
  onConfirmStreamDeleteChange,
  filterByDate,
  onDateModeChange,
  settings,
  whisper,
  vaultPath,
  screenPenAvailable,
  canInstallPwa,
  isStandalone,
  updates,
  onCheckUpdates,
  onInstallPwa,
  onClose,
  onSave,
  onWhisperStatusChange,
  onCopyLlmBundle,
  onToast,
}) => {
  const [voices, setVoices] = React.useState<SpeechSynthesisVoice[]>([]);
  const [cloudProvider, setCloudProvider] = React.useState(whisper.cloud?.provider || 'groq');
  const [cloudKeyInput, setCloudKeyInput] = React.useState('');
  const [savingCloud, setSavingCloud] = React.useState(false);
  const [phoneInfo, setPhoneInfo] = React.useState<PhoneInfo | null>(null);
  const [phoneErr, setPhoneErr] = React.useState('');
  const [qrDataUrl, setQrDataUrl] = React.useState('');
  const [report, setReport] = React.useState('');
  const [checking, setChecking] = React.useState(false);
  const [rotatingPin, setRotatingPin] = React.useState(false);
  const [openSec, setOpenSec] = React.useState<Record<SectionKey, boolean>>(loadOpenSections);

  const toggleSec = (k: SectionKey) => {
    setOpenSec((prev) => {
      const next = { ...prev, [k]: !prev[k] };
      try {
        localStorage.setItem('atrium.settingsOpen', JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const phoneSection = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (open && showPhone) setOpenSec((prev) => ({ ...prev, phone: true }));
  }, [open, showPhone]);
  React.useEffect(() => {
    // Again when the address arrives, because the sections above can still change height.
    if (open && showPhone) phoneSection.current?.scrollIntoView({ block: 'start' });
  }, [open, showPhone, openSec.phone, !!phoneInfo]);

  // After the switch is turned on, the server has to restart. The QR code then appears by itself.
  const awaitingPhone = open && !!settings.lanAccess && !!phoneInfo && !phoneInfo.listening && !phoneInfo.configError;
  React.useEffect(() => {
    if (!awaitingPhone) return;
    const timer = window.setInterval(() => { api.phoneInfo().then(setPhoneInfo, () => {}); }, 3000);
    return () => window.clearInterval(timer);
  }, [awaitingPhone]);

  const installing = whisper.install?.state === 'running';
  // The download goes on when Settings is closed; opening it again picks the progress up.
  React.useEffect(() => {
    if (!open || !installing) return;
    const timer = window.setInterval(async () => {
      try {
        const fresh = await api.whisperStatus();
        if (fresh.install?.state === 'running') return;
        onWhisperStatusChange(fresh);
        if (fresh.install?.state === 'done') onToast(t(settings.uiLanguage, 'voiceInstallDone'));
      } catch { /* the next check may answer */ }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [open, installing, settings.uiLanguage, onWhisperStatusChange, onToast]);

  React.useEffect(() => {
    if (whisper.cloud?.provider) setCloudProvider(whisper.cloud.provider);
  }, [whisper.cloud?.provider]);

  React.useEffect(() => {
    if (!open || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.onvoiceschanged = load;
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    let alive = true;
    setPhoneErr('');
    api
      .phoneInfo()
      .then((info) => {
        if (!alive) return;
        setPhoneInfo(info);
      })
      .catch(() => {
        if (!alive) return;
        setPhoneInfo(null);
        setPhoneErr('remote');
      });
    return () => {
      alive = false;
    };
  }, [open]);

  React.useEffect(() => {
    if (!phoneInfo?.pairUrl) {
      setQrDataUrl('');
      return;
    }
    let alive = true;
    QRCode.toDataURL(phoneInfo.pairUrl, {
      width: 152,
      margin: 1,
      color: { dark: '#0c0e13', light: '#f4f6fb' },
    })
      .then((url) => {
        if (alive) setQrDataUrl(url);
      })
      .catch(() => {
        if (alive) setQrDataUrl('');
      });
    return () => {
      alive = false;
    };
  }, [phoneInfo?.pairUrl]);

  if (!open) return null;

  const lang: UILanguage = settings.uiLanguage || 'en';
  const hw = whisper.hardware;
  const resolved = resolveVoiceEngine(settings, whisper);
  const badge = voiceEngineBadge(resolved, whisper, lang);
  const autoBadge = voiceEngineBadge(resolveVoiceEngine({ ...settings, voiceEngine: 'auto' }, whisper), whisper, lang);
  const hasBrowser = browserSpeechSupported();
  const caps = getBrowserCapabilities();
  const spoken = settings.spokenLanguages || [];
  const cards = Object.entries(whisper.cards || {}) as ['cuda' | 'amd', string][];
  const activeCard = whisper.gpu ? whisper.cards?.[whisper.gpu] : '';
  const tier = activeCard ? 'gpu' : hw?.tier === 'gpu' && whisper.available ? 'balanced' : hw?.tier || 'light';
  // Every card in the PC, the one that speech runs on first.
  const cardNames = ([[hw?.gpuName, hw?.gpuVramMb], [hw?.amdName, hw?.amdVramMb]] as [string | undefined, number | undefined][])
    .filter(([name]) => name)
    .sort(([a], [b]) => Number(b === activeCard) - Number(a === activeCard))
    .map(([name, mb]) => name + (mb ? ` (${(mb / 1024).toLocaleString(localeOf(lang), { maximumFractionDigits: 1 })} GB VRAM)` : ''))
    .join(' · ');
  const handleVoiceDevice = async (voiceDevice: Settings['voiceDevice']) => {
    await onSave({ voiceDevice });
    try {
      const fresh = await api.whisperStatus();
      onWhisperStatusChange(fresh);
      // Each device has its own models. Keep the choice when the new one has it too.
      if (!fresh.models.includes(settings.whisperModel)) await onSave({ whisperModel: fresh.models[0] });
    } catch (err: any) {
      onToast(err.message || t(lang, 'actionFailed'));
    }
  };
  const handleInstallVoice = async () => {
    try {
      await api.voiceInstall();
      onWhisperStatusChange(await api.whisperStatus());
    } catch (err: any) {
      onToast(err.message || t(lang, 'actionFailed'));
    }
  };

  const isCpuLarge = !whisper.gpu && (settings.whisperModel || '').includes('large');

  const handleSaveCloud = async () => {
    if (!cloudKeyInput.trim() && (!whisper.cloud?.configured || cloudProvider !== whisper.cloud.provider)) {
      onToast(t(lang, 'keyMissing'));
      return;
    }
    setSavingCloud(true);
    try {
      await api.cloudSaveConfig({ provider: cloudProvider, apiKey: cloudKeyInput.trim() || undefined });
      const fresh = await api.whisperStatus();
      onWhisperStatusChange(fresh);
      setCloudKeyInput('');
      onToast(t(lang, 'keySavedToast').replace('{name}', cloudProvider === 'groq' ? 'Groq' : 'OpenAI'));
    } catch (err: any) {
      onToast(err.message || t(lang, 'actionFailed'));
    } finally {
      setSavingCloud(false);
    }
  };

  const handleClearCloud = async () => {
    try {
      await api.cloudClearConfig();
      const fresh = await api.whisperStatus();
      onWhisperStatusChange(fresh);
      onToast(t(lang, 'keyRemoved'));
    } catch (err: any) {
      onToast(err.message || t(lang, 'actionFailed'));
    }
  };

  const isHttps = Boolean(phoneInfo?.url.startsWith('https://'));
  const phoneReady = Boolean(settings.lanAccess && phoneInfo?.listening);
  // Show the QR code only when scanning it would work; otherwise say what is missing.
  const phoneNotice = !phoneInfo ? ''
    : phoneInfo.configError ? t(lang, 'phoneConfigError')
    : !settings.lanAccess ? t(lang, 'phoneOffHint')
    : !phoneInfo.listening ? t(lang, 'phoneRestartNeeded')
    : phoneInfo.noNetwork ? t(lang, 'phoneNoNetwork')
    : '';

  const handleRegeneratePin = async () => {
    const ok = await appConfirm({
      title: t(lang, 'phoneNewPinTitle'), message: t(lang, 'phoneNewPinImpact'),
      confirmText: t(lang, 'regeneratePin'), cancelText: t(lang, 'cancel'), danger: true,
    });
    if (!ok) return;
    setRotatingPin(true);
    try {
      const res = await api.regeneratePin();
      setPhoneInfo((prev) => (prev ? { ...prev, pin: res.pin, pairUrl: res.pairUrl } : prev));
      onToast(t(lang, 'pinRotated'));
    } catch (err: any) {
      onToast(err.message || t(lang, 'actionFailed'));
    } finally {
      setRotatingPin(false);
    }
  };

  const handleReport = async () => {
    try {
      const text = formatReport(await api.report(), {
        script: document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src || '',
        browser: navigator.userAgent,
        size: `${window.innerWidth}x${window.innerHeight}`,
      });
      setReport(text);
      await navigator.clipboard.writeText(text).then(() => onToast(t(lang, 'copied')), () => {});
    } catch (err: any) {
      onToast(err.message || t(lang, 'actionFailed'));
    }
  };

  const handleCopyPhoneUrl = async () => {
    if (!phoneInfo?.url) return;
    try {
      await navigator.clipboard.writeText(phoneInfo.url);
      onToast(t(lang, 'copied'));
    } catch {
      onToast(phoneInfo.url);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: 'min(600px, 100%)' }}>
        <div className="modal-header">
          <span>{t(lang, 'settingsTitle')}</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body settings-body">
          {/* General: language, startup screen and Stream preferences (collapsible) */}
          <div className="settings-section">
            <button type="button" className="settings-sec-head" aria-expanded={openSec.general} onClick={() => toggleSec('general')}>
              {openSec.general ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <Settings2 size={14} style={{ color: 'var(--accent)' }} />
              <span className="settings-sec-title">{t(lang, 'generalSettings')}</span>
              <span className="memo-badge">{UI_LANGUAGES.find((opt) => opt.code === lang)?.nativeName || lang}</span>
            </button>
            {openSec.general && (
              <div className="settings-sec-body">
                <div className="settings-row">
                  <div className="settings-row-text">
                    <span className="settings-row-label"><Globe size={13} /> {t(lang, 'uiLanguage')}</span>
                    <span className="settings-row-help">{t(lang, 'uiLanguageDesc')}</span>
                  </div>
                  <select
                    className="field-select"
                    aria-label={t(lang, 'uiLanguage')}
                    value={lang}
                    onChange={(e) => onSave({ uiLanguage: e.target.value as UILanguage })}
                  >
                    {UI_LANGUAGES.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.nativeName} · {opt.englishName}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="settings-row">
                  <div className="settings-row-text">
                    <span className="settings-row-label">{t(lang, 'startupScreen')}</span>
                  </div>
                  <select
                    className="field-select"
                    aria-label={t(lang, 'startupScreen')}
                    value={startupView(settings)}
                    onChange={(e) => onSave({ startupScreen: e.target.value as ActiveView })}
                  >
                    {activeViews.map(view => <option key={view} value={view}>
                      {t(lang, view === 'home' ? 'startupHome' : view === 'stream' ? 'startupStream' : view)}
                    </option>)}
                  </select>
                </div>
                <ClockSettingsGroup settings={settings} lang={lang} onSave={onSave} />
                <div className="settings-row">
                  <div className="settings-row-text">
                    <label className="settings-row-label" htmlFor="stream-calendar-mode">{t(lang, 'streamCalendar')} · {t(lang, 'deviceOnly')}</label>
                    <span className="settings-row-help" id="stream-calendar-help">{t(lang, filterByDate ? 'filterHelp' : 'jumpHelp')}</span>
                  </div>
                  <select id="stream-calendar-mode" className="field-select"
                    aria-describedby="stream-calendar-help" value={filterByDate ? 'filter' : 'jump'}
                    onChange={e => onDateModeChange(e.target.value === 'filter')}>
                    <option value="jump">{t(lang, 'jumpDay')}</option>
                    <option value="filter">{t(lang, 'filterDay')}</option>
                  </select>
                </div>
                <div className="settings-row">
                  <div className="settings-row-text">
                    <label className="ap-check">
                      <input type="checkbox" checked={confirmStreamDelete} aria-describedby="stream-delete-help"
                        onChange={e => onConfirmStreamDeleteChange(e.target.checked)} />
                      {t(lang, 'confirmStreamDelete')}
                    </label>
                    <span className="settings-row-help" id="stream-delete-help">{t(lang, 'deviceOnly')} · {t(lang, 'streamDeleteHelp')}</span>
                  </div>
                </div>
                <div className="settings-row">
                  <div className="settings-row-text">
                    <span className="settings-row-label">Verriera Notes {APP_VERSION}</span>
                    {updates === 'store' && <span className="settings-row-help">{t(lang, 'updateStore')}</span>}
                    {updates === 'github' && <>
                      <label className="ap-check">
                        <input type="checkbox" checked={!!settings.updateCheck} aria-describedby="update-check-help"
                          onChange={e => onSave({ updateCheck: e.target.checked })} />
                        {t(lang, 'updateCheck')}
                      </label>
                      <span className="settings-row-help" id="update-check-help">{t(lang, 'updateCheckHelp')}</span>
                    </>}
                  </div>
                  {updates === 'github' && (
                    <button type="button" className="btn" style={{ flexShrink: 0 }} disabled={checking}
                      onClick={async () => { setChecking(true); await onCheckUpdates(); setChecking(false); }}>
                      {checking ? '…' : t(lang, 'updateCheckNow')}
                    </button>
                  )}
                </div>
                {updates && (
                  <div className="settings-row">
                    <div className="settings-row-text">
                      <span className="settings-row-label">{t(lang, 'reportLabel')}</span>
                      <span className="settings-row-help" id="report-help">{t(lang, 'reportHelp')}</span>
                    </div>
                    <button type="button" className="btn" style={{ flexShrink: 0 }} aria-describedby="report-help"
                      onClick={() => void handleReport()}>
                      <Copy size={13} /> {t(lang, 'reportCopy')}
                    </button>
                  </div>
                )}
                {report && <textarea className="field-input" readOnly rows={9} value={report} aria-label={t(lang, 'reportLabel')}
                  style={{ width: '100%', height: 'auto', fontFamily: 'monospace', fontSize: 11, resize: 'vertical' }}
                  onFocus={(e) => e.currentTarget.select()} />}
              </div>
            )}
          </div>

          <AppearancePanel {...appearance} lang={lang} open={openSec.appearance}
            onToggle={() => toggleSec('appearance')} />

          {/* Voice Engine Selector (collapsible) */}
          <div className="settings-section">
            <button type="button" className="settings-sec-head" onClick={() => toggleSec('voice')}>
              {openSec.voice ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <Mic size={14} style={{ color: 'var(--sky)' }} />
              <span className="settings-sec-title">{t(lang, 'voiceAndStt')}</span>
              <span className="memo-badge voice">
                {whisper.gpu ? 'Whisper GPU' : whisper.available ? 'Whisper CPU' : t(lang, 'voiceRecordLabel')}
              </span>
            </button>
            {openSec.voice && (
              <div className="settings-sec-body">

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label className="field-label">
                {t(lang, 'voiceEngine')}
                <select
                  className="field-select"
                  value={settings.voiceEngine || 'auto'}
                  onChange={(e) => onSave({ voiceEngine: e.target.value as any })}
                >
                  <option value="auto">{t(lang, 'autoEngine')} — {autoBadge})</option>
                  <option value="local" disabled={!whisper.available}>
                    {t(lang, 'optLocal')} ({whisper.gpu ? 'GPU' : 'CPU int8'})
                  </option>
                  <option value="cloud">{t(lang, 'optCloud')}</option>
                  <option value="browser" disabled={!hasBrowser}>
                    {t(lang, 'optBrowser')}
                  </option>
                  <option value="record">{t(lang, 'optRecord')}</option>
                </select>
              </label>

              <label className="field-label">
                {t(lang, 'defaultLang')}
                <select
                  className="field-select"
                  value={settings.whisperLanguage}
                  onChange={(e) => onSave({ whisperLanguage: e.target.value as DictationLanguage })}
                >
                  <option value="auto">{t(lang, 'langAuto')}</option>
                  {sortedLanguages(lang).map(({ code, name }) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
                <span style={{ fontSize: 11.2, color: 'var(--text-muted)', lineHeight: 1.45 }}>{t(lang, 'langAutoHint')}</span>
              </label>
            </div>

            {whisper.install?.offer && (
              <div className="field-label">
                {t(lang, whisper.install.offer === 'speech' ? 'voiceInstallTitle' : 'voiceInstallGpuTitle')}
                <span style={{ fontSize: 11.2, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                  {t(lang, { speech: 'voiceInstallDesc', gpu: 'voiceInstallGpuDesc', amd: 'voiceInstallAmdDesc' }[whisper.install.offer] as Parameters<typeof t>[1])}
                </span>
                <button type="button" className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={installing} onClick={handleInstallVoice}>
                  {t(lang, installing ? 'voiceInstalling' : 'voiceInstallButton')}
                </button>
                {whisper.install.state === 'failed' && (
                  <span role="alert" style={{ fontSize: 11.5, color: 'var(--accent)' }}>{t(lang, 'voiceInstallFailed')} {whisper.install.error}</span>
                )}
              </div>
            )}

            {whisper.available && settings.whisperLanguage === 'auto' && (
              <div className="field-label">
                {t(lang, 'spokenLanguages')}
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {spoken.map((code) => (
                    <button key={code} type="button" className="pill-tab active"
                      title={`${t(lang, 'spokenRemove')}: ${languageName(code, lang)}`} aria-label={`${t(lang, 'spokenRemove')}: ${languageName(code, lang)}`}
                      onClick={() => onSave({ spokenLanguages: spoken.filter((x) => x !== code) })}>
                      {languageName(code, lang)} <X size={12} />
                    </button>
                  ))}
                  <select className="field-select" style={{ width: 'auto', flex: '1 1 150px' }} value="" aria-label={t(lang, 'spokenAdd')}
                    onChange={(e) => onSave({ spokenLanguages: [...spoken, e.target.value as DictationLanguage] })}>
                    <option value="" disabled>{t(lang, 'spokenAdd')}</option>
                    {sortedLanguages(lang).filter(({ code }) => !spoken.includes(code as DictationLanguage)).map(({ code, name }) => (
                      <option key={code} value={code}>{name}</option>
                    ))}
                  </select>
                </div>
                <span style={{ fontSize: 11.2, color: 'var(--text-muted)', lineHeight: 1.45 }}>{t(lang, 'spokenHint')}</span>
              </div>
            )}

            {whisper.available && (
              <>
                {cards.length > 0 && (
                  <label className="field-label">
                    {t(lang, 'voiceDevice')}
                    <select className="field-select" value={settings.voiceDevice || 'auto'}
                      onChange={(e) => void handleVoiceDevice(e.target.value as Settings['voiceDevice'])}>
                      <option value="auto">{t(lang, 'voiceDeviceAuto')}</option>
                      {cards.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                      <option value="cpu">{t(lang, 'voiceDeviceCpu')}</option>
                    </select>
                  </label>
                )}
                <label className="field-label">
                  {t(lang, 'localModel')}
                  <select
                    className="field-select"
                    value={settings.whisperModel}
                    onChange={(e) => onSave({ whisperModel: e.target.value })}
                  >
                    {whisper.models.map((m) => (
                      <option key={m} value={m}>
                        {m.endsWith('.en') ? `${m} (${t(lang, 'englishOnly')})` : m}
                      </option>
                    ))}
                  </select>
                </label>
                {isCpuLarge && (
                  <div style={{ fontSize: 11.5, color: 'var(--accent)' }}>
                    {t(lang, 'cpuModelTip')}
                  </div>
                )}
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    style={{ accentColor: 'var(--accent)' }}
                    checked={settings.whisperMixed}
                    onChange={(e) => onSave({ whisperMixed: e.target.checked })}
                  />
                  {t(lang, 'mixedLanguages')}
                </label>
                <label className="ap-check" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  <input type="checkbox" style={{ accentColor: 'var(--accent)' }} disabled={!whisper.gpu} aria-describedby="voice-live-help"
                    checked={Boolean(settings.voiceLive && whisper.gpu)} onChange={(e) => onSave({ voiceLive: e.target.checked })} />
                  {t(lang, 'voiceLive')}
                </label>
                <span id="voice-live-help" style={{ fontSize: 11.2, color: 'var(--text-muted)', lineHeight: 1.45, marginTop: -4 }}>{t(lang, 'voiceLiveHelp')}</span>
                {!!whisper.gpu && (
                  <button
                    type="button"
                    className="btn"
                    style={{ alignSelf: 'flex-start', height: 28, fontSize: 12 }}
                    onClick={() => {
                      api.whisperWarm(settings.whisperModel)
                        .then(() => onToast(t(lang, 'whisperWarming').replace('{model}', settings.whisperModel)))
                        .catch((err: any) => onToast(err.message || t(lang, 'actionFailed')));
                    }}
                  >
                    {t(lang, 'preloadGpu')}
                  </button>
                )}
              </>
            )}

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                style={{ accentColor: 'var(--accent)' }}
                checked={settings.saveAudioClips}
                onChange={(e) => onSave({ saveAudioClips: e.target.checked })}
              />
              {t(lang, 'saveAudio')}
            </label>

            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              {t(lang, 'winHTip')}
            </div>

            {/* What this PC can do for voice */}
            {hw && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: tier === 'gpu' ? 'rgba(52,201,139,0.08)' : tier === 'balanced' ? 'rgb(var(--accent-rgb) / 0.08)' : 'rgba(56,189,248,0.08)',
                  border: `1px solid ${tier === 'gpu' ? 'rgba(52,201,139,0.28)' : tier === 'balanced' ? 'rgb(var(--accent-rgb) / 0.28)' : 'rgba(56,189,248,0.28)'}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
                    <Cpu size={14} /> {t(lang, 'hardwareProfile')}: {t(lang, HARDWARE[tier][0])}
                  </span>
                  <span className="memo-badge" style={{ color: 'var(--text-primary)' }}>
                    {t(lang, 'activeVoice')}: {badge}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {t(lang, HARDWARE[tier][1])
                    .replace('{gpu}', () => cardNames || 'GPU')
                    .replace('{cores}', String(hw.cpuCores))
                    .replace('{ram}', hw.ramGb ? hw.ramGb.toLocaleString(localeOf(lang)) : '?')}
                </div>
                {!!hw.amdName && !whisper.cards?.amd && whisper.install?.script && !whisper.gpu && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{t(lang, 'amdAddon').replace('{gpu}', () => hw.amdName || '')}</div>
                )}
              </div>
            )}
              {/* Optional BYO Cloud Whisper API (collapsible) */}
              <div className="settings-section">
                <button type="button" className="settings-sec-head" onClick={() => toggleSec('cloud')}>
                  {openSec.cloud ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <Cloud size={14} style={{ color: 'var(--violet)' }} />
                  <span className="settings-sec-title">{t(lang, 'cloudApi')}</span>
                  <span className={`memo-badge ${whisper.cloud?.configured ? 'sketch' : ''}`}>
                    {whisper.cloud?.configured ? `${t(lang, 'keySaved')} (${whisper.cloud.keyHint})` : t(lang, 'offLabel')}
                  </span>
                </button>
                {openSec.cloud && (
                  <div className="settings-sec-body">
                    <div style={{ display: 'grid', gridTemplateColumns: '175px 1fr auto', gap: 8, alignItems: 'center' }}>
                      <select className="field-select" value={cloudProvider} onChange={(e) => { setCloudProvider(e.target.value); setCloudKeyInput(''); }}>
                        <option value="groq">Groq (Fast Turbo)</option>
                        <option value="openai">OpenAI (Whisper-1)</option>
                      </select>
                      <input
                        type="password"
                        className="field-input"
                        placeholder={whisper.cloud?.configured ? t(lang, 'replaceKey') : t(lang, 'pasteKey')}
                        value={cloudKeyInput}
                        onChange={(e) => setCloudKeyInput(e.target.value)}
                      />
                      <button type="button" className="btn btn-primary" style={{ height: 34 }} disabled={savingCloud} onClick={handleSaveCloud}>
                        {t(lang, 'save')}
                      </button>
                    </div>
                    {whisper.cloud?.configured && (
                      <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start', height: 26, fontSize: 11.5, color: 'var(--rose)' }} onClick={handleClearCloud}>
                        {t(lang, 'removeKey')}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* TTS Section (collapsible + on/off switch) */}
              <div className="settings-section">
                <div className="settings-sec-head-wrap">
                  <button type="button" className="settings-sec-head" onClick={() => toggleSec('tts')}>
                    {openSec.tts ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <Volume2 size={14} style={{ color: 'var(--emerald)' }} />
                    <span className="settings-sec-title">{t(lang, 'ttsHeader')}</span>
                  </button>
                  <label className="mini-switch" title={t(lang, 'toggleFeature')}>
                    <input
                      type="checkbox"
                      checked={settings.ttsEnabled !== false}
                      onChange={(e) => onSave({ ttsEnabled: e.target.checked })}
                    />
                    <span className="mini-switch-track" />
                  </label>
                </div>
                {openSec.tts && settings.ttsEnabled !== false && (
                  <div className="settings-sec-body">
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'end' }}>
                      <label className="field-label">
                        {t(lang, 'preferredVoice')}
                        <select
                          className="field-select"
                          value={settings.ttsVoice || ''}
                          onChange={(e) => onSave({ ttsVoice: e.target.value || undefined })}
                        >
                          <option value="">{t(lang, 'autoMatchLang')}</option>
                          {voices.map((v) => (
                            <option key={v.name} value={v.name}>
                              {v.name} ({v.lang})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field-label" style={{ width: 96 }}>
                        {t(lang, 'speed')} ({settings.ttsRate}x)
                        <input
                          type="range"
                          min={0.7}
                          max={1.6}
                          step={0.1}
                          value={settings.ttsRate}
                          onChange={(e) => onSave({ ttsRate: Number(e.target.value) })}
                          style={{ accentColor: 'var(--accent)' }}
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>
              </div>
            )}
          </div>

          {/* Phone Access (Local Wi-Fi) (collapsible + on/off switch + setup guide) */}
          <div className="settings-section" ref={phoneSection}>
            <div className="settings-sec-head-wrap">
              <button type="button" className="settings-sec-head" onClick={() => toggleSec('phone')}>
                {openSec.phone ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <Smartphone size={14} style={{ color: 'var(--accent)' }} />
                <span className="settings-sec-title">{t(lang, 'phoneAccess')}</span>
                {phoneInfo && (
                  <span className={`memo-badge ${phoneReady ? 'voice' : ''}`}>
                    {!phoneReady ? t(lang, 'pcOnly') : phoneInfo.url.startsWith('https://') ? 'HTTPS ON' : 'Wi-Fi HTTP'}
                  </span>
                )}
              </button>
              {phoneErr !== 'remote' && (
                <label className="mini-switch" title={t(lang, 'allowLan')}>
                  <input
                    type="checkbox"
                    checked={!!settings.lanAccess}
                    onChange={(e) => {
                      onSave({ lanAccess: e.target.checked });
                      onToast(
                        e.target.checked
                          ? phoneInfo?.listening ? t(lang, 'phoneHttpsNote') : `${t(lang, 'phoneHttpsNote')} ${t(lang, 'lanRestartHint')}`
                          : t(lang, 'phoneOffNow')
                      );
                    }}
                  />
                  <span className="mini-switch-track" />
                </label>
              )}
            </div>

            {openSec.phone && (
              <div className="settings-sec-body">
                {phoneErr === 'remote' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: 'var(--text-secondary)' }}>
                    <div>{t(lang, 'phoneHostOnly')}</div>
                    {!caps.secureContext && (
                      <div className="phone-guide-box" style={{ fontSize: 11.8, lineHeight: 1.45 }}>
                        {t(lang, 'httpMicNotice')}
                      </div>
                    )}
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{t(lang, 'bgSyncDisclosure')}</div>
                    {caps.secureContext && !isStandalone && (
                      canInstallPwa && onInstallPwa ? (
                        <button type="button" className="btn btn-primary" style={{ alignSelf: 'flex-start', height: 30, fontSize: 12 }} onClick={onInstallPwa}>
                          <Smartphone size={13} /> {t(lang, 'installApp')}
                        </button>
                      ) : (
                        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{t(lang, 'installAppHint')}</span>
                      )
                    )}
                  </div>
                ) : (
                  <>
                    <div className="phone-guide-title">{t(lang, 'phoneGuideTitle')}</div>
                    <div className="settings-row-help">{t(lang, 'phoneSyncIntro')}</div>
                    <div className="phone-guide-box">
                      <div className="phone-guide-title">1. Wi-Fi</div>
                      {isHttps ? (
                        <div className="settings-row-help">{t(lang, 'phoneWifiOff')}</div>
                      ) : (
                        <ol className="phone-steps">
                          {(['phoneStep1', 'phoneStep2', 'phoneStep3', 'phoneStep4'] as const).map((step) => <li key={step}>{t(lang, step)}</li>)}
                        </ol>
                      )}
                    </div>
                    {isHttps && (
                      <div className="phone-guide-box">
                        <div className="phone-guide-title">2. {phoneInfo!.url.includes('.ts.net') ? 'Tailscale · HTTPS' : 'HTTPS'}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>{t(lang, 'privatePhoneGuide')}</div>
                      </div>
                    )}

                    {phoneNotice && <div className="phone-notice" role="status">{phoneNotice}</div>}

                    {phoneInfo && !phoneNotice && (
                      <div className="phone-pair-box">
                        {qrDataUrl && (
                          <div className="phone-qr-wrap">
                            <img src={qrDataUrl} alt="Phone pairing QR code" width={132} height={132} />
                          </div>
                        )}
                        <div className="phone-pair-details">
                          <div className="phone-detail-row">
                            <span className="phone-detail-lbl">{phoneInfo.url.startsWith('https://') ? 'HTTPS URL' : 'Wi-Fi URL'}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <code className="phone-code">{phoneInfo.url}</code>
                              <button type="button" className="icon-btn" style={{ width: 24, height: 24 }} title={t(lang, 'copy')} onClick={handleCopyPhoneUrl}>
                                <Copy size={12} />
                              </button>
                            </div>
                          </div>
                          <div className="phone-detail-row">
                            <span className="phone-detail-lbl">PIN</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <code className="phone-pin">{phoneInfo.pin}</code>
                              <button type="button" className="btn" style={{ height: 26, fontSize: 11.5 }} disabled={rotatingPin} onClick={handleRegeneratePin}>
                                <RefreshCw size={11.5} className={rotatingPin ? 'spin' : ''} /> {t(lang, 'regeneratePin')}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {caps.secureContext && !isStandalone && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        {canInstallPwa && onInstallPwa ? (
                          <button type="button" className="btn btn-primary" style={{ height: 30, fontSize: 12 }} onClick={onInstallPwa}>
                            <Smartphone size={13} /> {t(lang, 'installApp')}
                          </button>
                        ) : (
                          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{t(lang, 'installAppHint')}</span>
                        )}
                      </div>
                    )}

                    <details className="phone-more">
                      <summary>{t(lang, 'phoneHelpTitle')}</summary>
                      <ul className="phone-steps">
                        <li>{t(lang, 'phoneHelpWifi')}</li>
                        <li>{t(lang, 'phoneHelpFirewall')}</li>
                        <li>{t(lang, 'phoneHelpAddress')}</li>
                        {Boolean(phoneInfo?.otherUrls?.length) && (
                          <li>{t(lang, 'phoneOtherAddresses')} {phoneInfo!.otherUrls.map((u) => <code key={u} className="phone-code" style={{ marginRight: 4 }}>{u}</code>)}</li>
                        )}
                      </ul>
                    </details>
                    <details className="phone-more">
                      <summary>{t(lang, 'phoneModesTitle')}</summary>
                      {(['Wifi', 'Https', 'Tailscale'] as const).map((mode) => (
                        <p key={mode}><strong>{t(lang, `mode${mode}Title`)}</strong><br />{t(lang, `mode${mode}Desc`)}</p>
                      ))}
                      <p>{t(lang, 'bgSyncDisclosure')}</p>
                    </details>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Vault & Integrations (collapsible) */}
          <div className="settings-section">
            <button type="button" className="settings-sec-head" onClick={() => toggleSec('vault')}>
              {openSec.vault ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <FolderOpen size={14} style={{ color: 'var(--text-secondary)' }} />
              <span className="settings-sec-title">{t(lang, 'vaultIntegrations')}</span>
              <span className="memo-badge">
                {settings.richLinkPreviews === true ? t(lang, 'onLabel') : t(lang, 'offLabel')}
              </span>
            </button>
            {openSec.vault && (
              <div className="settings-sec-body">
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    style={{ accentColor: 'var(--accent)' }}
                    checked={settings.richLinkPreviews === true}
                    onChange={(e) => onSave({ richLinkPreviews: e.target.checked })}
                  />
                  {t(lang, 'richLinkPreviewsLabel')}
                </label>
                <div style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                  {vaultPath}
                </div>
                <StoragePanel lang={lang} host={!!vaultPath} />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {vaultPath && <button type="button" className="btn" style={{ height: 30, fontSize: 12 }} onClick={() => api.openVault().catch((e) => onToast(e.message))}>
                    <FolderOpen size={13} /> {t(lang, 'openVaultBtn')}
                  </button>}
                  <button type="button" className="btn" style={{ height: 30, fontSize: 12 }} onClick={onCopyLlmBundle}>
                    <Copy size={13} /> {t(lang, 'copyLlmBtn')}
                  </button>
                  {screenPenAvailable && (
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 30, fontSize: 12 }}
                      onClick={() => api.launchScreenPen().then(() => onToast(t(lang, 'toastPenLaunched'))).catch((err: any) => onToast(err.message || t(lang, 'actionFailed')))}
                    >
                      <ExternalLink size={13} /> {t(lang, 'launchDesktopPen')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
