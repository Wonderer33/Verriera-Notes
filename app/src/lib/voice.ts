import { t } from './i18n';
import type { UILanguage, Settings, VoiceEngine, WhisperStatus } from '../types';

export type ResolvedVoiceEngine = Exclude<VoiceEngine, 'auto'>;

export const LOCAL_RECORDING_SECONDS = 300;

/** Stops a recording after `seconds` (the full limit by default, less when earlier clips use part of it). */
export function limitLocalRecording(recorder: MediaRecorder, stop: () => void, seconds = LOCAL_RECORDING_SECONDS): void {
  const timeout = window.setTimeout(() => {
    if (recorder.state === 'recording') stop();
  }, Math.max(1, Math.min(seconds, LOCAL_RECORDING_SECONDS)) * 1000);
  recorder.addEventListener('stop', () => window.clearTimeout(timeout), { once: true });
}

export interface BrowserCapabilities {
  secureContext: boolean;
  directMic: boolean;
  serviceWorker: boolean;
  browserSpeech: boolean;
  nativeAudioCapture: boolean;
}

export function getBrowserCapabilities(): BrowserCapabilities {
  if (typeof window === 'undefined') {
    return { secureContext: false, directMic: false, serviceWorker: false, browserSpeech: false, nativeAudioCapture: false };
  }
  const secureContext = Boolean(window.isSecureContext);
  const directMic = Boolean(
    secureContext &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined'
  );
  const serviceWorker = Boolean(secureContext && 'serviceWorker' in navigator);
  const browserSpeech = Boolean(secureContext && browserSpeechSupported());
  const nativeAudioCapture = typeof document !== 'undefined' && 'capture' in document.createElement('input');
  return { secureContext, directMic, serviceWorker, browserSpeech, nativeAudioCapture };
}

export function browserSpeechSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as any;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function resolveVoiceEngine(settings: Settings, whisper: WhisperStatus): ResolvedVoiceEngine {
  const chosen = settings.voiceEngine || 'auto';
  const hasBrowser = browserSpeechSupported();
  const hasCloud = Boolean(whisper.cloud?.configured);
  const hasLocal = whisper.available;
  // Remote recognition requires an explicit selection.
  if (chosen === 'cloud') return hasCloud ? 'cloud' : 'record';
  if (chosen === 'browser') return hasBrowser ? 'browser' : 'record';
  if (chosen === 'record') return 'record';
  return hasLocal ? 'local' : 'record';
}

/** Whether words appear while the user speaks. On a processor they would come too late to help. */
export function liveSpeechOn(settings: Settings, whisper: WhisperStatus): boolean {
  return Boolean(settings.voiceLive && whisper.gpu) && resolveVoiceEngine(settings, whisper) === 'local';
}

export function voiceEngineBadge(engine: ResolvedVoiceEngine, whisper: WhisperStatus, lang: UILanguage): string {
  if (engine === 'local') return whisper.gpu ? 'Whisper GPU' : 'Whisper CPU';
  if (engine === 'cloud') return `${t(lang, 'voiceCloudLabel')} (${whisper.cloud?.provider || 'API'})`;
  if (engine === 'browser') return t(lang, 'voiceLiveLabel');
  return t(lang, 'voiceRecordLabel');
}

/** Adds spoken words to a text, in place of the selection `at` or else at the end. */
export function addSpoken(text: string, spoken: string, line = false, at: [number, number] = [text.length, text.length]): { text: string; cursor: number } {
  let words = spoken.trim();
  if (line) words = words.replace(/\s+/g, ' ').replace(/([^.])[.。]$/, '$1');
  const before = text.slice(0, at[0]);
  const after = text.slice(at[1]);
  const start = before + (before && !/\s$/.test(before) ? ' ' : '') + words;
  return { text: start + (after && !/^[\s.,;:!?)]/.test(after) ? ' ' : '') + after, cursor: start.length };
}

export interface BrowserDictationController {
  stop: () => void;
}

export function startBrowserDictation(
  lang: UILanguage,
  language: string,
  callbacks: {
    onText: (finalText: string) => void;
    onError: (msg: string) => void;
    onEnd: () => void;
  }
): BrowserDictationController {
  const w = window as any;
  const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!SR) {
    callbacks.onError(t(lang, 'liveUnsupported'));
    callbacks.onEnd();
    return { stop: () => {} };
  }
  const rec = new SR();
  const spoken = language === 'auto' ? 'en' : language;
  // Whisper's jw is jv for browsers (see externalLanguageCode in languages.ts; kept inline so this file has no imports).
  rec.lang = spoken === 'en' ? 'en-US' : spoken === 'bg' ? 'bg-BG' : spoken === 'pt' ? 'pt-BR' : spoken === 'jw' ? 'jv' : spoken;
  rec.continuous = true;
  rec.interimResults = false;
  rec.onresult = (ev: any) => {
    let chunk = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      if (ev.results[i].isFinal) chunk += `${ev.results[i][0].transcript} `;
    }
    if (chunk.trim()) callbacks.onText(chunk.trim());
  };
  rec.onerror = (ev: any) => {
    callbacks.onError(t(lang, 'liveError').replace('{error}', ev.error || '?'));
  };
  rec.onend = () => callbacks.onEnd();
  rec.start();
  return {
    stop: () => {
      try {
        rec.stop();
      } catch {}
    },
  };
}
