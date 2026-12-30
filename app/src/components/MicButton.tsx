import React from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Mic, RotateCcw, Square } from 'lucide-react';
import type { Settings, WhisperResult, WhisperStatus } from '../types';
import { api } from '../api';
import { englishOnlyConflict, englishOnlyConflictMessage, liveDictationLanguage } from '../lib/languages';
import { t } from '../lib/i18n';
import { newLocalId } from '../lib/offlineStore';
import {
  addSpoken, getBrowserCapabilities, limitLocalRecording, liveSpeechOn, resolveVoiceEngine, startBrowserDictation,
  type BrowserDictationController,
} from '../lib/voice';
import { liveSpot, placeLive, startLiveSpeech, type LiveSpeech, type LiveSpot } from '../lib/liveSpeech';

interface VoiceSetup { settings: Settings; whisper: WhisperStatus; isRemote: boolean; onToast: (msg: string) => void;
  /** Keeps a recording that could not become text here, as a voice memo in Stream. */
  onKeepRecording: (file: File) => Promise<unknown> }
/** Set once in App, so any writing field can offer the microphone. */
export const VoiceContext = React.createContext<VoiceSetup | null>(null);

/** How speech becomes text here, or null when it can't: then there is no microphone to show. */
export function useSpeechToText() {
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
  /** Receives the spoken text instead, for editors that insert it themselves. False means it could not be inserted. */
  onText?: (text: string, language: string) => boolean;
  /** Live dictation arrives in parts. This waits for the end and gives them as one text. */
  whole?: boolean;
  /** The look of the button, instead of the one for text fields. */
  look?: string;
  iconSize?: number;
  /** What the button is called while it is not listening. */
  label?: string;
  /** Closing the editor keeps an unfinished recording in Stream. Elsewhere, closing a dialog cancels it. */
  keep?: boolean;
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
  const available = useSpeechToText();
  const [state, setState] = React.useState<'idle' | 'starting' | 'listening' | 'writing' | 'failed'>('idle');
  const lastVoice = React.useRef(available);
  if (available) lastVoice.current = available;
  // Speech to text can be turned off on the PC during a recording. The button then stays until that one is done.
  const voice = available || (state === 'idle' ? null : lastVoice.current);
  const now = React.useRef({ props, voice });
  now.current = { props, voice };
  const recorder = React.useRef<MediaRecorder | null>(null);
  const live = React.useRef<BrowserDictationController | null>(null);
  /** Local speech that becomes text while the user speaks. */
  const talk = React.useRef<{ speech: LiveSpeech; stream: MediaStream; end: () => void } | null>(null);
  const [caption, setCaption] = React.useState('');
  /** The recording that is not text yet, with the id the PC knows it by. */
  const kept = React.useRef<{ file: File; job: string; failed?: boolean } | null>(null);
  const mounted = React.useRef(true);

  const stop = React.useCallback(() => {
    live.current?.stop();
    talk.current?.end();
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  /** Moves the recording to Stream. It stays here if that fails too. */
  const keepInStream = React.useCallback(async (file: File) => {
    const { voice } = now.current;
    if (!voice) return false;
    const lang = voice.settings.uiLanguage || 'en';
    try {
      await voice.onKeepRecording(file);
    } catch (err: any) {
      voice.onToast(err?.message || t(lang, 'micFailed'));
      return false;
    }
    voice.onToast(t(lang, 'micKept'));
    return true;
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stop();
      // While the text is still being made, write() decides when it is done.
      if (kept.current?.failed) { void keepInStream(kept.current.file); kept.current = null; }
    };
  }, [stop, keepInStream]);

  // Like the Stream microphone, it does not go on listening in the background.
  React.useEffect(() => {
    if (state !== 'listening') return;
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [state, stop]);

  // A recording that waits for another try is only in memory, and a phone may close an app in the background.
  React.useEffect(() => {
    if (state !== 'failed') return;
    const hidden = async () => {
      const mine = kept.current;
      if (!document.hidden || !mine?.failed) return;
      kept.current = null;
      if (await keepInStream(mine.file)) { if (mounted.current && !kept.current) setState('idle'); }
      else if (!kept.current) kept.current = mine;
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [state, keepInStream]);

  const insert = (spoken: string, language: string): boolean => {
    const { value = '', onChange, onText, field, line } = now.current.props;
    if (onText) return onText(spoken, language);
    const el = field?.current;
    const inUse = !!el && document.activeElement === el;
    // A cursor at the very start means the field was only just opened, so the words go at the end.
    const at: [number, number] | undefined = inUse && el.selectionEnd ? [el.selectionStart ?? value.length, el.selectionEnd] : undefined;
    const added = addSpoken(value, spoken, line, at);
    onChange?.(added.text);
    if (el && inUse) window.requestAnimationFrame(() => el.setSelectionRange(added.cursor, added.cursor));
    return true;
  };

  const write = async (file: File) => {
    const { voice } = now.current;
    if (!voice) return;
    const { settings, onToast } = voice;
    const lang = settings.uiLanguage || 'en';
    const again = kept.current?.file === file;
    const mine = again && kept.current ? kept.current : { file, job: newLocalId('dictation') };
    mine.failed = false;
    kept.current = mine;
    if (mounted.current) setState('writing');
    try {
      const res: WhisperResult = voice.engine === 'cloud'
        ? await api.cloudTranscribe(file, { language: settings.whisperLanguage, save: false, filename: file.name })
        : await api.whisperDictate(file, {
            job: mine.job, language: settings.whisperLanguage, model: settings.whisperModel, mixed: settings.whisperMixed, filename: file.name,
          });
      kept.current = null;
      const heard = Boolean(res.text?.trim());
      if (!mounted.current) {
        if (heard && now.current.props.keep) await keepInStream(file);
        return;
      }
      setState('idle');
      if (!heard) onToast(t(lang, 'micNothing'));
      else if (!insert(res.text, res.language) && !await keepInStream(file) && !kept.current) {
        // Neither here nor in Stream: hold on to the recording, so the button can try again.
        mine.failed = true;
        kept.current = mine;
        if (mounted.current) setState('failed');
      }
      if (res.truncated) onToast(t(lang, 'localTruncated'));
    } catch (err: any) {
      if (!mounted.current) {
        kept.current = null;
        if (now.current.props.keep) await keepInStream(file);
        return;
      }
      mine.failed = true;
      setState('failed');
      if (!again) {
        onToast(`${t(lang, 'micFailed')}${err?.data?.error ? ` (${err.data.error})` : ''}`);
        return;
      }
      // A second failure moves the recording to Stream, so a new one can start and nothing is lost.
      if (await keepInStream(file) && kept.current === mine) {
        kept.current = null;
        if (mounted.current) setState('idle');
      }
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

  /** Writes while the user speaks. False when this browser cannot, so the speech is recorded instead. */
  const startTalk = async (stream: MediaStream): Promise<boolean> => {
    const { settings, onToast } = voice;
    const box = props.field?.current;
    const inUse = box && document.activeElement === box && box.selectionEnd;
    let spot: LiveSpot = liveSpot(props.value || '', inUse ? box.selectionEnd! : undefined);
    let said = '';
    let spoken = '';
    const show = (final: string, partial: string, language: string) => {
      spoken = language;
      if (!mounted.current) return;
      const { value = '', onChange, onText, field, whole } = now.current.props;
      if (onText) {
        // Such an editor takes finished text only, so the words that can still change are shown below it.
        if (whole || (final && !onText(final, language))) said = `${said} ${final}`.trim();
        setCaption(`${said} ${partial}`.trim());
        return;
      }
      const el = field?.current;
      const focused = !!el && document.activeElement === el;
      const [from, to] = focused ? [el.selectionStart ?? 0, el.selectionEnd ?? 0] : [0, 0];
      const follows = to === spot.at + spot.text.length || to === spot.value.length;
      const next = placeLive(value, spot, final, partial);
      const moved = to > next.at ? next.value.length - value.length : 0;
      spot = next;
      if (next.value === value) return;
      onChange?.(next.value);
      if (focused) window.requestAnimationFrame(() => {
        if (follows) el.setSelectionRange(next.cursor, next.cursor);
        else el.setSelectionRange(from + moved, to + moved);
      });
    };
    const speech = await startLiveSpeech(stream, {
      language: settings.whisperLanguage, model: settings.whisperModel, mixed: settings.whisperMixed,
    }, show, () => { talk.current?.end(); onToast(t(settings.uiLanguage || 'en', 'localStopped')); });
    if (!speech) return false;
    const end = () => {
      talk.current = null;
      if (stopListening === stop) stopListening = null;
      stream.getTracks().forEach((track) => track.stop());
      if (!mounted.current) {
        const rest = speech.cancel();
        if (rest && now.current.props.keep) void keepInStream(rest);
        return;
      }
      setState('writing');
      void speech.finish().then(async (rest) => {
        if (!mounted.current) {
          if (rest && now.current.props.keep) await keepInStream(rest);
          return;
        }
        setCaption('');
        setState('idle');
        await new Promise((done) => window.setTimeout(done)); // the last words are in the field after this
        const { value = '', onChange, line } = now.current.props;
        // A task does not end with a full stop.
        if (line && value === spot.value && spot.at && /[^.][.。]$/.test(value.slice(0, spot.at))) {
          onChange?.(value.slice(0, spot.at - 1) + value.slice(spot.at));
        }
        if (said && !insert(said, spoken)) {
          onToast(t(settings.uiLanguage || 'en', 'micFailed'));
          await navigator.clipboard?.writeText(said).catch(() => {});
        }
        if (rest) await write(rest);
        else if (!spoken) onToast(t(settings.uiLanguage || 'en', 'micNothing'));
      });
    };
    talk.current = { speech, stream, end };
    if (!mounted.current) { end(); return true; }
    stopListening = stop;
    setState('listening');
    return true;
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
      const parts: string[] = [];
      const spokenLanguage = liveDictationLanguage(settings.whisperLanguage);
      live.current = startBrowserDictation(lang, settings.whisperLanguage, {
        onText: (text) => {
          if (now.current.props.whole) parts.push(text);
          else if (mounted.current) insert(text, spokenLanguage);
        },
        onError: onToast,
        onEnd: () => {
          live.current = null;
          if (stopListening === stop) stopListening = null;
          if (!mounted.current) return;
          setState('idle');
          if (parts.length) insert(parts.join(' '), spokenLanguage);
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
      if (liveSpeechOn(settings, voice.whisper) && await startTalk(stream)) return;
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
        if (!mounted.current && !now.current.props.keep) return;
        if (!chunks.length) { setState('idle'); onToast(t(lang, 'micNothing')); return; }
        const type = rec.mimeType || mime || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const file = new File(chunks, `voice.${ext}`, { type });
        if (mounted.current) void write(file);
        else void keepInStream(file);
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

  const size = props.iconSize || 14;
  const label = state === 'idle' && props.label ? props.label : t(lang, state === 'listening' ? 'micStop' : state === 'failed' ? 'micRetry' : state === 'writing' ? 'micWriting' : 'micSpeak');
  return (<>
    <button
      type="button"
      className={`${props.look || 'comp-btn comp-mic-btn'} mic-btn ${state === 'listening' ? 'recording' : state === 'writing' ? 'busy' : ''} ${props.className || ''}`}
      title={label}
      aria-label={label}
      disabled={props.disabled || state === 'starting' || state === 'writing'}
      // The field keeps its cursor, so the text goes in where the user was writing.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        if (state === 'listening') stop();
        else if (state === 'failed' && kept.current) void write(kept.current.file);
        else void start();
      }}
    >
      {state === 'listening' ? <Square size={size - 4} fill="currentColor" /> : state === 'writing' ? <Loader2 size={size} className="spin" />
        : state === 'failed' ? <RotateCcw size={size} /> : <Mic size={size} />}
    </button>
    {caption && createPortal(<LiveCaption text={caption} />, document.body)}
  </>);
};

const LiveCaption: React.FC<{ text: string }> = ({ text }) => (
  <div className="live-caption" aria-hidden="true"><Mic size={14} /><span>{text.length > 220 ? '…' + text.slice(-220) : text}</span></div>
);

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
