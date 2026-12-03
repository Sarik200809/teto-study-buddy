import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const backend = require("../src/backend.cjs");

function wav(seconds = 0.12, rate = 16000) {
  const samples = Math.floor(seconds * rate);
  const data = Buffer.alloc(samples * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test("backend clone path, reference storage and cache", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "teto-buddy-test-"));
  const handlers = new Map();
  const controller = new AbortController();
  const ctx = {
    dataDirectory: dataDir,
    signal: controller.signal,
    handle(name, handler) { handlers.set(name, handler); },
    cleanup() {},
  };

  let lastBody = null;
  const server = createServer(async (request, response) => {
    if (request.method === "POST" && request.url === "/tts") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      lastBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const audio = wav();
      response.writeHead(200, { "content-type": "audio/wav", "content-length": audio.length });
      response.end(audio);
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    await backend.activate(ctx);
    assert.ok(handlers.has("tts"));
    assert.ok(handlers.has("voiceRef.save"));

    const saved = await handlers.get("voiceRef.save")({
      characterId: "special-week",
      filename: "ref.wav",
      dataBase64: wav().toString("base64"),
    });
    assert.equal(saved.ok, true);
    assert.match(saved.refName, /ref\.wav/);

    await handlers.get("voiceConfig.set")({
      characterId: "special-week",
      promptText: "がんばりましょう",
      promptLang: "ja",
    });

    const engines = await handlers.get("engines")({ cloneUrl: `http://127.0.0.1:${port}` });
    assert.equal(engines.clone.reachable, true);

    const result = await handlers.get("tts")({
      text: "Let us study the derivative.",
      characterId: "special-week",
      engine: "clone",
      cloneUrl: `http://127.0.0.1:${port}`,
      speed: 1,
      strict: true,
    });
    assert.equal(result.engine, "clone");
    assert.equal(result.cached, false);
    assert.equal(lastBody.text_lang, "en");
    assert.equal(lastBody.prompt_lang, "ja");
    assert.match(lastBody.ref_audio_path, /special-week\.wav$/);
    assert.ok(Buffer.from(result.audioBase64, "base64").subarray(0, 4).toString() === "RIFF");

    const cached = await handlers.get("tts")({
      text: "Let us study the derivative.",
      characterId: "special-week",
      engine: "clone",
      cloneUrl: `http://127.0.0.1:${port}`,
      speed: 1,
      strict: true,
    });
    assert.equal(cached.cached, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

function mp3() {
  // A few bytes that start with an MPEG frame sync, enough for audioKind().
  return Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(400)]);
}

test("backend Fish Audio engine, key storage, retries and voice search", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "teto-buddy-fish-"));
  const handlers = new Map();
  const ctx = {
    dataDirectory: dataDir,
    signal: new AbortController().signal,
    handle(name, handler) { handlers.set(name, handler); },
    cleanup() {},
  };
  const requests = [];
  let failNext = 0;
  let status = 200;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : "";
    requests.push({ method: request.method, url: request.url, headers: request.headers, body: body ? JSON.parse(body) : null });
    if (request.method === "POST" && request.url === "/v1/tts") {
      if (failNext > 0) {
        failNext -= 1;
        response.writeHead(429, { "content-type": "application/json" });
        response.end(JSON.stringify({ status: 429, message: "Too many requests" }));
        return;
      }
      if (status !== 200) {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify({ status, message: "Insufficient balance", reason: null }));
        return;
      }
      const audio = mp3();
      response.writeHead(200, { "transfer-encoding": "chunked" });
      response.end(audio);
      return;
    }
    if (request.method === "GET" && request.url.startsWith("/model?")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        total: 2,
        items: [
          { _id: "a3b3f0a9c49340bd8fa722d83c81cb08", type: "tts", state: "trained", title: "teto", languages: ["en"], task_count: 5, like_count: 1, author: { _id: "x", nickname: "someone", avatar: "" } },
          { _id: "b".repeat(32), type: "svc", state: "trained", title: "not tts", languages: [], task_count: 1, like_count: 0, author: { _id: "y", nickname: "", avatar: "" } },
        ],
      }));
      return;
    }
    if (request.method === "GET" && request.url.startsWith("/model/")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ _id: request.url.slice(7), type: "tts", state: "trained", title: "teto", author: { nickname: "someone" } }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const previousBase = process.env.TETO_FISH_API_BASE;
  const previousKey = process.env.FISH_API_KEY;
  process.env.TETO_FISH_API_BASE = `http://127.0.0.1:${server.address().port}`;
  delete process.env.FISH_API_KEY;

  const tts = (extra = {}) => handlers.get("tts")({
    text: "The interval [0, 1] is closed. <|speaker:1|> Done.",
    characterId: "kasane-teto",
    engine: "fish",
    fishVoiceId: "a3b3f0a9c49340bd8fa722d83c81cb08",
    speed: 1.25,
    strict: true,
    ...extra,
  });

  try {
    await backend.activate(ctx);

    // No key yet: strict requests fail with a clear message.
    assert.deepEqual(await handlers.get("fish.status")(), { hasKey: false, source: null, hint: "" });
    await assert.rejects(tts(), /No Fish Audio API key/);

    const saved = await handlers.get("fish.setKey")({ apiKey: "  test-key-1234abcd  " });
    assert.equal(saved.hint, "…abcd");
    const { stat, readFile } = await import("node:fs/promises");
    assert.equal((await stat(join(dataDir, "fish.json"))).mode & 0o777, 0o600);
    const status1 = await handlers.get("fish.status")();
    assert.equal(status1.hasKey, true);
    assert.ok(!JSON.stringify(status1).includes("test-key"), "status must not leak the key");

    // A 429 is retried, then the request succeeds.
    failNext = 1;
    const result = await tts();
    assert.equal(result.engine, "fish");
    assert.equal(result.mime, "audio/mpeg");
    assert.equal(result.cached, false);
    const posts = requests.filter((r) => r.url === "/v1/tts");
    assert.equal(posts.length, 2);
    const last = posts.at(-1);
    assert.equal(last.headers.authorization, "Bearer test-key-1234abcd");
    assert.equal(last.headers.model, "s3-pro-free");
    assert.equal(last.body.reference_id, "a3b3f0a9c49340bd8fa722d83c81cb08");
    assert.equal(last.body.text, "The interval (0, 1) is closed. Done.");
    assert.equal(last.body.format, "mp3");
    assert.equal(last.body.latency, "balanced");
    assert.equal(last.body.prosody.speed, 1.25);

    // Same request is served from the disk cache.
    assert.equal((await tts()).cached, true);

    // Unknown models never reach the API header (Fish would bill s2.1-pro).
    await tts({ text: "Another sentence for the model check.", fishModel: "something-else" });
    assert.equal(requests.filter((r) => r.url === "/v1/tts").at(-1).headers.model, "s3-pro-free");

    // 402 is reported, not retried.
    status = 402;
    const before = requests.length;
    await assert.rejects(tts({ text: "Paid model sentence.", fishModel: "s3-pro" }), /no API credit for s3-pro/);
    assert.equal(requests.length - before, 1);
    status = 200;

    await assert.rejects(tts({ fishVoiceId: "not-a-voice" }), /32 hex/);

    const voices = await handlers.get("fish.voices")({ query: "kasane teto" });
    assert.equal(voices.items.length, 1);
    assert.equal(voices.items[0].title, "teto");
    const search = requests.find((r) => r.url.startsWith("/model?"));
    assert.match(search.url, /title=kasane\+teto/);
    assert.match(search.url, /sort_by=task_count/);

    const engines = await handlers.get("engines")({ fish: true, fishVoiceId: "a3b3f0a9c49340bd8fa722d83c81cb08" });
    assert.equal(engines.fish.reachable, true);

    await handlers.get("fish.clearKey")();
    assert.equal((await handlers.get("fish.status")()).hasKey, false);

    // Settings persist in the data directory, with only simple values kept.
    await handlers.get("settings.set")({ engine: "fish", fishVoiceId: "a3b3f0a9c49340bd8fa722d83c81cb08", speed: 1.1, nested: { no: 1 } });
    const settings = await handlers.get("settings.get")();
    assert.equal(settings.engine, "fish");
    assert.equal(settings.speed, 1.1);
    assert.equal(settings.nested, undefined);
    assert.ok((await readFile(join(dataDir, "settings.json"), "utf8")).includes("fish"));
  } finally {
    if (previousBase === undefined) delete process.env.TETO_FISH_API_BASE; else process.env.TETO_FISH_API_BASE = previousBase;
    if (previousKey !== undefined) process.env.FISH_API_KEY = previousKey;
    await new Promise((resolve) => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});
