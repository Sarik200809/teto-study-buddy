"use strict";

/**
 * Teto Study Buddy backend.
 *
 * Owns text-to-speech and the per-character voice-reference files. It never
 * touches core learning records. The frontend stores character clips/models in
 * IndexedDB; only small voice references and the TTS cache live here.
 */

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");

const EDGE_VOICES = new Set([
  "en-US-AvaNeural",
  "en-US-EmmaNeural",
  "en-US-MichelleNeural",
  "en-US-AnaNeural",
  "en-US-AriaNeural",
  "en-US-JennyNeural",
  "en-GB-MaisieNeural",
  "en-GB-SoniaNeural",
  "en-AU-NatashaNeural",
  "ja-JP-NanamiNeural",
]);

const MAX_TEXT = 1200;
const MAX_REF_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const CACHE_MAX_FILES = 240;

function abortIfNeeded(signal) {
  if (signal && signal.aborted) throw new Error("The plugin was disabled.");
}

function cleanText(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, MAX_TEXT);
}

function characterId(value) {
  const id = String(value ?? "");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error("Invalid character id.");
  return id;
}

function inside(parent, child) {
  const root = path.resolve(parent) + path.sep;
  const target = path.resolve(child);
  return target === path.resolve(parent) || target.startsWith(root);
}

function escapeXml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character]);
}

function normalizeBase64(value) {
  const text = String(value ?? "");
  const comma = text.indexOf(",");
  return comma >= 0 && text.slice(0, comma).includes(";base64") ? text.slice(comma + 1) : text;
}

function audioKind(bytes) {
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE") return "wav";
  if (bytes.length >= 4 && bytes.toString("ascii", 0, 4) === "OggS") return "ogg";
  if (bytes.length >= 4 && bytes.toString("ascii", 0, 4) === "fLaC") return "flac";
  if (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "mp3";
  if (bytes.length >= 3 && bytes.toString("ascii", 0, 3) === "ID3") return "mp3";
  if (bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp") return "m4a";
  return null;
}

function mimeForKind(kind) {
  return kind === "wav" ? "audio/wav"
    : kind === "ogg" ? "audio/ogg"
      : kind === "flac" ? "audio/flac"
        : kind === "m4a" ? "audio/mp4"
          : "audio/mpeg";
}

async function atomicWrite(file, bytes) {
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(temp, bytes);
  await fsp.rename(temp, file);
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch (error) {
    if (error && error.code === "ENOENT") return fallback;
    throw error;
  }
}

function loopbackUrl(value) {
  let url;
  try { url = new URL(String(value ?? "")); } catch { throw new Error("Invalid GPT-SoVITS URL."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("GPT-SoVITS URL must be http(s).");
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) {
    throw new Error("GPT-SoVITS must be a loopback URL (127.0.0.1/localhost).");
  }
  return url;
}

async function edgeTts(text, voice, rate, pitch) {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 10_000, synthesisTimeoutMs: 45_000 });
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(escapeXml(text), {
      rate: `${rate >= 0 ? "+" : ""}${Math.round(rate)}%`,
      pitch: `${pitch >= 0 ? "+" : ""}${Math.round(pitch)}Hz`,
    });
    const chunks = [];
    let total = 0;
    for await (const chunk of audioStream) {
      total += chunk.length;
      if (total > MAX_AUDIO_BYTES) throw new Error("TTS audio is unexpectedly large.");
      chunks.push(Buffer.from(chunk));
    }
    if (!chunks.length) throw new Error("Edge TTS returned no audio.");
    return { audio: Buffer.concat(chunks), mime: "audio/mpeg", engine: "edge" };
  } finally {
    tts.close();
  }
}

