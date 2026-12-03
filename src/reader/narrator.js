/**
 * Sentence-by-sentence narrator with prefetch and pause/resume.
 * It owns no DOM; the reader UI subscribes to its events.
 */

export class Narrator {
  constructor({ ctx, engine, getSettings, getVoiceState, onEvent }) {
    this.ctx = ctx;
    this.engine = engine;
    this.getSettings = getSettings;
    this.getVoiceState = getVoiceState;
    this.onEvent = onEvent || (() => {});
    this.sentences = [];
    this.index = 0;
    this.state = "idle";
    this.token = 0;
    this.buffers = new Map();
    this.prefetching = new Set();
    this.pausedOffset = 0;
    this.levelFrame = 0;
    this.lastFallback = "";
  }

  setSentences(sentences, { title = "" } = {}) {
    this.stop();
    this.sentences = Array.isArray(sentences) ? sentences.filter((sentence) => typeof sentence === "string" && sentence.trim()) : [];
    this.title = title;
    this.index = 0;
    this.buffers.clear();
    this.prefetching.clear();
    this.emit({ type: "sentences", sentences: this.sentences, title });
  }

  emit(event) {
    try { this.onEvent(event); } catch (error) { console.warn("Narrator listener failed", error); }
  }

  setState(state, extra = {}) {
    this.state = state;
    this.emit({ type: "state", state, index: this.index, total: this.sentences.length, ...extra });
  }

  async bufferFor(index, { strict = false } = {}) {
    const sentence = this.sentences[index];
    if (!sentence) throw new Error("No sentence at that position.");
    const settings = this.getSettings();
    const voiceState = this.getVoiceState?.() ?? {};
    const speed = Number(settings.speed) || 1;
    const key = `${settings.characterId}|${speed}|${settings.engine}|${settings.edgeVoice}|${settings.rvcUrl}|${voiceState?.hasRef ? "ref" : "noref"}|${sentence}`;
    const cached = this.buffers.get(key);
    if (cached) return cached;

    const engineMode = settings.engine === "clone" && voiceState.hasRef
      ? "clone"
      : settings.engine === "rvc" ? "rvc" : "edge";
    const result = await this.ctx.call("tts", {
      text: sentence,
      characterId: settings.characterId,
      engine: engineMode,
      edgeVoice: settings.edgeVoice,
      rate: Math.round((speed - 1) * 100),
      pitch: 0,
      speed,
      cloneUrl: settings.cloneUrl,
      rvcUrl: settings.rvcUrl,
      strict: strict || engineMode === "edge",
    });
    if (!result || typeof result.audioBase64 !== "string") throw new Error("The voice service returned no audio.");
    const buffer = await this.engine.decodeBase64(result.audioBase64);
    this.buffers.set(key, buffer);
    if (this.buffers.size > 24) {
      const first = this.buffers.keys().next().value;
      this.buffers.delete(first);
    }
    if (result.fallbackReason && result.fallbackReason !== this.lastFallback) {
      this.lastFallback = result.fallbackReason;
      this.emit({ type: "notice", level: "warning", message: `Cloned voice unavailable: ${result.fallbackReason}. Using English TTS.` });
    }
    return buffer;
  }

  prefetch(index) {
    if (index < 0 || index >= this.sentences.length) return;
    const settings = this.getSettings();
    const voiceState = this.getVoiceState?.() ?? {};
    const key = `${settings.characterId}|${Number(settings.speed) || 1}|${settings.engine}|${settings.edgeVoice}|${settings.rvcUrl}|${voiceState?.hasRef ? "ref" : "noref"}|${this.sentences[index]}`;
    if (this.buffers.has(key) || this.prefetching.has(key)) return;
    this.prefetching.add(key);
    this.bufferFor(index).catch(() => {}).finally(() => this.prefetching.delete(key));
  }

  async start(index = 0) {
    if (!this.sentences.length) {
      this.emit({ type: "notice", level: "warning", message: "There is no lesson text to read on this page." });
      return;
    }
    const unlocked = this.engine.unlock ? await this.engine.unlock() : (await this.engine.ensure(), true);
    if (!unlocked) this.emit({ type: "notice", level: "warning", message: "Sound is blocked in this window. Click the Teto chibi once to enable audio." });
    await this.play(index, 0);
  }

