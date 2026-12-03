/** Shared Web Audio graph: speech buffers, reaction clips and a level meter. */

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export class AudioEngine {
  constructor() {
    this.context = null;
    this.master = null;
    this.analyser = null;
    this.data = null;
    this.source = null;
    this.startedAt = 0;
    this.offset = 0;
    this.duration = 0;
    this.onEnded = null;
    this.clipSource = null;
    this.clipOnEnded = null;
    this.disposed = false;
    this.onStateChange = null;
  }

  async ensure() {
    if (this.disposed) throw new Error("Audio engine is closed.");
    if (!this.context) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) throw new Error("This window has no Web Audio support.");
      this.context = new Ctor();
      this.context.onstatechange = () => this.onStateChange?.(this.context?.state);
      this.master = this.context.createGain();
      this.master.gain.value = 1;
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.55;
      this.data = new Uint8Array(this.analyser.fftSize);
      this.master.connect(this.analyser);
      this.analyser.connect(this.context.destination);
    }
    // A context created outside a gesture starts suspended. Never block decode
    // or playback on that promise; unlock() performs the gesture-bound resume.
    if (this.context.state === "suspended" || this.context.state === "interrupted") {
      this.context.resume().catch(() => {});
    }
    return this.context;
  }

  get running() {
    return this.context?.state === "running";
  }

  /**
   * Resume the output inside a trusted pointer gesture and force the audio
   * device open with a silent buffer. Returns false when Chromium still keeps
   * the context suspended so the caller can tell the learner what to click.
   */
  async unlock() {
    await this.ensure();
    if (!this.context) return false;
    if (this.context.state !== "running") {
      await Promise.race([
        this.context.resume().catch(() => {}),
        new Promise((resolve) => window.setTimeout(resolve, 400)),
      ]);
    }
    try {
      const buffer = this.context.createBuffer(1, 1, this.context.sampleRate || 44100);
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.context.destination);
      source.start(0);
    } catch { /* ignore */ }
    return this.context.state === "running";
  }

  async decodeBase64(base64) {
    await this.ensure();
    const data = base64ToArrayBuffer(base64);
    return this.context.decodeAudioData(data);
  }

  async decodeBlob(blob) {
    await this.ensure();
    return this.context.decodeAudioData(await blob.arrayBuffer());
  }

  play(buffer, { offset = 0, onEnded = null } = {}) {
    if (!this.context) throw new Error("Audio is not ready.");
    if (this.context.state !== "running") this.context.resume().catch(() => {});
    this.stop();
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.master);
    this.offset = Math.max(0, Math.min(offset, Math.max(0, buffer.duration - 0.02)));
    this.duration = buffer.duration;
    this.startedAt = this.context.currentTime - this.offset;
    this.source = source;
    this.onEnded = onEnded;
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      const callback = this.onEnded;
      this.onEnded = null;
      if (callback) callback();
    };
    source.start(0, this.offset);
    return source;
  }

  stop() {
    const source = this.source;
    this.source = null;
    this.onEnded = null;
    if (source) {
      try { source.stop(); } catch { /* already stopped */ }
    }
  }

  currentOffset() {
    if (!this.context || !this.source) return this.offset;
    return Math.max(0, Math.min(this.duration, this.context.currentTime - this.startedAt));
  }

  pause() {
    const offset = this.currentOffset();
    this.stop();
    this.offset = offset;
    return offset;
  }

  async playBlob(blob, { onEnded = null } = {}) {
    const buffer = await this.decodeBlob(blob);
    this.stopClip();
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.master);
    this.clipSource = source;
    this.clipOnEnded = onEnded;
    source.onended = () => {
      if (this.clipSource !== source) return;
      this.clipSource = null;
      const callback = this.clipOnEnded;
      this.clipOnEnded = null;
      if (callback) callback();
    };
    source.start(0);
    return buffer.duration;
  }

  stopClip() {
    const source = this.clipSource;
    this.clipSource = null;
    const callback = this.clipOnEnded;
    this.clipOnEnded = null;
    if (source) {
      try { source.stop(); } catch { /* already stopped */ }
    }
    if (callback) callback();
  }

  /** 0..1 mouth openness from the live speech/clip signal. */
  level() {
    if (!this.analyser) return 0;
    this.analyser.getByteTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i += 1) {
      const value = (this.data[i] - 128) / 128;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / this.data.length);
    const shaped = Math.min(1, Math.max(0, (rms - 0.012) * 7.5));
    return shaped;
  }

  async dispose() {
    this.disposed = true;
    this.stop();
    this.stopClip();
    if (this.context) {
      try { await this.context.close(); } catch { /* already closed */ }
      this.context = null;
    }
  }
}