async function cloneTts({ text, cloneUrl, refAudioPath, promptText, promptLang, speed }) {
  const base = loopbackUrl(cloneUrl);
  const endpoint = new URL("/tts", base);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text,
        text_lang: "en",
        ref_audio_path: refAudioPath,
        prompt_text: promptText || "",
        prompt_lang: promptLang || "ja",
        text_split_method: "cut5",
        batch_size: 1,
        media_type: "wav",
        streaming_mode: false,
        speed_factor: Math.max(0.5, Math.min(2, speed)),
        parallel_infer: true,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      let message = detail.slice(0, 500);
      try {
        const parsed = JSON.parse(detail);
        message = parsed.message || parsed.Exception || message;
      } catch { /* keep raw */ }
      throw new Error(`GPT-SoVITS ${response.status}: ${message || "request failed"}`);
    }
    const audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) throw new Error("GPT-SoVITS returned empty audio.");
    if (audio.length > MAX_AUDIO_BYTES) throw new Error("GPT-SoVITS audio is too large.");
    const kind = audioKind(audio);
    return { audio, mime: mimeForKind(kind || "wav"), engine: "clone" };
  } catch (error) {
    if (error && error.name === "AbortError") throw new Error("GPT-SoVITS timed out after 90 seconds.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function mp3ToWav(mp3) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
      "-ar", "16000", "-ac", "1", "-f", "wav", "pipe:1",
    ], { stdio: ["pipe", "pipe", "pipe"] });
    const out = [];
    const err = [];
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("ffmpeg conversion timed out.")); }, 30_000);
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && out.length) resolve(Buffer.concat(out));
      else reject(new Error(`ffmpeg failed (${code}): ${Buffer.concat(err).toString().slice(0, 300)}`));
    });
    child.stdin.end(mp3);
  });
}

