import test from "node:test";
import assert from "node:assert/strict";
import { markdownToSpeech, selectPassages, splitSentences, extractMessages } from "../src/reader/extract.js";

test("markdownToSpeech removes code and keeps prose", () => {
  const speech = markdownToSpeech("# Heading\n\nThis is **important** and `inline`.\n\n```js\nconst x = 1;\n```\n\n[link](https://example.com)");
  assert.match(speech, /Heading/);
  assert.match(speech, /important/);
  assert.match(speech, /inline/);
  assert.match(speech, /Code block/);
  assert.match(speech, /link/);
  assert.doesNotMatch(speech, /const x/);
});

test("markdownToSpeech verbalizes simple math", () => {
  const speech = markdownToSpeech("We know $x^2 + 2x = 7$ and $\\frac{a}{b}$.");
  assert.match(speech, /x squared/);
  assert.match(speech, /a over b/);
});

test("markdownToSpeech handles logic notation", () => {
  const speech = markdownToSpeech("We have $P \\land \\lnot Q \\equiv \\mathbb{R}$ and $\\forall x \\in \\mathbb{R}$.");
  assert.match(speech, /P and not Q/);
  assert.match(speech, /is equivalent to R/);
  assert.match(speech, /for all x in R/);
  assert.doesNotMatch(speech, /\\land|\\equiv|\\mathbb/);
});

test("splitSentences merges tiny fragments and caps length", () => {
  const sentences = splitSentences("Yes. This is a complete sentence with enough words to stand alone. No.");
  assert.equal(sentences.length, 1);
  assert.match(sentences[0], /Yes\. This is a complete/);
  const long = "word ".repeat(200);
  const chunks = splitSentences(long, { maxLength: 120 });
  assert.ok(chunks.every((chunk) => chunk.length <= 130));
  assert.ok(chunks.length > 1);
});

test("extractMessages only reads assistant text parts", () => {
  const view = {
    transcript: [
      { id: "u1", role: "user", parts: [{ type: "text", text: "What is a derivative?" }] },
      {
        id: "a1", role: "assistant", parts: [
          { type: "reasoning", text: "I should explain the limit definition." },
          { type: "text", text: "A derivative measures **instantaneous** change." },
          { type: "tool-plan_init", input: { secret: "not lesson prose" } },
        ],
      },
    ],
  };
  const messages = extractMessages(view);
  assert.equal(messages.length, 1);
  assert.match(messages[0].speech, /instantaneous/);
  assert.doesNotMatch(messages[0].speech, /limit definition/);
});

test("selectPassages latest picks the last substantive explanation", () => {
  const view = {
    transcript: [
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "Short." }] },
      { id: "a2", role: "assistant", parts: [{ type: "text", text: "This is the real explanation, with enough detail to be useful." }] },
    ],
  };
  const latest = selectPassages(view, "latest");
  assert.equal(latest.messages.length, 1);
  assert.equal(latest.messages[0].id, "a2");
  const all = selectPassages(view, "all");
  assert.equal(all.messages.length, 2);
});
