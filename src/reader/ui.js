/** The reader surface: character stage, lesson text, transport and reactions. */

import { findCharacter } from "./catalog.js";

const SPEEDS = [0.75, 0.9, 1, 1.1, 1.25, 1.5];

function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function labelForCharacter(character) {
  return character.jp ? `${character.name} · ${character.jp}` : character.name;
}

export function mountReader(app, container, signal, { view, passages, autoStart }) {
  const { narrator, settings } = app;
  const root = element("div", "teto-reader");
  root.style.setProperty("--teto-accent", app.character.color || "#f4a6b8");
  root.innerHTML = `
    <div class="teto-reader__top">
      <div class="teto-reader__identity">
        <span class="teto-reader__mark">TETO</span>
        <div>
          <div class="teto-reader__brand">Study Buddy</div>
          <div class="teto-reader__sub">Read aloud with Teto</div>
        </div>
      </div>
      <div class="teto-reader__char-picker">
        <label class="teto-reader__sr" for="teto-character">Character</label>
        <select id="teto-character" class="teto-reader__select"></select>
      </div>
      <div class="teto-reader__tools">
        <button type="button" class="teto-btn teto-btn--ghost" data-open="voice">Voice</button>
        <button type="button" class="teto-btn teto-btn--ghost" data-open="assets">Character</button>
        <button type="button" class="teto-btn teto-btn--ghost" data-open="mode" title="Switch between the latest explanation and the whole lesson">Latest</button>
      </div>
    </div>
    <div class="teto-reader__body">
      <section class="teto-reader__text-panel">
        <div class="teto-reader__text-head">
          <div>
            <div class="teto-reader__eyebrow" data-role="source">Latest explanation</div>
            <h2 class="teto-reader__title" data-role="title">Lesson material</h2>
          </div>
          <div class="teto-reader__count" data-role="count"></div>
        </div>
        <div class="teto-reader__sentences" data-role="sentences" tabindex="0"></div>
        <div class="teto-reader__empty" data-role="empty" hidden>
          <strong>No lesson prose yet.</strong>
          <p>Ask the teacher for an explanation, then click the <em>Teto</em> button in the session top bar again.</p>
        </div>
      </section>
      <aside class="teto-reader__side">
        <div class="teto-reader__stage-host" data-role="stage"></div>
        <div class="teto-reader__meta">
          <span class="teto-reader__badge" data-role="voice"></span>
          <span class="teto-reader__badge teto-reader__badge--muted" data-role="pack"></span>
        </div>
        <div class="teto-reader__side-actions">
          <button type="button" class="teto-btn" data-open="cheer">Cheer me on</button>
          <button type="button" class="teto-btn teto-btn--ghost" data-open="3d" title="Preview a glTF/GLB model">3D preview</button>
        </div>
      </aside>
    </div>
    <div class="teto-reader__transport">
      <div class="teto-reader__transport-left">
        <button type="button" class="teto-icon-btn" data-transport="prev" title="Previous sentence" aria-label="Previous sentence">⏮</button>
        <button type="button" class="teto-play-btn" data-transport="toggle" aria-label="Play">▶</button>
        <button type="button" class="teto-icon-btn" data-transport="next" title="Next sentence" aria-label="Next sentence">⏭</button>
        <button type="button" class="teto-icon-btn" data-transport="stop" title="Stop" aria-label="Stop">■</button>
      </div>
      <div class="teto-reader__transport-center">
        <span class="teto-reader__progress" data-role="progress">0 / 0</span>
        <span class="teto-reader__status" data-role="status">Ready</span>
      </div>
      <div class="teto-reader__transport-right">
        <label class="teto-reader__speed">
          <span>Speed</span>
          <select class="teto-reader__select" data-role="speed"></select>
        </label>
      </div>
    </div>
    <div class="teto-reader__toast" data-role="toast" hidden></div>`;

  container.append(root);

  const $ = (selector) => root.querySelector(selector);
  const sentencesEl = $('[data-role="sentences"]');
  const emptyEl = $('[data-role="empty"]');
  const toastEl = $('[data-role="toast"]');
  const playButton = $('[data-transport="toggle"]');
  const progressEl = $('[data-role="progress"]');
  const statusEl = $('[data-role="status"]');
  const countEl = $('[data-role="count"]');
  const sourceEl = $('[data-role="source"]');
  const charSelect = $("#teto-character");
  const speedSelect = $('[data-role="speed"]');
  const voiceBadge = $('[data-role="voice"]');
  const packBadge = $('[data-role="pack"]');
  const modeButton = $('[data-open="mode"]');
  sourceEl.textContent = passages.title;

  let sentences = passages.sentences;
  let mode = app.mode;
  root.classList.toggle("teto-reader--no-text", !settings.showText);
  let disposed = false;
  let toastTimer = 0;
  let currentIndex = -1;
  let stage = null;
  let sentenceButtons = [];

  // Character select
  const placeholder = element("option", "", "Choose…");
  placeholder.disabled = true;
  charSelect.append(placeholder);
  for (const character of app.catalog) {
    const option = element("option", "", labelForCharacter(character));
    option.value = character.id;
    charSelect.append(option);
  }
  charSelect.value = app.character.id;
  modeButton.textContent = mode === "all" ? "Whole lesson" : "Latest";

  // Speed select
  for (const speed of SPEEDS) {
    const option = element("option", "", `${speed}×`);
    option.value = String(speed);
    speedSelect.append(option);
  }
  speedSelect.value = String(settings.speed || 1);

  function showToast(message, level = "info") {
    if (!message) return;
    toastEl.hidden = false;
    toastEl.textContent = message;
    toastEl.dataset.level = level;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toastEl.hidden = true; }, 6500);
  }

  function renderSentences() {
    sentencesEl.replaceChildren();
    sentenceButtons = [];
    currentIndex = -1;
    if (!sentences.length) {
      emptyEl.hidden = false;
      sentencesEl.hidden = true;
      countEl.textContent = "";
      return;
    }
    emptyEl.hidden = true;
    sentencesEl.hidden = false;
    countEl.textContent = `${sentences.length} sentence${sentences.length === 1 ? "" : "s"}`;
    sentences.forEach((sentence, index) => {
      const button = element("button", "teto-sentence", sentence);
      button.type = "button";
      button.dataset.index = String(index);
      button.addEventListener("click", () => narrator.jump(index));
      sentencesEl.append(button);
      sentenceButtons.push(button);
    });
  }

  function highlight(index) {
    if (index === currentIndex) return;
    currentIndex = index;
    sentenceButtons.forEach((button, i) => button.classList.toggle("is-current", i === index));
    const current = sentenceButtons[index];
    if (current && settings.autoScroll) current.scrollIntoView({ block: "center", behavior: "smooth" });
    progressEl.textContent = `${index >= 0 ? index + 1 : 0} / ${sentences.length}`;
  }

  function refreshStage() {
    stage?.dispose();
    stage = app.createStage($('[data-role="stage"]'));
    stage.setBubble(sentences[currentIndex] ?? "");
    packBadge.textContent = app.pack?.vrm
      ? "3D VRM"
      : settings.use3d && app.pack?.model
        ? "3D model"
        : app.pack?.idle?.builtin ? "Built-in demo"
        : app.pack?.idle ? "MMD clip"
          : app.pack?.icon ? "Icon only" : "Placeholder";
    voiceBadge.textContent = settings.engine === "clone" && app.voiceState?.hasRef
      ? "Cloned voice"
      : settings.engine === "rvc" ? "Cloned voice · RVC" : "English TTS";
    root.style.setProperty("--teto-accent", app.character.color || "#f4a6b8");
  }

  function updateTransport(event = {}) {
    const state = event.state ?? narrator.state;
    const index = event.index ?? narrator.index;
    playButton.textContent = state === "playing" ? "❚❚" : "▶";
    playButton.setAttribute("aria-label", state === "playing" ? "Pause" : "Play");
    root.dataset.state = state;
    const labels = {
      idle: "Ready", loading: "Finding her voice…", playing: "Reading aloud", paused: "Paused",
      done: "Finished", error: "Voice error", clip: "Cheering",
    };
    statusEl.textContent = labels[state] ?? state;
    if (state === "playing" || state === "clip") stage?.setSpeaking(true);
    else stage?.setSpeaking(false);
    if (state === "done") stage?.setBubble(app.randomLine("done"));
    if (state === "error" && event.message) showToast(event.message, "error");
    if (index !== currentIndex && index >= 0) highlight(index);
    progressEl.textContent = `${index >= 0 ? Math.min(index + 1, sentences.length) : 0} / ${sentences.length}`;
  }

  function onNarratorEvent(event) {
    if (disposed) return;
    if (event.type === "level") {
      stage?.setLevel(event.value);
      return;
    }
    if (event.type === "sentence") {
      highlight(event.index);
      stage?.setBubble(event.text);
      stage?.setMood("talk");
      return;
    }
    if (event.type === "state") {
      if (event.state !== "playing") stage?.setMood("idle");
      updateTransport(event);
      return;
    }
    if (event.type === "done") {
      updateTransport(event);
      if (settings.useClips) void app.playReaction("praise");
      return;
    }
    if (event.type === "error" || event.type === "notice") {
      showToast(event.message, event.type === "error" ? "error" : "warning");
      if (event.type === "error") updateTransport({ state: "error" });
      return;
    }
    if (event.type === "sentences") {
      sentences = event.sentences;
      renderSentences();
      updateTransport({ state: narrator.state, index: narrator.index });
    }
  }

  async function changeCharacter(id) {
    if (!id || id === app.character.id) return;
    narrator.stop();
    await app.setCharacter(id);
    charSelect.value = app.character.id;
    refreshStage();
    sourceEl.textContent = app.mode === "all" ? "Whole lesson" : "Latest explanation";
    modeButton.textContent = app.mode === "all" ? "Whole lesson" : "Latest";
    showToast(`${app.character.name} is ready.`, "info");
  }

  async function changeMode() {
    const next = app.mode === "all" ? "latest" : "all";
    const nextPassages = app.setMode(next, view);
    mode = next;
    sentences = nextPassages.sentences;
    narrator.setSentences(sentences, { title: nextPassages.title });
    sourceEl.textContent = nextPassages.title;
    modeButton.textContent = next === "all" ? "Whole lesson" : "Latest";
    updateTransport({ state: "idle", index: 0 });
    if (sentences.length) await narrator.start(0);
  }

  // Wire controls
  charSelect.addEventListener("change", () => { void changeCharacter(charSelect.value); });
  speedSelect.addEventListener("change", () => {
    const speed = Number(speedSelect.value) || 1;
    settings.speed = speed;
    narrator.setSpeed(speed);
    void app.saveSettings();
  });
  for (const button of root.querySelectorAll("[data-transport]")) {
    button.addEventListener("click", () => {
      const action = button.dataset.transport;
      if (action === "toggle") narrator.toggle();
      else if (action === "prev") narrator.previous();
      else if (action === "next") narrator.next();
      else if (action === "stop") narrator.stop();
    });
  }
  for (const button of root.querySelectorAll("[data-open]")) {
    button.addEventListener("click", () => {
      const action = button.dataset.open;
      if (action === "voice") void app.openVoiceDialog();
      else if (action === "assets") void app.openAssetsDialog();
      else if (action === "mode") void changeMode();
      else if (action === "cheer") app.playCheer();
      else if (action === "3d") void app.open3DDialog();
    });
  }

  renderSentences();
  refreshStage();
  app.setReaderRefresh(refreshStage);
  app.setNarratorListener(onNarratorEvent);
  updateTransport({ state: narrator.state, index: narrator.index });

  if (autoStart && sentences.length) {
    // The action click already created/resumed the AudioContext.
    window.setTimeout(() => { if (!disposed) void narrator.start(0); }, 30);
  } else if (narrator.state === "playing") {
    // Reopening while audio continues: show the current sentence and state.
    highlight(narrator.index);
    stage?.setBubble(sentences[narrator.index] ?? "");
    stage?.setSpeaking(true);
  }

  const abort = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(toastTimer);
    app.clearNarratorListener(onNarratorEvent);
    app.setReaderRefresh(null);
    stage?.dispose();
    stage = null;
    root.remove();
  };
  signal.addEventListener("abort", abort, { once: true });

  return abort;
}
