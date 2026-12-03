/**
 * 2D character stage: an imported MMD loop (alpha WebM/GIF/MP4 or image),
 * an optional mouth sprite, and a built-in placeholder when no pack is installed.
 *
 * Video is decoded by hidden <video> elements and composited through a canvas so
 * alpha survives, the stage can be captured, and future chroma-keying is easy.
 */

import { objectUrl, revokeObjectUrl } from "./assets.js";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function placeholder(character) {
  const color = /^#[0-9a-f]{6}$/i.test(character.color || "") ? character.color : "#f4a6b8";
  const name = escapeHtml(character.name || "Teto");
  const initial = name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  const wrap = document.createElement("div");
  wrap.className = "teto-placeholder";
  wrap.innerHTML = `
    <svg viewBox="0 0 260 320" role="img" aria-label="Placeholder for ${name}">
      <defs>
        <linearGradient id="teto-ph-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${color}" stop-opacity=".45"></stop>
          <stop offset="1" stop-color="${color}" stop-opacity=".12"></stop>
        </linearGradient>
      </defs>
      <ellipse cx="130" cy="292" rx="76" ry="16" fill="#000" opacity=".12"></ellipse>
      <path d="M78 130c-18-42-12-78 2-86 16-9 34 18 42 48" fill="${color}" opacity=".9"></path>
      <path d="M182 130c18-42 12-78-2-86-16-9-34 18-42 48" fill="${color}" opacity=".9"></path>
      <path d="M84 148c0-48 20-78 46-78s46 30 46 78c0 38-18 62-46 66-28-4-46-28-46-66Z" fill="url(#teto-ph-bg)" stroke="${color}" stroke-width="3"></path>
      <path d="M104 216c-20 10-30 34-30 62h112c0-28-10-52-30-62" fill="url(#teto-ph-bg)" stroke="${color}" stroke-width="3"></path>
      <circle cx="112" cy="150" r="6" fill="#3a2b33"></circle>
      <circle cx="148" cy="150" r="6" fill="#3a2b33"></circle>
      <path d="M120 176c6 6 14 6 20 0" fill="none" stroke="#3a2b33" stroke-width="3" stroke-linecap="round"></path>
      <text x="130" y="256" text-anchor="middle" font-family="ui-sans-serif, system-ui" font-size="30" font-weight="700" fill="#3a2b33" opacity=".72">${initial}</text>
    </svg>
    <p class="teto-placeholder__hint">Teto’s VRM should be active in the 3D stage</p>`;
  return wrap;
}

function isVideo(mime, name) {
  return /^video\//i.test(mime || "") || /\.(webm|mp4|mov|m4v)$/i.test(name || "");
}

export class Stage2D {
  constructor(container, { onNotice } = {}) {
    this.container = container;
    this.onNotice = onNotice || (() => {});
    this.urls = [];
    this.idleVideo = null;
    this.talkVideo = null;
    this.image = null;
    this.mouth = null;
    this.character = null;
    this.pack = null;
    this.speaking = false;
    this.mood = "idle";
    this.level = 0;
    this.raf = 0;
    this.lastSize = "";
    this.generation = 0;
    this.root = document.createElement("div");
    this.root.className = "teto-stage";
    this.root.innerHTML = `
      <div class="teto-stage__halo"></div>
      <div class="teto-stage__media">
        <canvas class="teto-stage__canvas" aria-hidden="true"></canvas>
      </div>
      <div class="teto-stage__bubble" hidden></div>
      <div class="teto-stage__name"></div>`;
    container.append(this.root);
    this.media = this.root.querySelector(".teto-stage__media");
    this.canvas = this.root.querySelector(".teto-stage__canvas");
    this.ctx = this.canvas.getContext("2d", { alpha: true });
    this.bubble = this.root.querySelector(".teto-stage__bubble");
    this.nameEl = this.root.querySelector(".teto-stage__name");
    this.startDrawLoop();
  }

