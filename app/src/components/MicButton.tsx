import React from 'react';
import { Loader2, Mic, RotateCcw, Square } from 'lucide-react';
import type { Settings, WhisperResult, WhisperStatus } from '../types';
import { api } from '../api';
import { englishOnlyConflict, englishOnlyConflictMessage } from '../lib/languages';
import { t } from '../lib/i18n';
import {
  addSpoken, getBrowserCapabilities, limitLocalRecording, resolveVoiceEngine, startBrowserDictation,
  type BrowserDictationController,
} from '../lib/voice';

interface VoiceSetup { settings: Settings; whisper: WhisperStatus; isRemote: boolean; onToast: (msg: string) => void }
/** Set once in App, so any writing field can offer the microphone. */
export const VoiceContext = React.createContext<VoiceSetup | null>(null);

/** How speech becomes text here, or null when it can't: then there is no microphone to show. */
function useSpeechToText() {
  const voice = React.useContext(VoiceContext);
  if (!voice) return null;
  const engine = resolveVoiceEngine(voice.settings, voice.whisper);
  // A phone may not use the PC's cloud key.
  if (engine === 'record' || (engine === 'cloud' && voice.isRemote)) return null;
  return { ...voice, engine };
}

type Field = HTMLInputElement | HTMLTextAreaElement;

interface MicButtonProps {
  value?: string;
  onChange?: (text: string) => void;
  /** Receives the spoken text instead, for editors that insert it themselves. */
  onText?: (text: string) => void;
  /** With the field, text goes in at the cursor while the field is in use. */
  field?: React.RefObject<Field | null>;
  /** One line, such as a task: no line breaks and no full stop at the end. */
  line?: boolean;
  disabled?: boolean;
  className?: string;
}

// Only one of these buttons listens at a time.
let stopListening: (() => void) | null = null;