  async play(index, offset = 0) {
    if (!this.sentences.length) return;
    const safeIndex = Math.max(0, Math.min(index, this.sentences.length - 1));
    this.stopLevelLoop();
    this.index = safeIndex;
    this.pausedOffset = offset;
    const token = ++this.token;
    this.setState("loading");
    this.emit({ type: "sentence", index: this.index, text: this.sentences[this.index], total: this.sentences.length });
    try {
      const buffer = await this.bufferFor(this.index);
      if (token !== this.token) return;
      await this.engine.ensure();
      if (token !== this.token) return;
      this.setState("playing");
      this.engine.play(buffer, {
        offset,
        onEnded: () => {
          if (token !== this.token) return;
          this.pausedOffset = 0;
          this.emit({ type: "sentence-done", index: this.index, text: this.sentences[this.index], total: this.sentences.length });
          if (this.index + 1 < this.sentences.length) {
            void this.play(this.index + 1, 0);
          } else {
            this.setState("done");
            this.emit({ type: "done", index: this.index, total: this.sentences.length });
          }
        },
      });
      this.startLevelLoop();
      this.prefetch(this.index + 1);
      this.prefetch(this.index + 2);
      this.prefetch(this.index + 3);
    } catch (error) {
      if (token !== this.token) return;
      const message = error instanceof Error ? error.message : "Speech failed.";
      this.setState("error", { message });
      this.emit({ type: "error", message });
    }
  }

  pause() {
    if (this.state !== "playing") return;
    this.pausedOffset = this.engine.pause();
    this.token += 1;
    this.stopLevelLoop();
    this.setState("paused", { offset: this.pausedOffset });
  }

  async resume() {
    if (this.state !== "paused") return;
    const offset = this.pausedOffset;
    this.pausedOffset = 0;
    await this.play(this.index, offset);
  }

  toggle() {
    if (this.state === "playing") this.pause();
    else if (this.state === "paused") void this.resume();
    else void this.start(this.index);
  }

  stop() {
    this.token += 1;
    this.engine.stop();
    this.engine.stopClip();
    this.stopLevelLoop();
    this.pausedOffset = 0;
    if (this.sentences.length) this.setState("idle");
  }

  next() {
    if (this.index + 1 < this.sentences.length) void this.play(this.index + 1, 0);
  }

  previous() {
    if (this.index > 0) void this.play(this.index - 1, 0);
  }

  jump(index) {
    if (index >= 0 && index < this.sentences.length) void this.play(index, 0);
  }

  setSpeed(speed) {
    const next = Math.max(0.6, Math.min(1.6, Number(speed) || 1));
    this.getSettings().speed = next;
    if (this.state === "playing" || this.state === "paused") {
      this.pausedOffset = 0;
      void this.play(this.index, 0);
    }
  }

  async playClip(blob) {
    if (!blob) return;
    const previousState = this.state;
    await this.engine.unlock?.();
    this.engine.stop();
    this.stopLevelLoop();
    this.setState("clip");
    try {
      const ended = new Promise((resolve, reject) => {
        this.engine.playBlob(blob, { onEnded: resolve }).catch(reject);
      });
      this.startLevelLoop();
      await ended;
    } catch {
      this.emit({ type: "notice", level: "warning", message: "That reaction clip could not be played." });
    } finally {
      this.stopLevelLoop();
      if (this.state === "clip") this.setState(previousState === "done" ? "done" : "idle");
    }
  }

  startLevelLoop() {
    this.stopLevelLoop();
    const tick = () => {
      if (this.state !== "playing" && this.state !== "clip") return;
      this.emit({ type: "level", value: this.engine.level() });
      this.levelFrame = requestAnimationFrame(tick);
    };
    this.levelFrame = requestAnimationFrame(tick);
  }

  stopLevelLoop() {
    if (this.levelFrame) cancelAnimationFrame(this.levelFrame);
    this.levelFrame = 0;
    this.emit({ type: "level", value: 0 });
  }

  clearCache() {
    this.buffers.clear();
    this.prefetching.clear();
  }

  dispose() {
    this.stop();
    this.clearCache();
  }
}
