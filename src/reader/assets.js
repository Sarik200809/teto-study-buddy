/**
 * Character asset store (IndexedDB).
 *
 * MMD clips, glTF models, icons and reaction audio stay in the browser
 * profile. Nothing copyrighted is shipped with the plugin, and no asset is
 * uploaded to the network.
 */

import { FISH_DEFAULT_MODEL, FISH_DEFAULT_VOICE } from "./tts-request.js";

const DB_NAME = "teto-study-buddy";
const DB_VERSION = 1;
const ASSETS = "assets";
const META = "meta";

export const ASSET_KINDS = [
  "idle", "talk", "happy", "think", "icon", "mouth", "model",
  "clip:start", "clip:praise", "clip:think", "clip:end", "clip:error",
];

let dbPromise = null;
let memory = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB is unavailable in this window.")); return; }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(ASSETS)) {
        const store = db.createObjectStore(ASSETS, { keyPath: "key" });
        store.createIndex("characterId", "characterId", { unique: false });
      }
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open the asset store."));
  });
  return dbPromise;
}

function memoryStore() {
  if (!memory) memory = { assets: new Map(), meta: new Map() };
  return memory;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Asset store request failed."));
  });
}

async function withStore(name, mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, mode);
    const store = transaction.objectStore(name);
    let request;
    let value;
    try {
      request = action(store);
      if (request instanceof IDBRequest) {
        request.onsuccess = () => { value = request.result; };
        request.onerror = () => reject(request.error || new Error("Asset store request failed."));
      }
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(request instanceof IDBRequest ? value : request);
    transaction.onerror = () => reject(transaction.error || new Error("Asset store transaction failed."));
    transaction.onabort = () => reject(transaction.error || new Error("Asset store transaction aborted."));
  });
}

export function assetKey(characterId, kind, name = "") {
  return `${characterId}:${kind}:${name}`;
}

export async function putAsset(characterId, kind, blob, { name = "" } = {}) {
  if (!characterId || !kind || !(blob instanceof Blob)) throw new Error("A character, kind and file are required.");
  const record = {
    key: assetKey(characterId, kind, name),
    characterId,
    kind,
    name,
    blob,
    mime: blob.type || "application/octet-stream",
    size: blob.size,
    updatedAt: Date.now(),
  };
  try {
    await withStore(ASSETS, "readwrite", (store) => store.put(record));
  } catch (error) {
    memoryStore().assets.set(record.key, record);
    console.warn("Teto Study Buddy: IndexedDB write failed, using memory only.", error);
  }
  return record;
}

export async function getAsset(characterId, kind, name = "") {
  const key = assetKey(characterId, kind, name);
  try {
    return await withStore(ASSETS, "readonly", (store) => store.get(key));
  } catch {
    return memoryStore().assets.get(key) ?? null;
  }
}

export async function listAssets(characterId) {
  try {
    const records = await withStore(ASSETS, "readonly", (store) => store.index("characterId").getAll(characterId));
    return records.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  } catch {
    return [...memoryStore().assets.values()].filter((record) => record.characterId === characterId);
  }
}

export async function listAllAssets() {
  try { return await withStore(ASSETS, "readonly", (store) => store.getAll()); }
  catch { return [...memoryStore().assets.values()]; }
}

export async function deleteAsset(key) {
  try { await withStore(ASSETS, "readwrite", (store) => store.delete(key)); }
  catch { memoryStore().assets.delete(key); }
}

export async function clearCharacter(characterId) {
  const records = await listAssets(characterId);
  await Promise.all(records.map((record) => deleteAsset(record.key)));
}

export async function getMeta(key, fallback = null) {
  try {
    const record = await withStore(META, "readonly", (store) => store.get(key));
    return record ? record.value : fallback;
  } catch {
    return memoryStore().meta.has(key) ? memoryStore().meta.get(key) : fallback;
  }
}

export async function setMeta(key, value) {
  try { await withStore(META, "readwrite", (store) => store.put({ key, value })); }
  catch { memoryStore().meta.set(key, value); }
}

export const DEFAULT_SETTINGS = Object.freeze({
  characterId: "kasane-teto",
  engine: "fish",
  cloudEngine: "fish",
  localEngine: "rvc",
  edgeVoice: "en-US-AvaNeural",
  speed: 1,
  cloneUrl: "http://127.0.0.1:9880",
  rvcUrl: "http://127.0.0.1:5052",
  fishModel: FISH_DEFAULT_MODEL,
  fishVoiceId: FISH_DEFAULT_VOICE,
  showText: true,
  useClips: true,
  reduceMotion: false,
  mouthSync: true,
  autoScroll: true,
  use3d: true,
  showHead: true,
  inlineReader: true,
  autoRead: true,
});

/**
 * Settings are stored by the backend (stable plugin data directory). The
 * renderer origin changes on every LearnHarness launch, so IndexedDB alone
 * forgot the chosen engine/voice; it is kept as a fallback and migration path.
 */
export async function loadSettings(ctx) {
  let stored = null;
  if (ctx?.call) {
    try { stored = await ctx.call("settings.get"); } catch { /* fall back to IndexedDB */ }
  }
  if (!stored || typeof stored !== "object" || !Object.keys(stored).length) {
    const legacy = await getMeta("settings", null);
    stored = legacy && typeof legacy === "object" ? legacy : {};
    if (Object.keys(stored).length && ctx?.call) void ctx.call("settings.set", { ...DEFAULT_SETTINGS, ...stored }).catch(() => {});
  }
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(settings, ctx) {
  const value = { ...DEFAULT_SETTINGS, ...settings };
  if (ctx?.call) {
    try { await ctx.call("settings.set", value); } catch (error) { console.warn("Teto: could not save settings to the plugin data folder.", error); }
  }
  await setMeta("settings", value);
  return value;
}

export function objectUrl(blob) {
  return URL.createObjectURL(blob);
}

export function revokeObjectUrl(url) {
  if (url) URL.revokeObjectURL(url);
}

export function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
