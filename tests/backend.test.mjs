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