  setCharacter(character, pack) {
    const generation = ++this.generation;
    this.character = character;
    this.pack = pack || null;
    this.root.style.setProperty("--teto-accent", character.color || "#f4a6b8");
    this.nameEl.textContent = character.name || "";
    this.clearMedia();
    if (!pack || !pack.idle) {
      if (pack?.icon) {
        const img = document.createElement("img");
        img.className = "teto-stage__image teto-stage__image--icon";
        img.alt = character.name || "Teto";
        const url = objectUrl(pack.icon.blob);
        this.urls.push(url);
        img.src = url;
        this.media.append(img);
        this.image = img;
      } else {
        this.media.append(placeholder(character));
      }
      return;
    }

    const idle = pack.idle;
    if (isVideo(idle.mime, idle.name)) {
      this.idleVideo = this.createVideo(idle, "idle", generation);
    } else {
      const img = document.createElement("img");
      img.className = "teto-stage__image";
      img.alt = character.name || "Teto";
      const url = objectUrl(idle.blob);
      this.urls.push(url);
      img.src = url;
      img.addEventListener("error", () => {
        if (generation === this.generation) this.onNotice("That image could not be decoded.");
      });
      this.media.append(img);
      this.image = img;
    }

    if (pack.talk && isVideo(pack.talk.mime, pack.talk.name)) {
      this.talkVideo = this.createVideo(pack.talk, "talk", generation);
      this.talkVideo.pause();
    }

    this.root.addEventListener("pointerdown", () => { this.playVideos(); }, { once: true });

    if (pack.mouth) {
      const mouth = document.createElement("img");
      mouth.className = "teto-stage__mouth";
      mouth.alt = "";
      const url = objectUrl(pack.mouth.blob);
      this.urls.push(url);
      mouth.src = url;
      this.media.append(mouth);
      this.mouth = mouth;
      this.applyMouth();
    }
    this.playVideos();
  }

  createVideo(record, role, generation = this.generation) {
    const video = document.createElement("video");
    video.className = "teto-stage__source";
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = "auto";
    video.dataset.role = role;
    const url = objectUrl(record.blob);
    this.urls.push(url);
    video.src = url;
    video.addEventListener("error", () => {
      if (generation === this.generation) this.onNotice(`That ${role} video could not be decoded. Try VP9/WebM or GIF.`);
    });
    video.load();
    this.root.append(video);
    return video;
  }

  playVideos() {
    const active = this.speaking && this.talkVideo ? this.talkVideo : this.idleVideo;
    if (this.idleVideo && this.idleVideo !== active) this.idleVideo.pause();
    if (this.talkVideo && this.talkVideo !== active) this.talkVideo.pause();
    if (active) active.play().catch(() => {});
  }

  startDrawLoop() {
    if (this.raf) return;
    const draw = () => {
      this.raf = requestAnimationFrame(draw);
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.floor(rect.width * dpr));
      const height = Math.max(1, Math.floor(rect.height * dpr));
      const size = `${width}x${height}`;
      if (size !== this.lastSize) {
        this.canvas.width = width;
        this.canvas.height = height;
        this.lastSize = size;
      }
      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
      const video = this.speaking && this.talkVideo ? this.talkVideo : this.idleVideo;
      if (!video || video.readyState < 2) return;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return;
      const scale = Math.min(rect.width / vw, rect.height / vh);
      const w = vw * scale;
      const h = vh * scale;
      ctx.drawImage(video, (rect.width - w) / 2, rect.height - h, w, h);
    };
    this.raf = requestAnimationFrame(draw);
  }

  applyMouth() {
    if (!this.mouth) return;
    const open = this.level;
    this.mouth.style.transform = `translate(-50%, -50%) scale(${0.85 + open * 0.3}, ${0.25 + open * 1.4})`;
    this.mouth.style.opacity = String(this.speaking ? 0.9 : 0);
  }

  setSpeaking(speaking) {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    this.root.classList.toggle("is-speaking", speaking);
    this.playVideos();
    if (this.mouth) this.applyMouth();
    if (!speaking) {
      this.level = 0;
      this.applyMouth();
    }
  }

  setLevel(level) {
    const next = Math.max(0, Math.min(1, level));
    if (Math.abs(next - this.level) < 0.02) return;
    this.level = next;
    this.root.style.setProperty("--teto-level", String(next));
    this.applyMouth();
  }

  setMood(mood) {
    this.mood = mood || "idle";
    this.root.dataset.mood = this.mood;
  }

  setBubble(text) {
    const value = String(text || "").trim();
    if (!value) {
      this.bubble.hidden = true;
      this.bubble.textContent = "";
      return;
    }
    this.bubble.hidden = false;
    this.bubble.textContent = value.length > 180 ? `${value.slice(0, 177)}…` : value;
  }

  clearMedia() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const url of this.urls) revokeObjectUrl(url);
    this.urls = [];
    for (const video of [this.idleVideo, this.talkVideo]) {
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
        video.remove();
      }
    }
    this.idleVideo = null;
    this.talkVideo = null;
    this.image = null;
    this.mouth = null;
    this.lastSize = "";
    this.media.replaceChildren(this.canvas);
    this.startDrawLoop();
  }

  dispose() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const url of this.urls) revokeObjectUrl(url);
    this.urls = [];
    for (const video of [this.idleVideo, this.talkVideo]) {
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
    }
    this.root.remove();
  }
}
