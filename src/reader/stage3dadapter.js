/**
 * Reader stage adapter for the optional 3D model. It presents the same small
 * interface as Stage2D, so the reader does not care which stage is active.
 */

import { objectUrl, revokeObjectUrl } from "./assets.js";

export class Stage3DAdapter {
  constructor(container, { app, onNotice } = {}) {
    this.app = app;
    this.onNotice = onNotice || (() => {});
    this.root = document.createElement("div");
    this.root.className = "teto-stage teto-stage--3d";
    this.root.innerHTML = `
      <div class="teto-stage__halo"></div>
      <canvas class="teto-stage__canvas"></canvas>
      <div class="teto-stage__bubble" hidden></div>
      <div class="teto-stage__name"></div>
      <div class="teto-stage__loading">Loading 3D model…</div>`;
    container.append(this.root);
    this.canvas = this.root.querySelector(".teto-stage__canvas");
    this.bubble = this.root.querySelector(".teto-stage__bubble");
    this.nameEl = this.root.querySelector(".teto-stage__name");
    this.loading = this.root.querySelector(".teto-stage__loading");
    this.character = null;
    this.pack = null;
    this.modelRecord = null;
    this.impl = null;
    this.url = "";
    this.speaking = false;
    this.level = 0;
    this.generation = 0;
    this.disposed = false;
  }

  async setCharacter(character, pack) {
    this.character = character;
    this.pack = pack;
    this.root.style.setProperty("--teto-accent", character.color || "#f4a6b8");
    this.nameEl.textContent = character.name || "";
    const vrm = pack?.vrm ?? null;
    if (vrm?.blob) {
      if (this.modelRecord?.key === vrm.key) return;
      this.modelRecord = vrm;
      await this.loadVrm(vrm);
      return;
    }
    const model = pack?.model ?? null;
    if (!model || !model.blob) {
      this.impl?.dispose?.();
      this.impl = null;
      this.modelRecord = null;
      this.loading.textContent = "Add a .vrm or .glb in Character → 3D model, or switch to the 2D stage.";
      this.loading.hidden = false;
      return;
    }
    if (this.modelRecord && this.modelRecord.key === model.key) return;
    this.modelRecord = model;
    await this.load(model);
  }

  async loadVrm(record) {
    const generation = ++this.generation;
    this.loading.hidden = false;
    this.loading.textContent = "Loading VRM model…";
    this.impl?.dispose?.();
    this.impl = null;
    if (this.url) revokeObjectUrl(this.url);
    this.url = objectUrl(record.blob);
    try {
      const module = await import(this.app.pluginAssetUrl("stage3d.js"));
      if (this.disposed || generation !== this.generation) return;
      const impl = module.createVrmStage(this.canvas, {
        modelUrl: this.url,
        onReady: (info) => {
          if (generation !== this.generation) return;
          this.loading.hidden = true;
          this.impl = impl;
          impl.setSpeaking(this.speaking);
          impl.setMouth(this.level);
          if (!info.hasMouth) this.onNotice("The VRM has no aa mouth expression; lip-sync will be limited.");
        },
        onError: (message) => {
          if (generation !== this.generation) return;
          this.loading.hidden = false;
          this.loading.textContent = `VRM failed: ${message}`;
        },
      });
      this.impl = impl;
    } catch (error) {
      this.loading.hidden = false;
      this.loading.textContent = error instanceof Error ? error.message : "VRM stage failed to load.";
    }
  }

  async load(model) {
    const generation = ++this.generation;
    this.loading.hidden = false;
    this.loading.textContent = "Loading 3D model…";
    this.impl?.dispose?.();
    this.impl = null;
    if (this.url) revokeObjectUrl(this.url);
    this.url = objectUrl(model.blob);
    try {
      const module = await import(this.app.pluginAssetUrl("stage3d.js"));
      if (this.disposed || generation !== this.generation) return;
      const impl = module.createStage3D(this.canvas, {
        modelUrl: this.url,
        onReady: (info) => {
          if (generation !== this.generation) return;
          this.loading.hidden = true;
          this.impl = impl;
          impl.setSpeaking(this.speaking);
          impl.setMouth(this.level);
          if (!info.hasMouth && info.animations.length === 0) {
            this.onNotice("The 3D model has no animations or mouth morph; it will only bob.");
          }
        },
        onError: (message) => {
          if (generation !== this.generation) return;
          this.loading.hidden = false;
          this.loading.textContent = `3D model failed: ${message}`;
        },
      });
      this.impl = impl;
    } catch (error) {
      this.loading.hidden = false;
      this.loading.textContent = error instanceof Error ? error.message : "3D stage failed to load.";
    }
  }

  setSpeaking(speaking) {
    this.speaking = Boolean(speaking);
    this.root.classList.toggle("is-speaking", this.speaking);
    this.impl?.setSpeaking?.(this.speaking);
  }

  setLevel(level) {
    this.level = Math.max(0, Math.min(1, Number(level) || 0));
    this.root.style.setProperty("--teto-level", String(this.level));
    this.impl?.setMouth?.(this.level);
  }

  setBubble(text) {
    const value = String(text || "").trim();
    if (!value) { this.bubble.hidden = true; this.bubble.textContent = ""; return; }
    this.bubble.hidden = false;
    this.bubble.textContent = value.length > 180 ? `${value.slice(0, 177)}…` : value;
  }

  setMood(mood) {
    this.root.dataset.mood = mood || "idle";
  }

  dispose() {
    this.disposed = true;
    this.impl?.dispose?.();
    this.impl = null;
    if (this.url) revokeObjectUrl(this.url);
    this.url = "";
    this.root.remove();
  }
}