async function rvcConvert(wav, rvcUrl) {
  const base = loopbackUrl(rvcUrl || "http://127.0.0.1:5052");
  const endpoint = new URL("/convert", base);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 240_000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ audio_data: wav.toString("base64") }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`RVC ${response.status}: ${detail.slice(0, 400) || "request failed"}`);
    }
    const audio = Buffer.from(await response.arrayBuffer());
    if (audio.length < 44 || audio.toString("ascii", 0, 4) !== "RIFF") throw new Error("RVC returned no WAV audio.");
    if (audio.length > MAX_AUDIO_BYTES) throw new Error("RVC audio is too large.");
    return audio;
  } catch (error) {
    if (error && error.name === "AbortError") throw new Error("RVC inference timed out.");
    if (error && error.name === "TypeError") {
      throw new Error(`RVC server not reachable at ${base.origin}. Start scripts/start-teto.sh and keep it running.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------ Fish Audio */
// Docs: https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech
//       https://docs.fish.audio/developer-guide/models-pricing/models/s3-pro

// The `model` header is an allowlist on purpose: Fish silently serves an
// unknown or missing header with the paid `s2.1-pro`, so never forward a
// free-form value. `s3-pro-free` is the same model as `s3-pro` at $0 under
// fair-use limits (it is documented on the model/pricing pages, though the
// OpenAPI enum still lists the older `s2.1-pro-free`).
const FISH_MODELS = new Set(["s3-pro-free", "s3-pro", "s2.1-pro", "drama-3"]);
const FISH_DEFAULT_MODEL = "s3-pro-free";
const FISH_DEFAULT_VOICE = "a3b3f0a9c49340bd8fa722d83c81cb08";
const FISH_MAX_CONCURRENT = 3; // pay-as-you-go accounts allow 5 concurrent requests
const FISH_TIMEOUT_MS = 60_000;

function fishBase() {
  // Overridable only for tests; production always talks to api.fish.audio.
  return process.env.TETO_FISH_API_BASE || "https://api.fish.audio";
}

function fishModel(value) {
  const model = String(value ?? "");
  return FISH_MODELS.has(model) ? model : FISH_DEFAULT_MODEL;
}

function fishVoiceId(value) {
  const id = String(value ?? "").trim().toLowerCase();
  if (!id) return FISH_DEFAULT_VOICE;
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Fish Audio voice IDs are 32 hex characters.");
  return id;
}

/**
 * S3 Pro treats `[text]` as a spoken-delivery direction (not spoken), keeps
 * `<|…|>` as control tokens and `<whisper>…` as scoped tags. Lesson text uses
 * brackets for intervals, citations and arrays, so make them literal prose.
 */
function fishText(text) {
  return text
    .replace(/<\|[^|>]*\|>/gu, " ")
    .replace(/<\/?(?:whisper|emphasis|soft|fast|slow|stress|forceful)>/giu, " ")
    .replace(/\[/gu, "(")
    .replace(/\]/gu, ")")
    .replace(/\s+/gu, " ")
    .trim();
}

let fishActive = 0;
const fishQueue = [];
async function withFishSlot(task) {
  if (fishActive >= FISH_MAX_CONCURRENT) await new Promise((resolve) => fishQueue.push(resolve));
  fishActive += 1;
  try { return await task(); } finally {
    fishActive -= 1;
    fishQueue.shift()?.();
  }
}

async function fishErrorMessage(response, model) {
  const detail = await response.text().catch(() => "");
  let message = detail.slice(0, 300);
  try {
    const parsed = JSON.parse(detail);
    message = [parsed.message, parsed.reason].filter(Boolean).join(": ") || message;
  } catch { /* plain-text or empty body */ }
  if (response.status === 401) return "Fish Audio rejected the API key (401). Check it in Voice setup.";
  if (response.status === 402) return `Fish Audio has no API credit for ${model} (402). Use s3-pro-free or add credit.`;
  if (response.status === 403) return `Fish Audio refused this key for ${model} (403).`;
  if (response.status === 400 && /reference|model|voice/i.test(message)) return `Fish Audio voice not found or invalid (400): ${message}`;
  return `Fish Audio ${response.status}: ${message || "request failed"}`;
}

async function fishTts({ text, apiKey, model, voiceId, speed, signal }) {
  if (!apiKey) throw new Error("No Fish Audio API key is saved. Add one in Voice setup.");
  const body = JSON.stringify({
    text: fishText(text),
    reference_id: voiceId,
    format: "mp3",
    mp3_bitrate: 128,
    // `low` is not available on s3-pro-free; `balanced` is the default anyway.
    latency: "balanced",
    normalize: true,
    language: "en",
    prosody: { speed: Math.max(0.5, Math.min(2, speed)), volume: 0, normalize_loudness: true },
  });
  // Retry only 429 and 5xx, with backoff; other 4xx are permanent (docs: errors).
  const delays = [600, 1800];
  for (let attempt = 0; ; attempt += 1) {
    abortIfNeeded(signal);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FISH_TIMEOUT_MS);
    let response;
    try {
      response = await withFishSlot(() => fetch(new URL("/v1/tts", fishBase()), {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          model,
        },
        body,
        signal: controller.signal,
      }).then(async (res) => ({ res, audio: res.ok ? Buffer.from(await res.arrayBuffer()) : null })));
    } catch (error) {
      clearTimeout(timer);
      if (error && error.name === "AbortError") throw new Error("Fish Audio timed out after 60 seconds.");
      if (attempt < delays.length) { await new Promise((r) => setTimeout(r, delays[attempt])); continue; }
      throw new Error(`Fish Audio is unreachable: ${error instanceof Error ? error.message : "network error"}`);
    }
    clearTimeout(timer);
    const { res, audio } = response;
    if (res.ok) {
      if (!audio.length) throw new Error("Fish Audio returned empty audio.");
      if (audio.length > MAX_AUDIO_BYTES) throw new Error("Fish Audio audio is too large.");
      const kind = audioKind(audio);
      if (!kind) throw new Error("Fish Audio returned something that is not audio.");
      return { audio, mime: mimeForKind(kind), engine: "fish" };
    }
    if ((res.status === 429 || res.status >= 500) && attempt < delays.length) {
      await res.body?.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, delays[attempt]));
      continue;
    }
    throw new Error(await fishErrorMessage(res, model));
  }
}

async function fishGet(pathname, apiKey, params = {}) {
  const url = new URL(pathname, fishBase());
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(await fishErrorMessage(response, "the voice library"));
    return await response.json();
  } catch (error) {
    if (error && error.name === "AbortError") throw new Error("Fish Audio did not answer within 15 seconds.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function fishVoiceSummary(item) {
  return {
    id: String(item._id ?? ""),
    title: String(item.title ?? "").slice(0, 120),
    description: String(item.description ?? "").slice(0, 240),
    languages: Array.isArray(item.languages) ? item.languages.map(String).slice(0, 8) : [],
    author: String(item.author?.nickname ?? "").slice(0, 80),
    uses: Number(item.task_count) || 0,
    likes: Number(item.like_count) || 0,
    state: String(item.state ?? ""),
  };
}

async function pruneCache(cacheDir) {
  try {
    const names = (await fsp.readdir(cacheDir)).filter((name) => name.endsWith(".audio"));
    if (names.length <= CACHE_MAX_FILES) return;
    const entries = await Promise.all(names.map(async (name) => {
      const file = path.join(cacheDir, name);
      const info = await fsp.stat(file);
      return { file, mtime: info.mtimeMs };
    }));
    entries.sort((a, b) => b.mtime - a.mtime);
    await Promise.all(entries.slice(CACHE_MAX_FILES).map((entry) => fsp.rm(entry.file, { force: true })));
  } catch { /* cache pruning is best effort */ }
}

exports.activate = async function activate(ctx) {
  const dataDir = ctx.dataDirectory;
  const cacheDir = path.join(dataDir, "cache");
  const voicesDir = path.join(dataDir, "voices");
  const voicesFile = path.join(dataDir, "voices.json");
  await fsp.mkdir(cacheDir, { recursive: true });
  await fsp.mkdir(voicesDir, { recursive: true });

  // Progression lives in the plugin's stable data directory, not browser
  // IndexedDB: LearnHarness serves each launch from a new random port, so the
  // renderer origin (and therefore IndexedDB/localStorage) changes on restart.
  const progressFile = path.join(dataDir, "progress.json");
  const progressNumber = (value, max) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(max, Math.floor(number))) : 0;
  };
  ctx.handle("progress.get", async () => {
    const value = await readJson(progressFile, null);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value;
  });
  ctx.handle("progress.set", async (input) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid progress payload.");
    const state = {
      version: 1,
      level: Math.max(1, progressNumber(input.level, 999)),
      xp: progressNumber(input.xp, 10_000_000),
      totalXp: progressNumber(input.totalXp, 1_000_000_000),
      sentences: progressNumber(input.sentences, 1_000_000_000),
      streak: progressNumber(input.streak, 100_000),
      bestStreak: progressNumber(input.bestStreak, 100_000),
      lastDay: typeof input.lastDay === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(input.lastDay) ? input.lastDay : "",
    };
    const body = JSON.stringify(state) + "\n";
    if (Buffer.byteLength(body) > 4_096) throw new Error("Progress payload is too large.");
    await atomicWrite(progressFile, Buffer.from(body, "utf8"));
    return { ok: true };
  });

  // Reader settings also live here: IndexedDB is per-origin and the origin
  // changes on every launch (see progress above), which reset the engine.
  const settingsFile = path.join(dataDir, "settings.json");
  ctx.handle("settings.get", async () => {
    const value = await readJson(settingsFile, null);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  });
  ctx.handle("settings.set", async (input) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid settings payload.");
    const clean = {};
    for (const [key, value] of Object.entries(input)) {
      if (!/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(key)) continue;
      if (["string", "number", "boolean"].includes(typeof value)) {
        clean[key] = typeof value === "string" ? value.slice(0, 400) : value;
      }
    }
    const body = JSON.stringify(clean, null, 2) + "\n";
    if (Buffer.byteLength(body) > 16_384) throw new Error("Settings payload is too large.");
    await atomicWrite(settingsFile, Buffer.from(body, "utf8"));
    return { ok: true };
  });

  // The Fish Audio key stays in the backend: it is written with 0600
  // permissions and is never returned to the renderer, only a short hint.
  const fishFile = path.join(dataDir, "fish.json");
  const readFishKey = async () => {
    const saved = await readJson(fishFile, null);
    if (saved && typeof saved.apiKey === "string" && saved.apiKey) return { key: saved.apiKey, source: "saved" };
    if (process.env.FISH_API_KEY) return { key: process.env.FISH_API_KEY.trim(), source: "env" };
    return { key: "", source: null };
  };
  ctx.handle("fish.status", async () => {
    const { key, source } = await readFishKey();
    return { hasKey: Boolean(key), source, hint: key ? `…${key.slice(-4)}` : "" };
  });
  ctx.handle("fish.setKey", async (input) => {
    const key = String(input && input.apiKey ? input.apiKey : "").trim();
    if (!key) throw new Error("Paste a Fish Audio API key first.");
    if (key.length > 256 || /\s/u.test(key)) throw new Error("That does not look like a Fish Audio API key.");
    const temp = `${fishFile}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await fsp.writeFile(temp, JSON.stringify({ version: 1, apiKey: key }) + "\n", { mode: 0o600 });
    await fsp.rename(temp, fishFile);
    await fsp.chmod(fishFile, 0o600).catch(() => {});
    return { ok: true, hasKey: true, source: "saved", hint: `…${key.slice(-4)}` };
  });
  ctx.handle("fish.clearKey", async () => {
    await fsp.rm(fishFile, { force: true });
    return { ok: true };
  });
  ctx.handle("fish.voices", async (input) => {
    abortIfNeeded(ctx.signal);
    const query = String(input && input.query ? input.query : "").trim().slice(0, 100);
    const page = Math.max(1, Math.min(50, Math.floor(Number(input && input.page) || 1)));
    const { key } = await readFishKey();
    const data = await fishGet("/model", key, {
      title: query || "teto",
      page_size: 20,
      page_number: page,
      sort_by: "task_count",
    });
    const items = Array.isArray(data && data.items) ? data.items : [];
    return {
      total: Number(data && data.total) || 0,
      items: items.filter((item) => item && item.type === "tts" && item.state === "trained").map(fishVoiceSummary),
    };
  });
  ctx.handle("fish.voice", async (input) => {
    abortIfNeeded(ctx.signal);
    const id = fishVoiceId(input && input.voiceId);
    const { key } = await readFishKey();
    return fishVoiceSummary(await fishGet(`/model/${id}`, key));
  });

  const readVoices = async () => {
    const value = await readJson(voicesFile, { version: 1, characters: {} });
    if (!value || value.version !== 1 || typeof value.characters !== "object" || value.characters === null) {
      throw new Error("Unsupported voices.json format.");
    }
    return value;
  };
  const writeVoices = async (value) => {
    await atomicWrite(voicesFile, Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8"));
  };

  ctx.handle("engines", async (input) => {
    abortIfNeeded(ctx.signal);
    const result = {
      edge: { reachable: true, voices: [...EDGE_VOICES] },
      clone: { reachable: false, detail: "not configured" },
      rvc: { reachable: false, detail: "not configured" },
      fish: { reachable: false, detail: "no API key" },
    };
    if (input && typeof input === "object" && input.fish) {
      try {
        const { key } = await readFishKey();
        // Looking up the voice costs nothing and proves the API answers and
        // the voice ID exists. The key itself is only exercised by real TTS.
        const voice = fishVoiceSummary(await fishGet(`/model/${fishVoiceId(input.fishVoiceId)}`, key));
        result.fish = key
          ? { reachable: true, detail: `voice “${voice.title}”` }
          : { reachable: false, detail: `voice “${voice.title}” found, but no API key saved` };
      } catch (error) {
        result.fish = { reachable: false, detail: error instanceof Error ? error.message : "unreachable" };
      }
    }
    const cloneUrl = input && typeof input === "object" ? input.cloneUrl : undefined;
    if (cloneUrl) {
      try {
        const base = loopbackUrl(cloneUrl);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        try {
          await fetch(base, { signal: controller.signal, redirect: "manual" });
          result.clone = { reachable: true, detail: "reachable" };
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        result.clone = { reachable: false, detail: error instanceof Error ? error.message : "unreachable" };
      }
    }
    const rvcUrl = input && typeof input === "object" ? input.rvcUrl : undefined;
    if (rvcUrl) {
      try {
        const base = loopbackUrl(rvcUrl);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        try {
          const response = await fetch(new URL("/health", base), { signal: controller.signal });
          result.rvc = response.ok
            ? { reachable: true, detail: "reachable" }
            : { reachable: false, detail: `HTTP ${response.status}` };
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        result.rvc = { reachable: false, detail: error instanceof Error ? error.message : "unreachable" };
      }
    }
    return result;
  });

  ctx.handle("voiceConfig.list", async () => {
    abortIfNeeded(ctx.signal);
    const voices = await readVoices();
    const result = {};
    for (const [id, value] of Object.entries(voices.characters)) {
      result[id] = {
        promptText: value.promptText ?? "",
        promptLang: value.promptLang ?? "ja",
        refName: value.refName ?? null,
        hasRef: Boolean(value.refAudioPath && fs.existsSync(value.refAudioPath)),
      };
    }
    return result;
  });

  ctx.handle("voiceConfig.set", async (input) => {
    abortIfNeeded(ctx.signal);
    const id = characterId(input && input.characterId);
    const promptText = String(input.promptText ?? "").slice(0, 800);
    const promptLang = String(input.promptLang ?? "ja");
    if (!["ja", "en", "zh", "ko"].includes(promptLang)) throw new Error("Unsupported prompt language.");
    const voices = await readVoices();
    const existing = voices.characters[id] ?? {};
    voices.characters[id] = { ...existing, promptText, promptLang };
    await writeVoices(voices);
    return { ok: true };
  });

  ctx.handle("voiceRef.save", async (input) => {
    abortIfNeeded(ctx.signal);
    const id = characterId(input && input.characterId);
    const bytes = Buffer.from(normalizeBase64(input && input.dataBase64), "base64");
    if (!bytes.length) throw new Error("The reference audio is empty.");
    if (bytes.length > MAX_REF_BYTES) throw new Error("Reference audio is larger than 25 MB.");
    const kind = audioKind(bytes);
    if (!kind) throw new Error("Reference audio must be WAV, MP3, FLAC, OGG or M4A.");
    const file = path.join(voicesDir, `${id}.${kind}`);
    if (!inside(voicesDir, file)) throw new Error("Invalid reference path.");
    await atomicWrite(file, bytes);

    const voices = await readVoices();
    const previous = voices.characters[id] ?? {};
    if (previous.refAudioPath && previous.refAudioPath !== file && inside(voicesDir, previous.refAudioPath)) {
      await fsp.rm(previous.refAudioPath, { force: true }).catch(() => {});
    }
    voices.characters[id] = {
      ...previous,
      refAudioPath: file,
      refName: String((input && input.filename) || path.basename(file)).slice(0, 200),
      refBytes: bytes.length,
      refKind: kind,
    };
    await writeVoices(voices);
    return { ok: true, refName: voices.characters[id].refName, refKind: kind, refBytes: bytes.length };
  });

  ctx.handle("voiceRef.clear", async (input) => {
    abortIfNeeded(ctx.signal);
    const id = characterId(input && input.characterId);
    const voices = await readVoices();
    const existing = voices.characters[id];
    if (existing) {
      if (existing.refAudioPath && inside(voicesDir, existing.refAudioPath)) {
        await fsp.rm(existing.refAudioPath, { force: true }).catch(() => {});
      }
      delete existing.refAudioPath;
      delete existing.refName;
      delete existing.refBytes;
      delete existing.refKind;
      await writeVoices(voices);
    }
    return { ok: true };
  });

  ctx.handle("tts", async (input) => {
    abortIfNeeded(ctx.signal);
    if (!input || typeof input !== "object") throw new Error("Invalid TTS request.");
    const text = cleanText(input.text);
    if (!text) throw new Error("Text is required.");
    const id = characterId(input.characterId);
    const engine = ["clone", "rvc", "fish"].includes(input.engine) ? input.engine : "edge";
    const fishModelId = engine === "fish" ? fishModel(input.fishModel) : null;
    const fishVoice = engine === "fish" ? fishVoiceId(input.fishVoiceId) : null;
    const rvcUrl = String(input.rvcUrl || "http://127.0.0.1:5052");
    const edgeVoice = EDGE_VOICES.has(String(input.edgeVoice)) ? String(input.edgeVoice) : "en-US-AvaNeural";
    const rate = Number.isFinite(input.rate) ? Math.max(-50, Math.min(50, Math.round(input.rate))) : 0;
    const pitch = Number.isFinite(input.pitch) ? Math.max(-50, Math.min(50, Math.round(input.pitch))) : 0;
    const speed = Number.isFinite(input.speed) ? Math.max(0.5, Math.min(2, Number(input.speed))) : 1;
    const strict = input.strict === true;

    let cloneConfig = null;
    if (engine === "clone") {
      const voices = await readVoices();
      cloneConfig = voices.characters[id];
      if (!cloneConfig || !cloneConfig.refAudioPath || !fs.existsSync(cloneConfig.refAudioPath)) {
        throw new Error("No voice reference is installed for this character.");
      }
    }

    const cacheKey = crypto.createHash("sha256").update(JSON.stringify({
      engine,
      edgeVoice,
      rate,
      pitch,
      speed,
      text,
      ref: cloneConfig ? `${cloneConfig.refAudioPath}:${cloneConfig.promptText}:${cloneConfig.promptLang}:${(() => { try { return fs.statSync(cloneConfig.refAudioPath).mtimeMs; } catch { return 0; } })()}` : null,
      rvc: engine === "rvc" ? rvcUrl : null,
      fish: engine === "fish" ? `${fishModelId}:${fishVoice}` : null,
    })).digest("hex");
    const cachedFile = path.join(cacheDir, `${cacheKey}.audio`);
    const metaFile = path.join(cacheDir, `${cacheKey}.json`);
    try {
      const audio = await fsp.readFile(cachedFile);
      const meta = await readJson(metaFile, null);
      // Never serve a fallback (for example Edge) from an RVC cache entry: the
      // learner would keep the wrong voice even after the RVC server returns.
      if (audio.length && meta && meta.mime && meta.engine === engine) {
        return { audioBase64: audio.toString("base64"), mime: meta.mime, engine: meta.engine, cached: true, voice: meta.voice || edgeVoice };
      }
    } catch { /* cache miss */ }

    let result;
    let fallbackReason;
    if (engine === "clone") {
      try {
        result = await cloneTts({
          text,
          cloneUrl: input.cloneUrl,
          refAudioPath: cloneConfig.refAudioPath,
          promptText: cloneConfig.promptText,
          promptLang: cloneConfig.promptLang,
          speed,
        });
      } catch (error) {
        if (strict) throw error;
        fallbackReason = error instanceof Error ? error.message : "GPT-SoVITS failed";
        result = await edgeTts(text, edgeVoice, rate, pitch);
      }
    } else if (engine === "fish") {
      try {
        const { key } = await readFishKey();
        result = await fishTts({ text, apiKey: key, model: fishModelId, voiceId: fishVoice, speed, signal: ctx.signal });
      } catch (error) {
        if (strict) throw error;
        fallbackReason = error instanceof Error ? error.message : "Fish Audio failed";
        result = await edgeTts(text, edgeVoice, rate, pitch);
      }
    } else if (engine === "rvc") {
      let baseAudio = null;
      try {
        baseAudio = await edgeTts(text, edgeVoice, rate, pitch);
        const wav = await mp3ToWav(baseAudio.audio);
        const audio = await rvcConvert(wav, rvcUrl);
        result = { audio, mime: "audio/wav", engine: "rvc" };
      } catch (error) {
        if (strict) throw error;
        fallbackReason = error instanceof Error ? error.message : "RVC failed";
        result = baseAudio ?? await edgeTts(text, edgeVoice, rate, pitch);
      }
    } else {
      result = await edgeTts(text, edgeVoice, rate, pitch);
    }

    abortIfNeeded(ctx.signal);
    // Cache only the requested engine's own output. A fallback is returned to
    // the caller (so reading still works) but is not persisted under the
    // primary key, so the next sentence retries the real voice.
    if (!fallbackReason) {
      await atomicWrite(cachedFile, result.audio);
      await atomicWrite(metaFile, Buffer.from(JSON.stringify({
        mime: result.mime,
        engine: result.engine,
        voice: result.engine === "edge" ? edgeVoice : result.engine === "rvc" ? "rvc" : result.engine === "fish" ? `fish:${fishVoice}` : id,
        createdAt: new Date().toISOString(),
      }), "utf8"));
      void pruneCache(cacheDir);
    }

    return {
      audioBase64: result.audio.toString("base64"),
      mime: result.mime,
      engine: result.engine,
      cached: false,
      voice: result.engine === "edge" ? edgeVoice : result.engine === "rvc" ? "rvc" : result.engine === "fish" ? `fish:${fishVoice}` : id,
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  });

  return async () => {
    // Nothing global to stop; requests are bounded and owned by the host.
  };
};