/** Speech to text for the field beside it. Shown only when speech to text is set up. */
export const MicButton: React.FC<MicButtonProps> = (props) => {
  const voice = useSpeechToText();
  const [state, setState] = React.useState<'idle' | 'starting' | 'listening' | 'writing' | 'failed'>('idle');
  const now = React.useRef({ props, voice });
  now.current = { props, voice };
  const recorder = React.useRef<MediaRecorder | null>(null);
  const live = React.useRef<BrowserDictationController | null>(null);
  const kept = React.useRef<File | null>(null);
  const mounted = React.useRef(true);

  const stop = React.useCallback(() => {
    live.current?.stop();
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stop(); };
  }, [stop]);

  // Like the Stream microphone, it does not go on listening in the background.
  React.useEffect(() => {
    if (state !== 'listening') return;
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [state, stop]);

  const insert = (spoken: string) => {
    const { value = '', onChange, onText, field, line } = now.current.props;
    if (onText) { onText(spoken); return; }
    const el = field?.current;
    const inUse = !!el && document.activeElement === el;
    // A cursor at the very start means the field was only just opened, so the words go at the end.
    const at: [number, number] | undefined = inUse && el.selectionEnd ? [el.selectionStart ?? value.length, el.selectionEnd] : undefined;
    const added = addSpoken(value, spoken, line, at);
    onChange?.(added.text);
    if (el && inUse) window.requestAnimationFrame(() => el.setSelectionRange(added.cursor, added.cursor));
  };

  const write = async (file: File) => {
    const { voice } = now.current;
    if (!voice) return;
    const { settings, onToast } = voice;
    const lang = settings.uiLanguage || 'en';
    setState('writing');
    try {
      const res: WhisperResult = voice.engine === 'cloud'
        ? await api.cloudTranscribe(file, { language: settings.whisperLanguage, save: false, filename: file.name })
        : await api.whisperTranscribe(file, {
            language: settings.whisperLanguage, model: settings.whisperModel, mixed: settings.whisperMixed, save: false, filename: file.name,
          });
      kept.current = null;
      if (!mounted.current) return;
      setState('idle');
      if (res.text?.trim()) insert(res.text);
      else onToast(t(lang, 'micNothing'));
      if (res.truncated) onToast(t(lang, 'localTruncated'));
    } catch (err: any) {
      if (!mounted.current) return;
      // The first failure keeps the recording for another try. After a second one, a new recording can start.
      const again = kept.current !== file;
      kept.current = again ? file : null;
      setState(again ? 'failed' : 'idle');
      onToast(again ? t(lang, 'micFailed') : err.message);
    }
  };

  if (!voice) return null;
  const { settings, engine, onToast } = voice;
  const lang = settings.uiLanguage || 'en';

  const pickRecording = () => {
    // Without HTTPS the browser blocks the microphone, so the phone's own recorder is used.
    onToast(t(lang, 'nativeRecorderFallback'));
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*';
    input.setAttribute('capture', '');
    input.onchange = () => { if (input.files?.[0]) void write(input.files[0]); };
    input.click();
  };

  const start = async () => {
    stopListening?.();
    // Ready to press Enter or go on writing afterwards. On a touch screen this would open the keyboard.
    const el = props.field?.current;
    if (el && document.activeElement !== el && window.matchMedia('(pointer: fine)').matches) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
    if (engine === 'browser') {
      stopListening = stop;
      setState('listening');
      live.current = startBrowserDictation(lang, settings.whisperLanguage, {
        onText: (text) => { if (mounted.current) insert(text); },
        onError: onToast,
        onEnd: () => {
          live.current = null;
          if (stopListening === stop) stopListening = null;
          if (mounted.current) setState('idle');
        },
      });
      return;
    }
    if (engine === 'local' && englishOnlyConflict(settings.whisperModel, settings.whisperLanguage)) {
      onToast(englishOnlyConflictMessage(settings.whisperModel, lang));
      return;
    }
    if (!getBrowserCapabilities().directMic) { pickRecording(); return; }
    setState('starting');
    let stream: MediaStream | null = null;
    try {
      if (engine === 'local') api.whisperWarm(settings.whisperModel).catch(() => {});
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const tracks = stream.getTracks();
      if (!mounted.current) { tracks.forEach((track) => track.stop()); return; }
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type));
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : {});
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        tracks.forEach((track) => track.stop());
        recorder.current = null;
        if (stopListening === stop) stopListening = null;
        if (!mounted.current) return;
        if (!chunks.length) { setState('idle'); onToast(t(lang, 'micNothing')); return; }
        const type = rec.mimeType || mime || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        void write(new File(chunks, `voice.${ext}`, { type }));
      };
      rec.start();
      recorder.current = rec;
      stopListening = stop;
      limitLocalRecording(rec, () => { rec.stop(); onToast(t(lang, 'localStopped')); });
      setState('listening');
    } catch (err: any) {
      stream?.getTracks().forEach((track) => track.stop());
      if (!mounted.current) return;
      setState('idle');
      onToast(err?.name === 'NotAllowedError' ? t(lang, 'micDenied') : err?.message || t(lang, 'micDenied'));
    }
  };

  const label = t(lang, state === 'listening' ? 'micStop' : state === 'failed' ? 'micRetry' : state === 'writing' ? 'micWriting' : 'micSpeak');
  return (
    <button
      type="button"
      className={`comp-btn comp-mic-btn mic-btn ${state === 'listening' ? 'recording' : state === 'writing' ? 'busy' : ''} ${props.className || ''}`}
      title={label}
      aria-label={label}
      disabled={props.disabled || state === 'starting' || state === 'writing'}
      // The field keeps its cursor, so the text goes in where the user was writing.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        if (state === 'listening') stop();
        else if (state === 'failed' && kept.current) void write(kept.current);
        else void start();
      }}
    >
      {state === 'listening' ? <Square size={10} fill="currentColor" /> : state === 'writing' ? <Loader2 size={14} className="spin" />
        : state === 'failed' ? <RotateCcw size={14} /> : <Mic size={14} />}
    </button>
  );
};

/** Puts the microphone in the corner of a text field. Without speech to text it leaves the field as it was. */
export const MicField: React.FC<MicButtonProps & { children: React.ReactElement<{ ref?: React.Ref<any> }> }> = ({ children, ...mic }) => {
  const own = React.useRef<Field | null>(null);
  const field = mic.field || own;
  const shown = !!useSpeechToText();
  return (
    <div className={`mic-field ${shown ? 'has-mic' : ''}`}>
      {mic.field ? children : React.cloneElement(children, { ref: own })}
      <MicButton {...mic} field={field} />
    </div>
  );
};
