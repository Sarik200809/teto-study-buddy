/** Teto Study Buddy — LearnHarness frontend entry. */

import {
  DEFAULT_SETTINGS, loadSettings, saveSettings, listAssets,
} from "./reader/assets.js";
import { findCharacter, loadCatalog, pluginAssetUrl } from "./reader/catalog.js";
import { AudioEngine } from "./reader/audio.js";
import { Narrator } from "./reader/narrator.js";
import { Stage2D } from "./reader/stage2d.js";
import { Stage3DAdapter } from "./reader/stage3dadapter.js";
import { mountReader } from "./reader/ui.js";
import { open3DDialog, openAssetsDialog, openVoiceDialog } from "./reader/dialogs.js";
import { markdownToSpeech, selectPassages, splitSentences } from "./reader/extract.js";
import { InlineReader, visibleLessonBlocks, sentenceIndexForBlock } from "./inline-reader.js";
import { FloatingHead } from "./floating-head.js";
import { Progress } from "./reader/progress.js";
import {
  EDGE_VOICES, ENGINES, FISH_DEFAULT_VOICE, FISH_MODELS, engineForSource, setEngine, ttsRequest, voiceSource,
} from "./reader/tts-request.js";

const ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H11v16H6.5A2.5 2.5 0 0 0 4 21.5z"></path><path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H13v16h4.5a2.5 2.5 0 0 1 2.5 2.5z"></path></svg>`;

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const LINES = {
  start: [
    "Ready when you are. Let's take it one sentence at a time.",
    "I'm here. We'll read it together.",
    "Let's begin. You can pause me whenever you need a moment.",
  ],
  done: [
    "That was a good run. I'm proud of you!",
    "Nice work. Want to hear it once more, or take a break?",
    "You made it through. Let's keep that momentum.",
  ],
  cheer: [
    "You can do this. One small step at a time.",
    "Ganbatte! I'm right here with you.",
    "Focus on the next step. You've got this.",
    "Don't rush. Understanding beats speed.",
  ],
  error: [
    "The voice engine hiccuped. Let's try that again.",
    "I lost my voice for a second. One more time?",
  ],
};

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function base64ToBlob(base64, mime) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime || "audio/mpeg" });
}

class App {
  constructor(ctx) {
    this.ctx = ctx;
    this.activationSignal = ctx.signal;
    this.settings = { ...DEFAULT_SETTINGS };
    this.catalog = [];
    this.character = findCharacter([], DEFAULT_SETTINGS.characterId);
    this.pack = { records: [] };
    this.voiceState = { hasRef: false };
    this.narrator = null;
    this.audio = null;
    this.mode = "latest";
    this.lastView = null;
    this.surfaceHandle = null;
    this.readerRefresh = null;
    this.narratorListeners = new Set();
    this.inlineListener = null;
    this.inlineReader = new InlineReader(this);
    this.floatingHead = null;
    this.headPromise = null;
    this.progress = null;
    this.lastContext = null;
    this.lastPassages = null;
    this.lastSignature = "";
    this.runComplete = false;
    this.lessonClick = null;
    this.unlockAudio = null;
    this.autoReadTimer = null;
    this.autoReadSignature = "";
    this.pendingAutoRead = "";
    this.questionObserver = null;
    this.questionTimer = null;
    this.unsubscribeEvents = null;
  }

  pluginAssetUrl(path) {
    return pluginAssetUrl(this.ctx, path);
  }

  start() {
    this.audio = new AudioEngine();
    this.audio.onStateChange = (state) => {
      if (state !== "running") this.floatingHead?.setBubble("Sound is paused — click Teto to re-enable audio.", 6000);
    };
    // Create/resume the context inside the first real pointer gesture so a
    // later, delayed TTS response is still allowed to play.
    this.unlockAudio = () => {
      void this.audio.unlock().then((ok) => {
        if (!ok) return;
        document.removeEventListener("pointerdown", this.unlockAudio, true);
        this.unlockAudio = null;
        if (this.pendingAutoRead) {
          const chatId = this.pendingAutoRead;
          this.pendingAutoRead = "";
          void this.autoReadLatest(chatId);
        } else if (this.settings.autoRead !== false && this.currentQuestionPrompt()) {
          const chatId = this.currentChatId();
          if (chatId) void this.autoReadLatest(chatId);
        }
      }).catch(() => {});
    };
    document.addEventListener("pointerdown", this.unlockAudio, true);
    this.narrator = new Narrator({
      ctx: this.ctx,
      engine: this.audio,
      getSettings: () => this.settings,
      getVoiceState: () => this.voiceState,
      onEvent: (event) => {
        for (const listener of [...this.narratorListeners]) {
          try { listener(event); } catch (error) { console.warn("Teto: narrator listener failed.", error); }
        }
        if (event.type === "state") {
          this.ctx.refreshActions();
          this.floatingHead?.setSpeaking(event.state === "playing" || event.state === "clip");
        }
        if (event.type === "level") this.floatingHead?.setLevel(event.value);
        if (event.type === "sentence-done") void this.awardSentence(event);
        if (event.type === "done") void this.finishRun();
        if (event.type === "notice") this.floatingHead?.setBubble(event.message, 6500);
      },
    });
    this.unsubscribeEvents = this.ctx.onAppEvent((event) => this.onAppEvent(event));
    this.questionObserver = new MutationObserver(() => this.onQuestionMutation());
    this.questionObserver.observe(document.body, { childList: true, subtree: true });

    // Registrations must be synchronous during activation. Data and assets are
    // hydrated afterwards; views/actions await `ready` when they actually need it.
    this.registerView();
    this.registerActions();
    this.registerSettings();
    this.ready = this.hydrate();

    this.ctx.cleanup(async () => {
      if (this.disposed) return;
      this.disposed = true;
      this.surfaceHandle?.dispose?.();
      this.floatingHead?.dispose();
      this.floatingHead = null;
      if (this.lessonClick) document.removeEventListener("pointerup", this.lessonClick, true);
      this.lessonClick = null;
      if (this.unlockAudio) document.removeEventListener("pointerdown", this.unlockAudio, true);
      this.unlockAudio = null;
      if (this.autoReadTimer) window.clearTimeout(this.autoReadTimer);
      this.autoReadTimer = null;
      if (this.questionTimer) window.clearTimeout(this.questionTimer);
      this.questionTimer = null;
      this.questionObserver?.disconnect();
      this.questionObserver = null;
      this.unsubscribeEvents?.();
      this.unsubscribeEvents = null;
      this.narrator?.dispose();
      await this.audio?.dispose();
    });
  }

  async hydrate() {
    try {
      this.catalog = await loadCatalog(this.ctx);
      this.settings = await loadSettings(this.ctx);
      this.character = findCharacter(this.catalog, this.settings.characterId);
      if (this.settings.characterId !== this.character.id) {
        this.settings.characterId = this.character.id;
        void this.saveSettings();
      }
      this.pack = await this.loadPack(this.character.id);
      this.progress = await Progress.load(this.ctx);
      try { await this.refreshVoiceState(); } catch (error) { console.warn("Teto Study Buddy: voice config unavailable.", error); }
      this.bindLessonClick();
      void this.mountFloatingHead();
      this.readerRefresh?.();
    } catch (error) {
      console.error("Teto Study Buddy: could not load local data.", error);
    }
  }

  /* ---------------------------------------------------------------- chibi */

  async mountFloatingHead() {
    if (this.floatingHead) return this.floatingHead;
    if (this.headPromise) return this.headPromise;
    this.headPromise = (async () => {
      const head = new FloatingHead(this);
      this.floatingHead = head;
      try { await head.mount(); } catch (error) { console.warn("Teto chibi failed to mount.", error); }
      return head;
    })();
    return this.headPromise;
  }

  async toggleNarration() {
    const narrator = this.narrator;
    if (!narrator) return;
    const wasRunning = this.audio?.running;
    if (!wasRunning) {
      const ok = await this.audio?.unlock().catch(() => false);
      if (!ok) {
        this.floatingHead?.setBubble("Still no audio output. Check the system volume and output device, then click me again.", 6500);
        return;
      }
      // The first click wakes a suspended context; do not also pause the
      // sentence the learner is trying to hear.
      if (narrator.state === "playing" || narrator.state === "clip") return;
    }
    if (narrator.state === "playing") { narrator.pause(); return; }
    if (narrator.state === "paused") { void narrator.resume(); return; }
    this.runComplete = false;
    if (this.lastPassages?.sentences?.length) {
      const index = narrator.state === "done" ? 0 : Math.max(0, narrator.index || 0);
      void narrator.start(index);
      return;
    }
    if (this.lastContext) { void this.startInline(this.lastContext); return; }
    void this.autoReadLatest(this.currentChatId());
  }

  currentChatId() {
    const path = this.ctx.app.pathname();
    const match = /\/chat\/([^/?#]+)/u.exec(path);
    return match ? decodeURIComponent(match[1]) : "";
  }

  onAppEvent(event) {
    if (!event || (event.type !== "turn-settled" && event.type !== "record-changed")) return;
    if (this.settings.autoRead === false) return;
    const chatId = event.chatId || this.currentChatId();
    if (!chatId) return;
    const current = this.currentChatId();
    if (current && current !== chatId) return;
    this.scheduleAutoRead(chatId);
  }

  scheduleAutoRead(chatId, delay = 1400) {
    if (this.settings.autoRead === false) return;
    if (this.autoReadTimer) window.clearTimeout(this.autoReadTimer);
    this.autoReadTimer = window.setTimeout(() => {
      this.autoReadTimer = null;
      void this.autoReadLatest(chatId);
    }, delay);
  }

  questionPromptNodes() {
    const shown = (element) => Boolean(element?.isConnected && element.getClientRects().length && element.innerText.trim().length >= 8);
    return [...document.querySelectorAll(".mb-3.font-medium")].filter(shown);
  }

  currentQuestionPrompt() {
    const onScreen = this.questionPromptNodes().filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
    });
    return onScreen[onScreen.length - 1]?.innerText.trim() ?? "";
  }

  onQuestionMutation() {
    if (this.settings.autoRead === false || !this.audio?.running) return;
    if (this.questionTimer) window.clearTimeout(this.questionTimer);
    this.questionTimer = window.setTimeout(() => {
      this.questionTimer = null;
      const prompt = this.currentQuestionPrompt();
      if (!prompt) return;
      const chatId = this.currentChatId();
      if (!chatId) return;
      const signature = `${chatId}|q|${prompt.length}|${prompt.slice(0, 140)}|${prompt.slice(-140)}`;
      if (signature === this.autoReadSignature) return;
      this.scheduleAutoRead(chatId, 0);
    }, 600);
  }

  latestPromptText() {
    const shown = (element) => Boolean(element?.isConnected && element.getClientRects().length);
    const assistants = [...document.querySelectorAll('.lh-transcript-column [class*="is-assistant"]')]
      .filter((element) => shown(element) && element.innerText.trim());
    const wrapper = assistants[assistants.length - 1] ?? null;

    // Prose answer/explanation from the latest assistant turn.
    const passages = [...(wrapper ?? document).querySelectorAll(".lh-source-passage")]
      .filter((element) => shown(element) && element.innerText.trim());
    const passage = passages[passages.length - 1]?.innerText.trim() ?? "";

    // Actual question prompts live in question/recall cards (including a card
    // opened in the dock/modal), not in the prose passage. The prompt body is
    // the `.mb-3.font-medium` block; learner answer/verdict stay outside it.
    const allPrompts = this.questionPromptNodes();
    const onScreen = allPrompts.filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
    });
    const inWrapper = wrapper ? allPrompts.filter((element) => wrapper.contains(element)) : [];
    const chosen = onScreen.length ? onScreen.slice(-3) : inWrapper.slice(-3);
    const prompts = chosen.map((element) => element.innerText.trim());
    const modal = chosen.some((element) => element.closest('[role="dialog"], [aria-modal="true"]'));
    if (prompts.length) {
      return modal ? prompts.join("\n\n") : [passage, ...prompts].filter(Boolean).join("\n\n");
    }
    if (passage) return passage;

    if (!wrapper) return "";
    const lines = wrapper.innerText.split(/\n+/u).map((line) => line.trim()).filter(Boolean)
      .filter((line) => !/^(agent.?s thinking|your thinking|preparing question|open|submit answer|check your understanding|plan|teaching|practice|flashcards|[a-d])$/iu.test(line));
    return lines.join("\n").trim();
  }

  async autoReadLatest(chatId = "") {
    if (this.settings.autoRead === false) return;
    if (this.surfaceHandle) return;
    if (!this.audio?.running) {
      this.pendingAutoRead = chatId || this.currentChatId();
      return;
    }
    const current = this.currentChatId();
    if (current && chatId && current !== chatId) return;
    const text = this.latestPromptText();
    if (!text || text.length < 20) return;
    const sessionId = chatId || current || "session";
    const signature = `${sessionId}|${text.length}|${text.slice(0, 140)}|${text.slice(-140)}`;
    if (signature === this.autoReadSignature) return;
    this.autoReadSignature = signature;
    const view = { transcript: [{ id: `auto-${Date.now()}`, role: "assistant", parts: [{ type: "text", text }] }] };
    const context = { surface: "session", sessionId, kind: "teaching", surfaceTarget: null, view };
    this.mode = "latest";
    try { await this.startInline(context, 0); }
    catch (error) { console.warn("Teto auto-read failed.", error); }
  }

  bindLessonClick() {
    if (this.lessonClick) return;
    this.lessonClick = (event) => {
      if (this.settings.inlineReader === false) return;
      if (event.button !== undefined && event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest("button, a, input, select, textarea, [contenteditable='true'], .teto-chibi, .teto-reader, .teto-dialog")) return;
      const passage = target.closest(".lh-source-passage");
      if (!passage) return;
      if ((window.getSelection()?.toString() ?? "").trim()) return;
      const block = target.closest("p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, figcaption") ?? passage;
      if (!this.lastPassages?.sentences?.length) {
        void this.autoReadLatest(this.currentChatId());
        return;
      }
      const index = sentenceIndexForBlock(this.lastPassages.sentences, block);
      if (index < 0) return;
      this.runComplete = false;
      if (this.narrator.sentences.length) this.narrator.jump(index);
      else if (this.lastContext) void this.startInline(this.lastContext, index);
    };
    document.addEventListener("pointerup", this.lessonClick, true);
  }

  preferredStartIndex(sentences) {
    for (const block of visibleLessonBlocks().slice(0, 10)) {
      const index = sentenceIndexForBlock(sentences, block);
      if (index >= 0) return index;
    }
    return 0;
  }

  async awardSentence(event) {
    if (!this.progress) return;
    const dayBonus = this.progress.touchDay();
    const result = this.progress.awardSentence(event.text);
    if (dayBonus) {
      const extra = this.progress.add(dayBonus);
      result.leveled = result.leveled || extra.leveled;
      result.level = this.progress.level;
    }
    try { await this.progress.save(this.ctx); } catch { /* memory-only progress is still usable */ }
    this.floatingHead?.setProgress(this.progress, result);
  }

  async finishRun() {
    this.floatingHead?.setSpeaking(false);
    this.inlineReader.stopWords();
    if (this.runComplete || !this.progress) return;
    this.runComplete = true;
    const result = this.progress.add(15);
    try { await this.progress.save(this.ctx); } catch { /* ignore */ }
    this.floatingHead?.setProgress(this.progress, result);
  }

  /* ---------------------------------------------------------------- actions */

  registerActions() {
    this.ctx.registerAction({
      id: "read-with-teto",
      name: "Read with Teto",
      icon: ICON,
      shortcut: {
        scope: { sessions: ["teaching", "practice"] },
        defaultBinding: "mod+shift+u",
      },
      run: (context) => this.runReader(context),
    });
    this.ctx.placeAction({
      id: "read-with-teto-top",
      actionId: "read-with-teto",
      location: "top-bar",
      sessions: ["teaching", "practice"],
    });
  }

  async startInline(context, startIndex = null) {
    await this.ready;
    this.lastContext = context;
    let passages = selectPassages(context.view, this.mode);
    if (this.mode === "latest") {
      // The host view contains prose parts only. Question prompts live in
      // rendered question/recall cards, so use the visible prompt text when it
      // is available for both manual and automatic reading.
      const visible = this.latestPromptText();
      if (visible && visible.length >= 40) {
        const sentences = splitSentences(markdownToSpeech(visible));
        if (sentences.length) passages = { ...passages, title: "Latest prompt", sentences };
      }
    }
    this.lastPassages = passages;
    const start = Number.isInteger(startIndex) && startIndex >= 0
      ? Math.min(startIndex, Math.max(0, passages.sentences.length - 1))
      : this.preferredStartIndex(passages.sentences);
    this.runComplete = false;
    this.inlineReader.clear();
    void this.audio.ensure().catch(() => {});
    this.narrator.setSentences(passages.sentences, { title: passages.title });
    const ok = this.inlineReader.attach();
    if (this.inlineListener) this.clearNarratorListener(this.inlineListener);
    const listener = (event) => {
      if (event.type === "sentence") {
        const found = this.inlineReader.highlight(event.text, { scroll: this.settings.autoScroll !== false });
        if (!found) console.warn("Teto: could not anchor the sentence in the visible lesson text.");
      }
      if (event.type === "state") {
        if (event.state !== "playing") this.inlineReader.stopWords();
        else this.inlineReader.startWords();
        this.ctx.refreshActions();
      }
      if (event.type === "done" || event.type === "error") this.inlineReader.stopWords();
    };
    this.inlineListener = listener;
    this.setNarratorListener(listener);
    if (!ok) console.warn("Teto: CSS Custom Highlight API is unavailable in this window.");
    await this.narrator.start(start);
  }

  async openFullReader() {
    await this.ready;
    if (!this.lastContext || !this.lastPassages) return;
    if (this.inlineListener) this.clearNarratorListener(this.inlineListener);
    this.floatingHead?.setSuppressed(true);
    this.openReaderSurface(this.lastContext, this.lastPassages, { autoStart: false });
  }

  async runReader(context) {
    if (!context || context.surface !== "session") return;
    void this.audio?.unlock().catch(() => {});
    await this.ready;
    // Create/resume the AudioContext inside the click's user activation.
    void this.audio.ensure().catch(() => {});
    if (this.settings.inlineReader !== false) {
      await this.startInline(context);
      return;
    }
    this.lastView = context.view;
    const passages = selectPassages(context.view, this.mode);
    const signature = `${context.sessionId}|${this.mode}|${passages.sentences.join("\u0000")}`;
    const changed = signature !== this.lastSignature;
    const wasPlaying = this.narrator.state === "playing" || this.narrator.state === "paused";
    this.lastSignature = signature;

    if (changed || !wasPlaying) {
      this.narrator.setSentences(passages.sentences, { title: passages.title });
    }

    this.floatingHead?.setSuppressed(true);
    this.openReaderSurface(context, passages, { autoStart: changed || !wasPlaying });
  }

  openReaderSurface(context, passages, { autoStart }) {
    if (this.activationSignal.aborted) return;
    this.surfaceHandle?.dispose?.();
    this.surfaceHandle = null;
    const props = {
      title: "Teto Study Buddy — read aloud",
      background: "opaque",
      content: (container, signal) => mountReader(this, container, signal, {
        view: context.view,
        passages,
        autoStart,
      }),
      onClose: () => {
        this.surfaceHandle = null;
        this.floatingHead?.setSuppressed(false);
        if (this.inlineListener) this.setNarratorListener(this.inlineListener);
      },
    };
    try {
      this.surfaceHandle = this.ctx.ui.openSurface(context.surfaceTarget, props, { signal: this.activationSignal });
    } catch (error) {
      console.warn("Teto Study Buddy: explicit surface target failed, opening targetless.", error);
      this.surfaceHandle = this.ctx.ui.openSurface(props, { signal: this.activationSignal });
    }
  }

  /* ---------------------------------------------------------------- state */

  async refreshVoiceState() {
    const all = await this.ctx.call("voiceConfig.list");
    this.voiceStates = all && typeof all === "object" ? all : {};
    this.voiceState = this.voiceStates[this.character.id] ?? { hasRef: false, promptText: "", promptLang: "ja" };
    return this.voiceState;
  }

  async loadPack(characterId) {
    const character = findCharacter(this.catalog, characterId);
    const pack = { records: [], clips: {}, builtin: [] };

    // Shipped Teto assets. They are fetched as blobs
    // so the stage treats them exactly like imported ones.
    for (const [kind, path] of Object.entries(character.assets || {})) {
      try {
        const response = await fetch(this.pluginAssetUrl(path), { cache: "force-cache" });
        if (!response.ok) throw new Error(`asset ${path}: ${response.status}`);
        const blob = await response.blob();
        const mime = blob.type || (path.endsWith(".png") ? "image/png" : path.endsWith(".webm") ? "video/webm" : "application/octet-stream");
        const record = {
          key: `builtin:${characterId}:${kind}`,
          builtin: true,
          characterId,
          kind,
          name: path.split("/").pop() || path,
          blob,
          mime,
          size: blob.size,
        };
        pack.builtin.push(record);
        pack[kind] = record;
      } catch (error) {
        console.warn("Teto Study Buddy: built-in asset unavailable.", path, error);
      }
    }

    const records = await listAssets(characterId);
    pack.records = records;
    for (const record of records) {
      if (record.kind.startsWith("clip:")) {
        const kind = record.kind.slice(5);
        (pack.clips[kind] ||= []).push(record);
      } else if (record.kind === "model") {
        pack.model = record;
      } else {
        pack[record.kind] = record;
      }
    }
    return pack;
  }

  async setCharacter(id) {
    this.settings.characterId = id;
    await this.saveSettings();
    this.character = findCharacter(this.catalog, id);
    this.pack = await this.loadPack(this.character.id);
    try { await this.refreshVoiceState(); } catch { this.voiceState = { hasRef: false }; }
    this.narrator.stop();
    this.narrator.clearCache();
    this.floatingHead?.dispose();
    this.floatingHead = null;
    this.headPromise = null;
    void this.mountFloatingHead();
    this.readerRefresh?.();
    return this.character;
  }

  async reloadPack() {
    this.pack = await this.loadPack(this.character.id);
    this.floatingHead?.dispose();
    this.floatingHead = null;
    this.headPromise = null;
    void this.mountFloatingHead();
    this.readerRefresh?.();
    return this.pack;
  }

  async saveSettings() {
    this.settings = await saveSettings(this.settings, this.ctx);
    return this.settings;
  }

  setMode(mode, view) {
    this.mode = mode === "all" ? "all" : "latest";
    this.lastView = view || this.lastView;
    return selectPassages(this.lastView, this.mode);
  }

  createStage(container) {
    const onNotice = (message) => this.narrator?.emit?.({ type: "notice", message });
    const has3d = Boolean(this.pack?.vrm) || (this.settings.use3d && Boolean(this.pack?.model));
    if (has3d) {
      const stage = new Stage3DAdapter(container, { app: this, onNotice });
      void stage.setCharacter(this.character, this.pack);
      return stage;
    }
    const stage = new Stage2D(container, { onNotice });
    stage.setCharacter(this.character, this.pack);
    return stage;
  }

  setReaderRefresh(fn) { this.readerRefresh = fn; }
  refreshReader() { this.readerRefresh?.(); }
  setNarratorListener(fn) {
    if (typeof fn === "function") this.narratorListeners.add(fn);
    return () => this.clearNarratorListener(fn);
  }
  clearNarratorListener(fn) { this.narratorListeners.delete(fn); }

  randomLine(kind = "cheer") {
    return pick(LINES[kind] ?? LINES.cheer);
  }

  getClip(kind) {
    const list = this.pack?.clips?.[kind] ?? [];
    return list.length ? pick(list) : null;
  }

  async playReaction(kind) {
    const clip = this.getClip(kind);
    if (!clip?.blob) return false;
    await this.narrator.playClip(clip.blob);
    return true;
  }

  async speakLine(text) {
    const result = await this.ctx.call("tts", ttsRequest(this.settings, this.voiceState, text));
    await this.narrator.playClip(base64ToBlob(result.audioBase64, result.mime));
    return result;
  }

  async playCheer() {
    this.narrator.stop();
    const line = this.randomLine("cheer");
    const played = await this.playReaction("praise");
    if (!played) {
      try { await this.speakLine(line); } catch (error) { console.warn(error); }
    }
  }

  async openVoiceDialog(options) { await this.ready; return openVoiceDialog(this, options); }
  async openAssetsDialog() { await this.ready; return openAssetsDialog(this); }
  async open3DDialog() { await this.ready; return open3DDialog(this); }

  /* ---------------------------------------------------------------- views */

  registerView() {
    this.ctx.registerView({
      id: "home",
      name: "Teto Study Buddy",
      mount: (container, signal) => this.mountHome(container, signal),
    });
  }

  async mountHome(container, signal) {
    await this.ready;
    if (signal.aborted) return () => {};
    const root = el("div", "teto-home");
    root.innerHTML = `
      <div class="teto-home__hero">
        <div class="teto-home__hero-copy">
          <div class="teto-home__eyebrow">LearnHarness companion</div>
          <h1>Study with your Teto.</h1>
        </div>
        <div class="teto-home__hero-stage" data-role="stage"></div>
      </div>
      <p class="teto-home__legal">Personal use only. Teto’s character rights belong to their respective holders. The built-in VRM is CC-BY-SA 4.0 by Fahmi4869; see THIRD-PARTY.md. Do not redistribute the RVC model or voicebank.</p>`;

    const stageHost = root.querySelector('[data-role="stage"]');
    const stage = this.createStage(stageHost);
    stage.setSpeaking(false);
    void stage.setCharacter(this.character, this.pack);

    container.append(root);
    const abort = () => { stage.dispose(); root.remove(); };
    signal.addEventListener("abort", abort, { once: true });
    return abort;
  }

  /* ---------------------------------------------------------------- settings */

  registerSettings() {
    this.ctx.registerSettings(async (container, signal) => {
      await this.ready;
      if (signal.aborted) return () => {};
      const root = el("div", "teto-settings");
      root.innerHTML = `
        <h2>Teto Study Buddy</h2>
        <p class="teto-settings__lead">How Teto reads your lessons.</p>

        <section class="teto-settings__section">
          <div class="teto-settings__grid">
            <label class="teto-field"><span class="teto-field__label">Character</span><select class="teto-input" data-role="character"></select></label>
            <label class="teto-field"><span class="teto-field__label">Reading speed</span><select class="teto-input" data-role="speed">
              <option value="0.75">0.75×</option><option value="0.9">0.9×</option><option value="1">1×</option>
              <option value="1.1">1.1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option>
            </select></label>
          </div>
        </section>

        <section class="teto-settings__section">
          <h3 class="teto-settings__heading">Voice</h3>
          <div class="teto-source" role="radiogroup" aria-label="Where the voice runs">
            <button type="button" class="teto-source__option" role="radio" data-source="cloud">
              <strong>Cloud</strong><span>Fish Audio or Microsoft Edge. Needs internet, nothing to install.</span>
            </button>
            <button type="button" class="teto-source__option" role="radio" data-source="local">
              <strong>Local</strong><span>RVC or GPT-SoVITS running on this computer.</span>
            </button>
          </div>
          <div class="teto-settings__grid">
            <label class="teto-field teto-field--wide"><span class="teto-field__label">Engine</span><select class="teto-input" data-role="engine"></select></label>
            <label class="teto-field teto-panel" data-for="fish"><span class="teto-field__label">Model</span><select class="teto-input" data-role="fish-model"></select></label>
            <label class="teto-field teto-panel" data-for="fish"><span class="teto-field__label">Voice ID</span><input class="teto-input" data-role="fish-voice" spellcheck="false" maxlength="32"></label>
            <div class="teto-field teto-field--wide teto-panel" data-for="fish"><span class="teto-field__hint" data-role="fish-key"></span></div>
            <label class="teto-field teto-field--wide teto-panel" data-for="edge rvc"><span class="teto-field__label" data-role="edge-label">English voice</span><select class="teto-input" data-role="edge"></select></label>
            <label class="teto-field teto-field--wide teto-panel" data-for="rvc"><span class="teto-field__label">RVC server</span><input class="teto-input" data-role="rvc-url" type="url"><span class="teto-field__hint">Start it with scripts/start-teto.sh or the teto-rvc service.</span></label>
            <label class="teto-field teto-field--wide teto-panel" data-for="clone"><span class="teto-field__label">GPT-SoVITS server</span><input class="teto-input" data-role="clone-url" type="url"><span class="teto-field__hint">Add the reference clip in Voice setup.</span></label>
          </div>
          <div class="teto-settings__actions">
            <button type="button" class="teto-btn" data-act="voice"></button>
            <button type="button" class="teto-btn teto-btn--ghost" data-act="preview">Preview voice</button>
            <span class="teto-status" data-role="status"></span>
          </div>
        </section>

        <section class="teto-settings__section">
          <h3 class="teto-settings__heading">Reading</h3>
          <div class="teto-settings__checks">
            <label><input type="checkbox" data-role="auto"> Read each new prompt automatically (including probes)</label>
            <label><input type="checkbox" data-role="inline"> Read inline in the lesson and highlight the text</label>
            <label><input type="checkbox" data-role="scroll"> Auto-scroll the highlighted sentence</label>
            <label><input type="checkbox" data-role="text"> Show the lesson text panel in the full reader</label>
          </div>
        </section>

        <section class="teto-settings__section">
          <h3 class="teto-settings__heading">Character</h3>
          <div class="teto-settings__checks">
            <label><input type="checkbox" data-role="3d"> Use the 3D model in the reader when one is installed</label>
            <label><input type="checkbox" data-role="clips"> Play Japanese reaction clips</label>
          </div>
          <div class="teto-settings__actions">
            <button type="button" class="teto-btn teto-btn--ghost" data-act="assets">Character assets</button>
          </div>
        </section>`;

      const $ = (selector) => root.querySelector(selector);
      const fill = (selectEl, options) => {
        selectEl.replaceChildren();
        for (const [value, label] of options) {
          const option = el("option", "", label);
          option.value = value;
          selectEl.append(option);
        }
      };

      const charSelect = $('[data-role="character"]');
      fill(charSelect, this.catalog.map((character) => [character.id, character.name]));
      charSelect.value = this.character.id;
      const speed = $('[data-role="speed"]');
      speed.value = String(this.settings.speed || 1);
      const engine = $('[data-role="engine"]');
      const sourceButtons = [...root.querySelectorAll("[data-source]")];
      const panels = [...root.querySelectorAll(".teto-panel")];
      const fishModel = $('[data-role="fish-model"]');
      fill(fishModel, FISH_MODELS);
      fishModel.value = this.settings.fishModel;
      const fishVoice = $('[data-role="fish-voice"]');
      fishVoice.value = this.settings.fishVoiceId;
      fishVoice.placeholder = FISH_DEFAULT_VOICE;
      const fishKey = $('[data-role="fish-key"]');
      const edge = $('[data-role="edge"]');
      fill(edge, EDGE_VOICES);
      edge.value = this.settings.edgeVoice;
      const edgeLabel = $('[data-role="edge-label"]');
      const rvcUrl = $('[data-role="rvc-url"]');
      rvcUrl.value = this.settings.rvcUrl;
      const cloneUrl = $('[data-role="clone-url"]');
      cloneUrl.value = this.settings.cloneUrl;
      const voiceButton = $('[data-act="voice"]');
      const checks = {
        autoRead: $('[data-role="auto"]'),
        inlineReader: $('[data-role="inline"]'),
        autoScroll: $('[data-role="scroll"]'),
        showText: $('[data-role="text"]'),
        use3d: $('[data-role="3d"]'),
        useClips: $('[data-role="clips"]'),
      };
      for (const [key, box] of Object.entries(checks)) {
        box.checked = key === "inlineReader" || key === "autoRead" ? this.settings[key] !== false : Boolean(this.settings[key]);
      }
      const status = $('[data-role="status"]');
      let statusTimer = 0;
      const say = (text, clearAfter = 0) => {
        window.clearTimeout(statusTimer);
        status.textContent = text;
        if (clearAfter) statusTimer = window.setTimeout(() => { status.textContent = ""; }, clearAfter);
      };

      const showVoice = () => {
        const current = this.settings.engine;
        const source = voiceSource(current);
        for (const option of sourceButtons) {
          const on = option.dataset.source === source;
          option.classList.toggle("is-active", on);
          option.setAttribute("aria-checked", String(on));
        }
        fill(engine, ENGINES[source]);
        engine.value = current;
        for (const panel of panels) panel.hidden = !panel.dataset.for.split(" ").includes(current);
        edgeLabel.textContent = current === "rvc" ? "Base voice (RVC turns it into Teto)" : "English voice";
        voiceButton.textContent = current === "fish" ? "Fish Audio setup" : current === "clone" ? "Reference clip setup" : "Voice setup";
        if (current === "fish") {
          void this.ctx.call("fish.status").then((state) => {
            fishKey.textContent = state?.hasKey
              ? `API key saved (${state.hint}).`
              : "No API key yet: open Fish Audio setup to add one. Until then Teto uses the Edge voice.";
          }).catch(() => { fishKey.textContent = ""; });
        }
      };

      const persist = async () => {
        const voiceId = fishVoice.value.trim().toLowerCase();
        if (voiceId && !/^[a-f0-9]{32}$/.test(voiceId)) {
          say("Fish Audio voice IDs are 32 hex characters (the end of the voice's page URL).");
          return;
        }
        this.settings.characterId = charSelect.value;
        this.settings.speed = Number(speed.value) || 1;
        this.settings.fishModel = fishModel.value;
        this.settings.fishVoiceId = voiceId || FISH_DEFAULT_VOICE;
        this.settings.edgeVoice = edge.value;
        this.settings.rvcUrl = rvcUrl.value.trim();
        this.settings.cloneUrl = cloneUrl.value.trim();
        for (const [key, box] of Object.entries(checks)) this.settings[key] = box.checked;
        await this.saveSettings();
        this.refreshReader();
        say("Saved.", 1800);
      };

      for (const option of sourceButtons) {
        option.addEventListener("click", () => {
          setEngine(this.settings, engineForSource(this.settings, option.dataset.source));
          showVoice();
          void persist();
        });
      }
      engine.addEventListener("change", () => {
        setEngine(this.settings, engine.value);
        showVoice();
        void persist();
      });
      charSelect.addEventListener("change", async () => {
        await this.setCharacter(charSelect.value);
        await persist();
      });
      for (const control of [speed, fishModel, fishVoice, edge, rvcUrl, cloneUrl, ...Object.values(checks)]) {
        control.addEventListener("change", () => { void persist(); });
      }
      voiceButton.addEventListener("click", () => {
        // The dialog can change the engine, voice or key; reflect it here.
        const onClosed = () => {
          fishModel.value = this.settings.fishModel;
          fishVoice.value = this.settings.fishVoiceId;
          edge.value = this.settings.edgeVoice;
          rvcUrl.value = this.settings.rvcUrl;
          cloneUrl.value = this.settings.cloneUrl;
          showVoice();
        };
        void this.openVoiceDialog({ onClosed });
      });
      $('[data-act="assets"]').addEventListener("click", () => { void this.openAssetsDialog(); });
      $('[data-act="preview"]').addEventListener("click", async () => {
        say("Synthesizing…");
        try {
          const result = await this.speakLine(`Hello! I'm ${this.character.name}. Let's study together.`);
          say(result?.fallbackReason ? `Used the Edge voice: ${result.fallbackReason}` : "Playing preview.", 6000);
        } catch (error) {
          say(error instanceof Error ? error.message : "Preview failed.");
        }
      });
      showVoice();

      container.append(root);
      const abort = () => root.remove();
      signal.addEventListener("abort", abort, { once: true });
      return abort;
    });
  }
}

export function activate(ctx) {
  const app = new App(ctx);
  try { app.start(); }
  catch (error) { console.error("Teto Study Buddy failed to activate.", error); }
  return () => {
    if (app.disposed) return;
    app.disposed = true;
    app.surfaceHandle?.dispose?.();
    app.floatingHead?.dispose();
    app.floatingHead = null;
    if (app.lessonClick) document.removeEventListener("pointerup", app.lessonClick, true);
    app.lessonClick = null;
    if (app.unlockAudio) document.removeEventListener("pointerdown", app.unlockAudio, true);
    app.unlockAudio = null;
    app.narrator?.dispose();
    void app.audio?.dispose();
  };
}
