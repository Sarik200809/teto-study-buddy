/** One place that turns reader settings into a backend `tts` request. */

export const FISH_DEFAULT_MODEL = "s3-pro-free";
export const FISH_DEFAULT_VOICE = "a3b3f0a9c49340bd8fa722d83c81cb08";

export const FISH_MODELS = [
  ["s3-pro-free", "S3 Pro · free (fair use)"],
  ["s3-pro", "S3 Pro · paid ($15 / M bytes)"],
  ["s2.1-pro", "S2.1 Pro · paid, legacy"],
  ["drama-3", "Drama 3 · paid, expressive"],
];

/** Engines grouped by where the voice runs; the UI only shows one group. */
export const ENGINES = {
  cloud: [
    ["fish", "Fish Audio · Teto voice"],
    ["edge", "Microsoft Edge · English voices"],
  ],
  local: [
    ["rvc", "RVC · Teto voice model"],
    ["clone", "GPT-SoVITS · clone from a clip"],
  ],
};

export const EDGE_VOICES = [
  ["en-US-AvaNeural", "Ava · warm and natural"],
  ["en-US-EmmaNeural", "Emma · young and lively"],
  ["en-US-MichelleNeural", "Michelle · soft and gentle"],
  ["en-US-AnaNeural", "Ana · bright and childlike"],
  ["en-US-AriaNeural", "Aria · soft and warm"],
  ["en-US-JennyNeural", "Jenny · clear and friendly"],
  ["en-GB-MaisieNeural", "Maisie · British, playful"],
  ["en-GB-SoniaNeural", "Sonia · British, gentle"],
  ["en-AU-NatashaNeural", "Natasha · Australian"],
  ["ja-JP-NanamiNeural", "Nanami · Japanese accent, English text"],
];

export function voiceSource(engine) {
  return engine === "rvc" || engine === "clone" ? "local" : "cloud";
}

/** Engine to use after switching source: the last one picked there. */
export function engineForSource(settings, source) {
  const remembered = source === "local" ? settings.localEngine : settings.cloudEngine;
  return ENGINES[source].some(([id]) => id === remembered) ? remembered : ENGINES[source][0][0];
}

/** Set the engine and remember it for its source. */
export function setEngine(settings, engine) {
  settings.engine = engine;
  if (voiceSource(engine) === "local") settings.localEngine = engine;
  else settings.cloudEngine = engine;
}

/** Effective engine: GPT-SoVITS needs a saved reference clip. */
export function engineMode(settings, voiceState) {
  if (settings.engine === "clone") return voiceState?.hasRef ? "clone" : "edge";
  if (settings.engine === "rvc" || settings.engine === "fish") return settings.engine;
  return "edge";
}

export function engineLabel(settings, voiceState) {
  const mode = engineMode(settings, voiceState);
  return mode === "fish" ? "Fish Audio"
    : mode === "rvc" ? "Cloned voice · RVC"
      : mode === "clone" ? "Cloned voice"
        : "English TTS";
}

export function ttsRequest(settings, voiceState, text, { strict = false, engine } = {}) {
  const speed = Number(settings.speed) || 1;
  const mode = engine || engineMode(settings, voiceState);
  return {
    text,
    characterId: settings.characterId,
    engine: mode,
    edgeVoice: settings.edgeVoice,
    rate: Math.round((speed - 1) * 100),
    pitch: 0,
    speed,
    cloneUrl: settings.cloneUrl,
    rvcUrl: settings.rvcUrl,
    fishModel: settings.fishModel || FISH_DEFAULT_MODEL,
    fishVoiceId: settings.fishVoiceId || FISH_DEFAULT_VOICE,
    strict: strict || mode === "edge",
  };
}

/** Narrator buffer-cache key: everything that changes the audio. */
export function ttsCacheKey(settings, voiceState, text) {
  return [
    settings.characterId, Number(settings.speed) || 1, engineMode(settings, voiceState), settings.edgeVoice,
    settings.rvcUrl, settings.fishModel, settings.fishVoiceId, voiceState?.hasRef ? "ref" : "noref", text,
  ].join("|");
}
