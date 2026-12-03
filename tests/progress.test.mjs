import test from "node:test";
import assert from "node:assert/strict";
import { Progress, xpForNext, titleFor } from "../src/reader/progress.js";

test("MEE6-style curve and titles", () => {
  assert.equal(xpForNext(1), 155);
  assert.equal(xpForNext(2), 220);
  assert.equal(titleFor(1), "Kouhai");
  assert.equal(titleFor(10), "Chibi Sensei");
});

test("crossing a level carries the remainder", () => {
  const progress = new Progress({ xp: 200 });
  assert.equal(progress.level, 2);
  assert.equal(progress.xp, 45);
  assert.equal(progress.totalXp, 200);
});

test("sentences award a small bounded amount", () => {
  const short = new Progress().awardSentence("one two three");
  assert.equal(short.xp, 3);
  const long = new Progress().awardSentence("word ".repeat(140));
  assert.equal(long.xp, 22);
});

test("loads and saves through the plugin backend", async () => {
  const calls = [];
  const ctx = {
    call: async (operation, input) => {
      calls.push([operation, input]);
      if (operation === "progress.get") return { level: 4, xp: 30, totalXp: 400, sentences: 12, streak: 3, bestStreak: 3, lastDay: "2026-12-02" };
      return { ok: true };
    },
  };
  const progress = await Progress.load(ctx);
  assert.equal(progress.level, 4);
  assert.equal(progress.xp, 30);
  await progress.save(ctx);
  assert.equal(calls.at(-1)[0], "progress.set");
  assert.equal(calls.at(-1)[1].level, 4);
});

test("daily streak bonus grows and is paid once", () => {
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const progress = new Progress({ lastDay: yesterday, streak: 2 });
  const first = progress.touchDay();
  assert.equal(first, 30);
  assert.equal(progress.streak, 3);
  assert.equal(progress.touchDay(), 0);
});
