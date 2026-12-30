import { api } from '../api';
import { addSpoken, LOCAL_RECORDING_SECONDS } from './voice';

const RATE = 16000;
/** Seconds of new sound before the PC is asked again. A slower card is asked less often, never two times at once. */
const STEP = 0.5;

export interface LiveOptions { language: string; model?: string; mixed?: boolean }
export interface LiveSpeech {
  /** Ends the listening. Gives the speech that could not become text, or null when all of it did. */
  finish: () => Promise<File | null>;
  /** Ends it without asking for more text. Gives the speech that is not final text yet. */
  cancel: () => File | null;
}
/** `final` will not change any more and comes once. `partial` replaces the partial text before it. */
type OnText = (final: string, partial: string, language: string) => void;

/** Text while the user speaks. Null when this browser cannot give the sound. The caller stops the microphone. */
export async function startLiveSpeech(stream: MediaStream, options: LiveOptions, onText: OnText, onLimit: () => void): Promise<LiveSpeech | null> {
  let context: AudioContext | null = null;
  let node: AudioWorkletNode;
  try {
    try {
      context = new AudioContext({ sampleRate: RATE });
      context.createMediaStreamSource(stream);
    } catch {
      // Some browsers do not change the rate of a microphone. The worklet does it then.
      void context?.close();
      context = new AudioContext();
    }
    await context.audioWorklet.addModule('/pcm-worklet.js');
    node = new AudioWorkletNode(context, 'pcm', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    context.createMediaStreamSource(stream).connect(node);
    await context.resume();
  } catch {
    void context?.close();
    return null;
  }

  let sound: Int16Array[] = [];
  let length = 0;
  let asked = 0; // samples of `sound` the last answer already knew
  let heard = 0;
  let language = '';
  let partial = '';
  let errors = 0;
  let waitUntil = 0;
  let ended = false;
  let asking: Promise<void> | null = null;

  const joined = () => {
    const all = new Int16Array(length);
    let at = 0;
    for (const part of sound) { all.set(part, at); at += part.length; }
    sound = [all];
    return all;
  };
  const ask = async (last: boolean) => {
    const pcm = joined();
    const answer = await api.whisperLive(pcm, { ...options, before: language, last });
    if (answer.busy) { waitUntil = performance.now() + 400; if (last) throw new Error('busy'); return; }
    errors = 0;
    asked = pcm.length - answer.used;
    const rest = joined().slice(answer.used);
    sound = [rest];
    length = rest.length;
    language = answer.language || language;
    // An unfinished sentence often gets a full stop that the next words take away again.
    partial = answer.partial.replace(/[\s.…。]+$/, '');
    onText(answer.text, partial, language);
  };
  const close = () => {
    ended = true;
    node.port.onmessage = null;
    node.disconnect();
    void context?.close();
  };
  const rest = () => length > RATE / 4 ? wav(joined()) : null;

  node.port.onmessage = ({ data }: MessageEvent<Int16Array>) => {
    if (ended) return;
    sound.push(data);
    length += data.length;
    heard += data.length;
    if (heard >= LOCAL_RECORDING_SECONDS * RATE) { heard = 0; onLimit(); return; }
    if (asking || errors >= 3 || length - asked < STEP * RATE || performance.now() < waitUntil) return;
    asking = ask(false).catch(() => { errors++; waitUntil = performance.now() + 1000; }).finally(() => { asking = null; });
  };

  return {
    async finish() {
      close();
      await asking;
      if (!length) return null;
      try {
        await ask(true);
        return null;
      } catch {
        if (partial) onText('', '', language);
        return rest();
      }
    },
    cancel() {
      close();
      return rest();
    },
  };
}

function wav(pcm: Int16Array): File {
  const head = new DataView(new ArrayBuffer(44));
  const write = (at: number, text: string) => [...text].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  write(0, 'RIFF'); head.setUint32(4, 36 + pcm.byteLength, true); write(8, 'WAVEfmt ');
  head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true);
  head.setUint32(24, RATE, true); head.setUint32(28, RATE * 2, true); head.setUint16(32, 2, true); head.setUint16(34, 16, true);
  write(36, 'data'); head.setUint32(40, pcm.byteLength, true);
  return new File([head, pcm as BlobPart], 'voice.wav', { type: 'audio/wav' });
}

/** Where live text stands in a field: its place, what stands there now, and the whole text after the last change. */
export interface LiveSpot { at: number; text: string; value: string }

export const liveSpot = (value: string, at = value.length): LiveSpot => ({ at, text: '', value });

/** Puts live text into a field, in place of the partial text before it. What the user changed meanwhile stays. */
export function placeLive(value: string, spot: LiveSpot, final: string, partial: string): LiveSpot & { cursor: number } {
  let { at, text } = spot;
  if (value !== spot.value) {
    const after = spot.value.slice(at + text.length);
    const before = spot.value.slice(0, at);
    if (!text && !after && value.startsWith(before)) at = value.length; // written on by hand
    else if (value.startsWith(before) && value.startsWith(text, at)) { /* changed only behind it */ }
    else if (value.endsWith(text + after)) at = value.length - after.length - text.length;
    else if (text && value.includes(text)) at = value.lastIndexOf(text);
    else { at = value.length; text = ''; } // the user changed these words, so they are the user's now
  }
  let base = value.slice(0, at) + value.slice(at + text.length);
  if (final.trim()) {
    const added = addSpoken(base, final, false, [at, at]);
    base = added.text;
    at = added.cursor;
  }
  if (!partial) return { at, text: '', value: base, cursor: at };
  const added = addSpoken(base, partial, false, [at, at]);
  return { at, text: added.text.slice(at, at + added.text.length - base.length), value: added.text, cursor: added.cursor };
}
