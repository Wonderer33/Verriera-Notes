// Several unsent recordings in one composer become one voice memo: they are decoded,
// joined in order with a short pause and saved as a single mono WAV file, so the
// memo keeps one audio file and one transcript.

/** Silence placed between joined recordings. */
export const CLIP_GAP_SECONDS = 0.3;
// 24 kHz mono keeps speech clear; Whisper resamples to 16 kHz anyway.
const JOIN_SAMPLE_RATE = 24_000;

const knownSeconds = new WeakMap<Blob, number>();

/** Records a clip's length when it is already known (for example, timed while recording). */
export function rememberClipSeconds(clip: Blob, seconds: number): void {
  if (Number.isFinite(seconds) && seconds >= 0) knownSeconds.set(clip, seconds);
}

async function decodeClip(clip: Blob, sampleRate: number): Promise<AudioBuffer> {
  const Ctx: typeof OfflineAudioContext | undefined =
    window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
  if (!Ctx) throw new Error('This browser cannot decode audio');
  const ctx = new Ctx(1, 1, sampleRate);
  const data = await clip.arrayBuffer();
  return new Promise<AudioBuffer>((resolve, reject) => {
    // Older Safari only supports the callback form; newer browsers also return a promise.
    const maybe = ctx.decodeAudioData(data, resolve, reject) as Promise<AudioBuffer> | undefined;
    if (maybe && typeof maybe.then === 'function') maybe.then(resolve, reject);
  });
}

/** Length of a clip in seconds, or null when the browser cannot decode it. */
export async function clipSeconds(clip: Blob): Promise<number | null> {
  const known = knownSeconds.get(clip);
  if (known !== undefined) return known;
  try {
    const seconds = (await decodeClip(clip, 8_000)).duration;
    knownSeconds.set(clip, seconds);
    return seconds;
  } catch {
    return null;
  }
}

/** Total length of staged clips, including the pauses that joining adds between them. */
export async function stagedSeconds(clips: Blob[]): Promise<number> {
  let total = 0;
  for (const clip of clips) total += (await clipSeconds(clip)) ?? 0;
  return total + CLIP_GAP_SECONDS * Math.max(0, clips.length - 1);
}

function wavHeader(samples: number, sampleRate: number): ArrayBuffer {
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) v.setUint8(offset + i, text.charCodeAt(i));
  };
  const dataBytes = samples * 2;
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true);          // PCM chunk size
  v.setUint16(20, 1, true);           // PCM format
  v.setUint16(22, 1, true);           // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);           // block align
  v.setUint16(34, 16, true);          // bits per sample
  ascii(36, 'data');
  v.setUint32(40, dataBytes, true);
  return header;
}

/** Joins clips in order into one WAV file. A single clip is returned unchanged. */
export async function joinClips(clips: File[]): Promise<File> {
  if (clips.length === 1) return clips[0];
  if (!clips.length) throw new Error('No recordings to join');
  const gap = Math.round(CLIP_GAP_SECONDS * JOIN_SAMPLE_RATE);
  const buffers: AudioBuffer[] = [];
  for (const clip of clips) buffers.push(await decodeClip(clip, JOIN_SAMPLE_RATE));
  const total = buffers.reduce((sum, b) => sum + b.length, 0) + gap * (buffers.length - 1);
  const pcm = new Int16Array(total);
  let offset = 0;
  buffers.forEach((buffer, index) => {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
    for (let i = 0; i < buffer.length; i++) {
      let sample = 0;
      for (const data of channels) sample += data[i];
      sample = Math.max(-1, Math.min(1, sample / channels.length));
      pcm[offset + i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    offset += buffer.length + (index < buffers.length - 1 ? gap : 0);
  });
  const file = new File([wavHeader(total, JOIN_SAMPLE_RATE), pcm.buffer], `voice_${Date.now()}.wav`, { type: 'audio/wav' });
  rememberClipSeconds(file, total / JOIN_SAMPLE_RATE);
  return file;
}
