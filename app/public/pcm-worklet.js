// Gives the microphone's sound to lib/liveSpeech.ts as 16-bit samples, 16000 a second.
class Pcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = new Int16Array(512);
    this.filled = 0;
    this.sum = 0;
    this.count = 0;
    this.phase = 0;
  }

  process([input]) {
    const sound = input[0];
    if (!sound) return true;
    for (let i = 0; i < sound.length; i++) {
      // The average of the samples that fall into one step. At 16000 Hz each step is one sample.
      this.sum += sound[i];
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.out[this.filled++] = Math.max(-1, Math.min(1, this.sum / this.count)) * 32767;
      this.sum = this.count = 0;
      if (this.filled === this.out.length) {
        this.port.postMessage(this.out);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm', Pcm);
