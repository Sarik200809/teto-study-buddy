/**
 * Tiny, local progression for Teto.
 *
 * The curve is the widely used MEE6-style level formula
 * (5·level² + 50·level + 100 XP for the next level):
 * https://github.com/Mee6/Mee6-documentation/blob/master/docs/levels_xp.md
 *
 * Persistence uses the plugin backend's stable data directory. The renderer
 * origin changes whenever LearnHarness picks a new loopback port, so
 * IndexedDB is only a migration/fallback path.
 */

import { getMeta, setMeta } from "./assets.js";

const STORAGE_KEY = "teto-progress";

const TITLES = [
  [1, "Kouhai"],
  [5, "Study Buddy"],
  [10, "Chibi Sensei"],
  [18, "Teto-senpai"],
  [28, "Logic Idol"],
  [40, "Professor Teto"],
];

export function xpForNext(level) {
  const value = Math.max(1, Math.floor(Number(level) || 1));
  return 5 * value * value + 50 * value + 100;
}

export function titleFor(level) {
  let title = TITLES[0][1];
  for (const [floor, name] of TITLES) if (level >= floor) title = name;
  return title;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function nextDay(date) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

export class Progress {
  constructor(state = {}) {
    this.level = Math.max(1, Math.floor(Number(state.level) || 1));
    this.xp = Math.max(0, Math.floor(Number(state.xp) || 0));
    this.totalXp = Math.max(0, Math.floor(Number(state.totalXp) || 0));
    this.sentences = Math.max(0, Math.floor(Number(state.sentences) || 0));
    this.streak = Math.max(0, Math.floor(Number(state.streak) || 0));
    this.bestStreak = Math.max(this.streak, Math.floor(Number(state.bestStreak) || 0));
    this.lastDay = typeof state.lastDay === "string" ? state.lastDay : "";
    this.normalize();
  }

  static async load(ctx) {
    if (ctx?.call) {
      try {
        const stored = await ctx.call("progress.get");
        if (stored && typeof stored === "object" && !Array.isArray(stored) && Object.keys(stored).length) {
          return new Progress(stored);
        }
      } catch { /* fall through to legacy IndexedDB */ }
    }
    try {
      const legacy = await getMeta(STORAGE_KEY, null);
      if (legacy && typeof legacy === "object") {
        const progress = new Progress(legacy);
        if (ctx?.call) void ctx.call("progress.set", progress.toJSON()).catch(() => {});
        return progress;
      }
    } catch { /* no storage available */ }
    return new Progress();
  }

  normalize() {
    let need = xpForNext(this.level);
    while (this.xp >= need && this.level < 999) {
      this.xp -= need;
      this.level += 1;
      need = xpForNext(this.level);
    }
    let spent = 0;
    for (let level = 1; level < this.level; level += 1) spent += xpForNext(level);
    this.totalXp = Math.max(this.totalXp, spent + this.xp);
  }

  get nextXp() { return xpForNext(this.level); }
  get title() { return titleFor(this.level); }
  get ratio() { return Math.max(0, Math.min(1, this.xp / this.nextXp)); }

  /** Daily attendance bonus; returns XP granted. */
  touchDay() {
    const day = today();
    if (this.lastDay === day) return 0;
    this.streak = this.lastDay && nextDay(this.lastDay) === day ? this.streak + 1 : 1;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    this.lastDay = day;
    return 20 + Math.min(20, (this.streak - 1) * 5);
  }

  /** XP for one completed spoken sentence: longer sentences are worth a bit more. */
  awardSentence(text) {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean).length;
    const xp = Math.max(3, Math.min(24, Math.round(words / 7) + 2));
    return this.add(xp, 1);
  }

  add(xp, sentences = 0) {
    const amount = Math.max(0, Math.floor(Number(xp) || 0));
    const before = this.level;
    this.xp += amount;
    this.totalXp += amount;
    this.sentences += Math.max(0, Math.floor(Number(sentences) || 0));
    this.normalize();
    return { xp: amount, leveled: this.level > before, level: this.level, title: this.title };
  }

  toJSON() {
    return {
      level: this.level,
      xp: this.xp,
      totalXp: this.totalXp,
      sentences: this.sentences,
      streak: this.streak,
      bestStreak: this.bestStreak,
      lastDay: this.lastDay,
    };
  }

  async save(ctx) {
    const state = this.toJSON();
    if (ctx?.call) {
      try { await ctx.call("progress.set", state); return; } catch { /* legacy fallback */ }
    }
    await setMeta(STORAGE_KEY, state);
  }
}
