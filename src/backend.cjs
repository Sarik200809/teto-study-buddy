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
    };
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
    const engine = ["clone", "rvc"].includes(input.engine) ? input.engine : "edge";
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
        voice: result.engine === "edge" ? edgeVoice : result.engine === "rvc" ? "rvc" : id,
        createdAt: new Date().toISOString(),
      }), "utf8"));
      void pruneCache(cacheDir);
    }

    return {
      audioBase64: result.audio.toString("base64"),
      mime: result.mime,
      engine: result.engine,
      cached: false,
      voice: result.engine === "edge" ? edgeVoice : result.engine === "rvc" ? "rvc" : id,
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  });

  return async () => {
    // Nothing global to stop; requests are bounded and owned by the host.
  };
};
