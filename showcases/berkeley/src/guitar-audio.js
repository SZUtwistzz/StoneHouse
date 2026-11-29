// The browser plays the public GuitarString.java recurrence at the assignment's sample rate.
const rate = 44100;
export function stringSignal(frequency, head, duration = 1.8, random = Math.random) {
  const size = Math.round(rate / frequency);
  if (!Number.isFinite(size) || size < 2 || size > rate || duration <= 0 || duration > 4)
    throw new RangeError("音高或时长超出范围");
  const queue = Float64Array.from({ length: size }, (_, i) =>
    i < head.length ? head[i] : random() - 0.5,
  );
  const pcm = new Float32Array(Math.round(duration * rate));
  let index = 0;
  for (let i = 0; i < pcm.length; i++) {
    const old = queue[index];
    const next = (index + 1) % size;
    pcm[i] = old;
    queue[index] = ((old + queue[next]) / 2) * 0.996;
    index = next;
  }
  return pcm;
}
export class GuitarAudio {
  async pluck(frequency, head) {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw new Error("当前浏览器无法播放声音。");
    this.context ||= new Context();
    const context = this.context;
    const serial = (this.serial = (this.serial || 0) + 1);
    await context.resume();
    if (serial !== this.serial || context.state === "closed") return;
    if (this.voice) {
      this.voice.stop();
      this.voice = null;
    }
    const values = stringSignal(frequency, head);
    const buffer = context.createBuffer(1, values.length, rate);
    buffer.copyToChannel(values, 0);
    const source = context.createBufferSource(),
      gain = context.createGain();
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(context.destination);
    gain.gain.setValueAtTime(0.65, context.currentTime);
    gain.gain.setValueAtTime(0.65, context.currentTime + buffer.duration - 0.09);
    gain.gain.linearRampToValueAtTime(0, context.currentTime + buffer.duration);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (this.voice === source) this.voice = null;
    };
    this.voice = source;
    source.start();
  }
  close() {
    this.serial = (this.serial || 0) + 1;
    if (this.voice) {
      this.voice.stop();
      this.voice = null;
    }
    if (this.context && this.context.state !== "closed") this.context.close().catch(() => {});
    this.context = null;
  }
}
