/**
 * Small, draggable Teto chibi that lives on the host page.
 *
 * The chibi is a live VRM head rendered in its own tiny transparent canvas, so
 * it lip-syncs with the narrator instead of being a static sticker. If WebGL or
 * the model is unavailable it falls back to the shipped head crop and a light
 * CSS bounce; the level badge keeps working either way.
 */

const POSITION_KEY = "teto-study-buddy:chibi-position";
const SIZE = 164;

export class FloatingHead {
  constructor(app) {
    this.app = app;
    this.root = null;
    this.canvas = null;
    this.image = null;
    this.bubble = null;
    this.levelEl = null;
    this.barEl = null;
    this.speaking = false;
    this.suppressed = false;
    this.disposed = false;
    this.visible = true;
    this.drag = null;
    this.moved = false;
    this.bubbleTimer = 0;
    this.url = "";
    this.impl = null;
    this.level = 0;
  }

  async mount() {
    if (this.disposed || this.root) return;
    const root = document.createElement("div");
    root.className = "teto-chibi";
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "Teto");
    root.title = "Teto — click to pause or continue · double-click for the full reader";
    root.innerHTML = `
      <div class="teto-chibi__bubble" hidden></div>
      <div class="teto-chibi__stage">
        <img class="teto-chibi__image" alt="" draggable="false">
        <canvas class="teto-chibi__canvas" width="320" height="320"></canvas>
        <div class="teto-chibi__loading">VRM</div>
        <div class="teto-chibi__ring"></div>
      </div>
      <div class="teto-chibi__xp" title="Reading XP">
        <span class="teto-chibi__level">Lv 1</span>
        <span class="teto-chibi__bar"><i></i></span>
      </div>`;
    document.body.append(root);
    this.root = root;
    this.canvas = root.querySelector(".teto-chibi__canvas");
    this.image = root.querySelector(".teto-chibi__image");
    this.bubble = root.querySelector(".teto-chibi__bubble");
    this.levelEl = root.querySelector(".teto-chibi__level");
    this.barEl = root.querySelector(".teto-chibi__bar > i");
    this.image.addEventListener("load", () => root.classList.add("is-image-ready"));
    this.image.addEventListener("error", () => root.classList.add("is-image-missing"));
    this.image.src = this.app.pluginAssetUrl("teto/kasane-teto/head.png");
    this.restorePosition();
    this.bindDrag();
    this.bindActivation();
    this.setProgress(this.app.progress);
    void this.loadStage();
  }

  async loadStage() {
    const vrm = this.app.pack?.vrm;
    if (!vrm?.blob) {
      this.root?.classList.add("is-fallback");
      return;
    }
    try {
      this.url = URL.createObjectURL(vrm.blob);
      const module = await import(this.app.pluginAssetUrl("stage3d.js"));
      if (this.disposed) return;
      const impl = module.createVrmHeadStage(this.canvas, {
        modelUrl: this.url,
        onReady: () => {
          if (this.disposed) return;
          this.root?.classList.add("is-3d");
          this.root?.classList.remove("is-fallback");
          impl.setSpeaking(this.speaking);
          impl.setMouth(this.level);
        },
        onError: (message) => {
          this.root?.classList.add("is-fallback");
          console.warn("Teto chibi: 3D head unavailable.", message);
        },
      });
      this.impl = impl;
      impl.setSpeaking(this.speaking);
      impl.setMouth(this.level);
    } catch (error) {
      this.root?.classList.add("is-fallback");
      console.warn("Teto chibi: 3D head unavailable.", error);
    }
  }

  bindActivation() {
    const root = this.root;
    root.addEventListener("click", (event) => {
      if (this.moved) { this.moved = false; return; }
      if (event.detail > 1) return;
      event.stopPropagation();
      this.app.toggleNarration();
    });
    root.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      void this.app.openFullReader();
    });
  }

  bindDrag() {
    const root = this.root;
    root.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const rect = root.getBoundingClientRect();
      this.drag = {
        dx: event.clientX - rect.left,
        dy: event.clientY - rect.top,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
      };
      this.moved = false;
      root.setPointerCapture(event.pointerId);
      root.classList.add("is-dragging");
    });
    root.addEventListener("pointermove", (event) => {
      if (!this.drag || event.pointerId !== this.drag.pointerId) return;
      if (Math.abs(event.clientX - this.drag.startX) + Math.abs(event.clientY - this.drag.startY) > 4) this.moved = true;
      if (!this.moved) return;
      const x = Math.max(0, Math.min(window.innerWidth - SIZE, event.clientX - this.drag.dx));
      const y = Math.max(0, Math.min(window.innerHeight - SIZE, event.clientY - this.drag.dy));
      root.style.left = `${x}px`;
      root.style.top = `${y}px`;
      root.style.right = "auto";
      root.style.bottom = "auto";
    });
    const end = (event) => {
      if (!this.drag || event.pointerId !== this.drag.pointerId) return;
      this.drag = null;
      root.classList.remove("is-dragging");
      try { root.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
      if (this.moved) this.savePosition();
    };
    root.addEventListener("pointerup", end);
    root.addEventListener("pointercancel", end);
  }

  restorePosition() {
    try {
      const saved = JSON.parse(localStorage.getItem(POSITION_KEY) || "null");
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        this.root.style.left = `${Math.max(0, Math.min(window.innerWidth - SIZE, saved.x))}px`;
        this.root.style.top = `${Math.max(0, Math.min(window.innerHeight - SIZE, saved.y))}px`;
        this.root.style.right = "auto";
        this.root.style.bottom = "auto";
      }
    } catch { /* ignore */ }
  }

  savePosition() {
    if (!this.root) return;
    const rect = this.root.getBoundingClientRect();
    try { localStorage.setItem(POSITION_KEY, JSON.stringify({ x: rect.left, y: rect.top })); } catch { /* ignore */ }
  }

  setSpeaking(speaking) {
    this.speaking = Boolean(speaking);
    this.root?.classList.toggle("is-speaking", this.speaking);
    this.impl?.setSpeaking?.(this.speaking);
    if (!this.speaking) this.impl?.setMouth?.(0);
  }

  setLevel(level) {
    this.level = Math.max(0, Math.min(1, Number(level) || 0));
    this.root?.style.setProperty("--teto-level", String(this.level));
    this.impl?.setMouth?.(this.level);
  }

  setProgress(progress, { leveled = false } = {}) {
    if (!progress || !this.root) return;
    this.levelEl.textContent = `Lv ${progress.level}`;
    this.barEl.style.width = `${Math.round(progress.ratio * 100)}%`;
    this.root.querySelector(".teto-chibi__xp").title =
      `${progress.title} · ${progress.xp}/${progress.nextXp} XP · ${progress.streak}-day streak`;
    if (leveled) {
      this.setBubble(`Level ${progress.level}! ${progress.title}. Keep going!`);
      this.root.classList.add("is-levelup");
      window.setTimeout(() => this.root?.classList.remove("is-levelup"), 1400);
    }
  }

  setBubble(text, timeout = 5000) {
    if (!this.bubble) return;
    if (this.bubbleTimer) window.clearTimeout(this.bubbleTimer);
    this.bubbleTimer = 0;
    const value = String(text || "").trim();
    this.bubble.hidden = !value;
    this.bubble.textContent = value;
    if (value && timeout > 0) {
      this.bubbleTimer = window.setTimeout(() => {
        if (this.bubble) this.bubble.hidden = true;
        this.bubbleTimer = 0;
      }, timeout);
    }
  }

  setSuppressed(suppressed) {
    this.suppressed = Boolean(suppressed);
    this.applyVisibility();
  }

  show() { this.visible = true; this.applyVisibility(); }
  hide() { this.visible = false; this.applyVisibility(); }
  toggle() { if (this.visible) this.hide(); else this.show(); }

  applyVisibility() {
    if (!this.root) return;
    this.root.hidden = !this.visible || this.suppressed;
  }

  dispose() {
    this.disposed = true;
    if (this.bubbleTimer) window.clearTimeout(this.bubbleTimer);
    this.impl?.dispose?.();
    this.impl = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = "";
    this.root?.remove();
    this.root = null;
    this.canvas = null;
    this.image = null;
    this.bubble = null;
  }
}
