/** Voice setup, character asset import and the 3D preview dialog. */

import {
  deleteAsset, formatBytes, putAsset,
} from "./assets.js";

const EDGE_VOICES = [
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

const ASSET_LABELS = {
  idle: "Idle loop", talk: "Talking loop", happy: "Happy loop", think: "Thinking loop",
  icon: "Icon / portrait", mouth: "Mouth sprite", model: "3D model (.glb / .vrm)",
  "clip:start": "Start clip", "clip:praise": "Praise clip", "clip:think": "Thinking clip",
  "clip:end": "Finished clip", "clip:error": "Error clip",
};

const FILE_ACCEPT = {
  idle: "video/webm,video/mp4,image/gif,image/apng,image/png,image/webp",
  talk: "video/webm,video/mp4",
  happy: "video/webm,video/mp4,image/gif,image/png",
  think: "video/webm,video/mp4,image/gif,image/png",
  icon: "image/png,image/webp,image/jpeg,image/gif",
  mouth: "image/png,image/webp",
  model: ".glb,.gltf,.vrm,model/gltf-binary,model/gltf+json",
  "clip:start": "audio/*",
  "clip:praise": "audio/*",
  "clip:think": "audio/*",
  "clip:end": "audio/*",
  "clip:error": "audio/*",
};

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label, className = "teto-btn", onClick = null) {
  const node = el("button", className, label);
  node.type = "button";
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

function field(label, control, description = "") {
  const wrap = el("label", "teto-field");
  wrap.append(el("span", "teto-field__label", label));
  wrap.append(control);
  if (description) wrap.append(el("span", "teto-field__hint", description));
  return wrap;
}

function statusLine(text = "") {
  const node = el("div", "teto-status", text);
  return node;
}

function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error("Could not read that file."));
    reader.readAsDataURL(file);
  });
}

function select(options, value) {
  const node = el("select", "teto-input");
  for (const [key, label] of options) {
    const option = el("option", "", label);
    option.value = key;
    node.append(option);
  }
  node.value = value;
  return node;
}

export function openVoiceDialog(app) {
  const ctx = app.ctx;
  let handle;
  const content = (container, signal) => {
    container.append(el("h2", "teto-dialog__title", "Voice"));
    const intro = el("p", "teto-dialog__lead", "English text can be read by a neural voice, by the local Teto RVC model, or by GPT-SoVITS zero-shot from a short reference clip.");
    container.append(intro);

    const engine = select([
      ["edge", "English neural TTS (Edge)"],
      ["rvc", "Cloned voice · RVC (local model)"],
      ["clone", "Cloned voice · GPT-SoVITS"],
    ], app.settings.engine);
    engine.addEventListener("change", () => {
      app.settings.engine = engine.value;
      void app.saveSettings();
      refresh();
    });
    container.append(field("Engine", engine));

    const edgeVoice = select(EDGE_VOICES, app.settings.edgeVoice);
    edgeVoice.addEventListener("change", () => {
      app.settings.edgeVoice = edgeVoice.value;
      void app.saveSettings();
      refresh();
    });
    container.append(field("English voice", edgeVoice, "Used when the cloned voice is unavailable, or when Engine is set to Edge."));

    const cloneUrl = el("input", "teto-input");
    cloneUrl.type = "url";
    cloneUrl.value = app.settings.cloneUrl || "http://127.0.0.1:9880";
    cloneUrl.addEventListener("change", () => {
      app.settings.cloneUrl = cloneUrl.value.trim();
      void app.saveSettings();
    });
    container.append(field("GPT-SoVITS API", cloneUrl, "Run api_v2.py locally. Loopback URLs only."));

    const rvcUrl = el("input", "teto-input");
    rvcUrl.type = "url";
    rvcUrl.value = app.settings.rvcUrl || "http://127.0.0.1:5052";
    rvcUrl.addEventListener("change", () => {
      app.settings.rvcUrl = rvcUrl.value.trim();
      void app.saveSettings();
    });
    container.append(field("RVC API", rvcUrl, "Run scripts/start-teto.sh for the Teto RVC model. No reference clip is needed."));

    const refStatus = statusLine();
    const prompt = el("textarea", "teto-input teto-textarea");
    prompt.rows = 3;
    prompt.placeholder = "Transcript of the reference clip (Japanese is fine)";
    prompt.value = app.voiceState?.promptText || "";
    const promptLang = select([["ja", "Japanese"], ["en", "English"], ["zh", "Chinese"], ["ko", "Korean"]], app.voiceState?.promptLang || "ja");
    const refInput = el("input", "teto-file");
    refInput.type = "file";
    refInput.accept = "audio/wav,audio/mpeg,audio/flac,audio/ogg,audio/mp4,audio/*";
    refInput.addEventListener("change", async () => {
      const file = refInput.files && refInput.files[0];
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) { refStatus.textContent = "Reference audio is larger than 25 MB."; return; }
      refStatus.textContent = "Saving reference…";
      try {
        const dataBase64 = await fileBase64(file);
        const result = await ctx.call("voiceRef.save", {
          characterId: app.character.id, filename: file.name, dataBase64,
        });
        await app.refreshVoiceState();
        refStatus.textContent = `Reference saved: ${result.refName} (${formatBytes(result.refBytes)})`;
        refresh();
      } catch (error) {
        refStatus.textContent = error instanceof Error ? error.message : "Could not save the reference.";
      }
    });
    container.append(field("Reference clip", refInput, "WAV or MP3, 5–10 seconds, one clean line, no music."));
    container.append(refStatus);

    const promptWrap = el("div", "teto-dialog__grid");
    promptWrap.append(field("Reference transcript", prompt, "The words actually spoken in the clip. Empty is allowed but lowers quality."));
    promptWrap.append(field("Transcript language", promptLang));
    container.append(promptWrap);

    const actions = el("div", "teto-dialog__actions");
    const saveButton = button("Save voice settings", "teto-btn teto-btn--primary");
    saveButton.addEventListener("click", async () => {
      app.settings.engine = engine.value;
      app.settings.edgeVoice = edgeVoice.value;
      app.settings.cloneUrl = cloneUrl.value.trim();
      app.settings.rvcUrl = rvcUrl.value.trim();
      await app.saveSettings();
      try {
        await ctx.call("voiceConfig.set", {
          characterId: app.character.id,
          promptText: prompt.value,
          promptLang: promptLang.value,
        });
        await app.refreshVoiceState();
        refStatus.textContent = "Voice settings saved.";
        refresh();
      } catch (error) {
        refStatus.textContent = error instanceof Error ? error.message : "Could not save voice settings.";
      }
    });
    actions.append(saveButton);

    const testButton = button("Test voice", "teto-btn");
    testButton.addEventListener("click", async () => {
      testButton.disabled = true;
      refStatus.textContent = "Synthesizing…";
      try {
        await ctx.call("voiceConfig.set", {
          characterId: app.character.id,
          promptText: prompt.value,
          promptLang: promptLang.value,
        });
        await app.refreshVoiceState();
        const result = await ctx.call("tts", {
          text: `Hello! I'm ${app.character.name}. Let's study together.`,
          characterId: app.character.id,
          engine: engine.value,
          edgeVoice: edgeVoice.value,
          rate: Math.round(((app.settings.speed || 1) - 1) * 100),
          pitch: 0,
          speed: app.settings.speed || 1,
          cloneUrl: cloneUrl.value.trim(),
          rvcUrl: rvcUrl.value.trim(),
          strict: engine.value !== "edge",
        });
        const buffer = await app.audio.decodeBase64(result.audioBase64);
        app.audio.stop();
        app.audio.play(buffer);
        refStatus.textContent = result.fallbackReason
          ? `Clone failed, used English TTS: ${result.fallbackReason}`
          : `Playing ${result.engine === "clone" ? "cloned" : "English"} voice.`;
      } catch (error) {
        refStatus.textContent = error instanceof Error ? error.message : "Voice test failed.";
      } finally {
        testButton.disabled = false;
      }
    });
    actions.append(testButton);

    const checkButton = button("Check API", "teto-btn teto-btn--ghost");
    checkButton.addEventListener("click", async () => {
      checkButton.disabled = true;
      refStatus.textContent = "Checking engines…";
      try {
        const result = await ctx.call("engines", { cloneUrl: cloneUrl.value.trim(), rvcUrl: rvcUrl.value.trim() });
        refStatus.textContent = `Edge: ${result.edge?.reachable ? "ready" : "unavailable"} · RVC: ${result.rvc?.reachable ? "reachable" : result.rvc?.detail || "unreachable"} · GPT-SoVITS: ${result.clone?.reachable ? "reachable" : result.clone?.detail || "unreachable"}`;
      } catch (error) {
        refStatus.textContent = error instanceof Error ? error.message : "Engine check failed.";
      } finally {
        checkButton.disabled = false;
      }
    });
    actions.append(checkButton);

    const clearButton = button("Clear reference", "teto-btn teto-btn--danger");
    clearButton.addEventListener("click", async () => {
      await ctx.call("voiceRef.clear", { characterId: app.character.id });
      await app.refreshVoiceState();
      app.narrator.clearCache();
      refStatus.textContent = "Reference cleared.";
      refresh();
    });
    actions.append(clearButton);

    const closeButton = button("Close", "teto-btn teto-btn--ghost");
    closeButton.addEventListener("click", () => handle?.dispose());
    actions.append(closeButton);
    container.append(actions);

    function refresh() {
      engine.value = app.settings.engine;
      const hasRef = Boolean(app.voiceState?.hasRef);
      refStatus.textContent = hasRef
        ? `Reference: ${app.voiceState.refName || "installed"}`
        : engine.value === "rvc"
          ? "RVC uses the trained local model; the reference clip below is only for GPT-SoVITS."
          : "No reference clip installed for this character yet.";
      edgeVoice.value = app.settings.edgeVoice;
      cloneUrl.value = app.settings.cloneUrl || "http://127.0.0.1:9880";
      rvcUrl.value = app.settings.rvcUrl || "http://127.0.0.1:5052";
      prompt.value = app.voiceState?.promptText || "";
      promptLang.value = app.voiceState?.promptLang || "ja";
      testButton.disabled = false;
    }
    refresh();

    signal.addEventListener("abort", () => container.replaceChildren(), { once: true });
    return () => container.replaceChildren();
  };
  handle = ctx.ui.openDialog({ title: "Teto voice", content }, { signal: app.activationSignal });
  return handle;
}

export function openAssetsDialog(app) {
  const ctx = app.ctx;
  let handle;
  const content = (container, signal) => {
    container.append(el("h2", "teto-dialog__title", `Character assets · ${app.character.name}`));
    container.append(el("p", "teto-dialog__lead", "Clips and models stay in this browser profile. Nothing is uploaded. The built-in Teto VRM already works; imported clips are optional."));

    const status = statusLine();
    const list = el("div", "teto-asset-list");
    const inputs = [];

    function refreshList() {
      list.replaceChildren();
      const records = app.pack?.records ?? [];
      if (!records.length) {
        list.append(el("p", "teto-empty", "No assets yet. Add an idle loop below, or import a folder."));
        return;
      }
      for (const record of records) {
        const row = el("div", "teto-asset-row");
        row.append(el("span", "teto-asset-row__kind", ASSET_LABELS[record.kind] || record.kind));
        row.append(el("span", "teto-asset-row__name", record.name || record.key));
        row.append(el("span", "teto-asset-row__size", formatBytes(record.size)));
        const remove = button("Remove", "teto-btn teto-btn--danger teto-btn--small", async () => {
          await deleteAsset(record.key);
          await app.reloadPack();
          refreshList();
          status.textContent = "Asset removed.";
        });
        row.append(remove);
        list.append(row);
      }
    }

    async function acceptFile(kind, file) {
      if (!file) return;
      if (file.size > 80 * 1024 * 1024) throw new Error(`${file.name} is larger than 80 MB.`);
      await putAsset(app.character.id, kind, file, { name: file.name });
      status.textContent = `Saved ${ASSET_LABELS[kind] || kind}: ${file.name}`;
    }

    const grid = el("div", "teto-asset-grid");
    for (const kind of ["idle", "talk", "happy", "icon", "mouth", "model"]) {
      const input = el("input", "teto-file");
      input.type = "file";
      input.accept = FILE_ACCEPT[kind];
      input.addEventListener("change", async () => {
        try {
          await acceptFile(kind, input.files && input.files[0]);
          await app.reloadPack();
          refreshList();
          app.refreshReader();
        } catch (error) {
          status.textContent = error instanceof Error ? error.message : "Import failed.";
        } finally {
          input.value = "";
        }
      });
      inputs.push(input);
      grid.append(field(ASSET_LABELS[kind], input, kind === "model" ? "Experimental. A plain GLB with an idle/talk clip works best." : ""));
    }
    container.append(grid);

    const clipGrid = el("div", "teto-asset-grid");
    for (const kind of ["clip:start", "clip:praise", "clip:think", "clip:end", "clip:error"]) {
      const input = el("input", "teto-file");
      input.type = "file";
      input.accept = FILE_ACCEPT[kind];
      input.multiple = true;
      input.addEventListener("change", async () => {
        try {
          for (const file of input.files || []) await acceptFile(kind, file);
          await app.reloadPack();
          refreshList();
          app.refreshReader();
        } catch (error) {
          status.textContent = error instanceof Error ? error.message : "Import failed.";
        } finally {
          input.value = "";
        }
      });
      clipGrid.append(field(ASSET_LABELS[kind], input, "Optional Japanese reaction clips. Multiple files are picked at random."));
    }
    container.append(el("h3", "teto-dialog__subtitle", "Reaction clips"));
    container.append(clipGrid);

    const folder = el("input", "teto-file");
    folder.type = "file";
    folder.webkitdirectory = true;
    folder.multiple = true;
    folder.addEventListener("change", async () => {
      const files = [...(folder.files || [])];
      let saved = 0;
      for (const file of files) {
        const lower = file.name.toLowerCase();
        const stem = lower.replace(/\.[^.]+$/, "");
        const tokens = stem.split(/[._\-\s]+/).filter(Boolean);
        const kind = ["idle", "talk", "happy", "think", "icon", "mouth", "model"]
          .find((candidate) => tokens.includes(candidate))
          ?? (tokens.some((token) => ["praise", "cheer", "good", "great"].includes(token)) ? "clip:praise"
            : tokens.includes("start") ? "clip:start"
              : tokens.includes("error") ? "clip:error"
                : tokens.includes("end") ? "clip:end" : null);
        if (!kind) continue;
        try { await acceptFile(kind, file); saved += 1; } catch { /* keep going */ }
      }
      await app.reloadPack();
      refreshList();
      app.refreshReader();
      status.textContent = saved ? `Imported ${saved} file${saved === 1 ? "" : "s"} from the folder.` : "No recognised filenames in that folder.";
      folder.value = "";
    });
    container.append(field("Import folder", folder, "Files named idle.webm, talk.webm, icon.png, praise-1.mp3, …"));

    container.append(el("h3", "teto-dialog__subtitle", "Installed assets"));
    container.append(list);
    container.append(status);

    const actions = el("div", "teto-dialog__actions");
    const preview = button("Preview here", "teto-btn");
    preview.addEventListener("click", () => {
      app.refreshReader();
      status.textContent = "The stage will refresh after you close this dialog.";
    });
    actions.append(preview);
    const close = button("Close", "teto-btn teto-btn--ghost");
    close.addEventListener("click", () => handle?.dispose());
    actions.append(close);
    container.append(actions);

    refreshList();
    signal.addEventListener("abort", () => container.replaceChildren(), { once: true });
    return () => container.replaceChildren();
  };
  handle = ctx.ui.openDialog({ title: "Teto character assets", content }, { signal: app.activationSignal });
  return handle;
}

export function open3DDialog(app) {
  const ctx = app.ctx;
  let handle;
  const content = (container, signal) => {
    container.append(el("h2", "teto-dialog__title", `3D preview · ${app.character.name}`));
    container.append(el("p", "teto-dialog__lead", "This preview loads the built-in Teto VRM, a glTF/GLB, or an MMD PMX folder with its textures and VMD motion."));

    const status = statusLine();
    const stage = el("div", "teto-3d-stage");
    stage.style.height = "420px";
    const canvas = el("canvas", "teto-3d-canvas");
    stage.append(canvas);
    container.append(stage);
    container.append(status);

    let renderer = null;
    let objectUrl = "";
    const urls = [];
    async function load(blob) {
      if (!blob) {
        status.textContent = "No 3D model installed for this character. Add a .glb in Character → 3D model.";
        return;
      }
      status.textContent = "Loading 3D model…";
      renderer?.dispose?.();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(blob);
      try {
        const module = await import(app.pluginAssetUrl("stage3d.js"));
        renderer = module.createStage3D(canvas, {
          modelUrl: objectUrl,
          onReady: (info) => {
            status.textContent = `Loaded. Animations: ${info.animations.length ? info.animations.join(", ") : "none"} · mouth morph: ${info.hasMouth ? "yes" : "no"}`;
          },
          onError: (message) => { status.textContent = message; },
        });
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "3D stage failed to load.";
      }
    }

    async function loadVrm(blob) {
      if (!blob) {
        status.textContent = "No VRM installed for this character.";
        return;
      }
      status.textContent = "Loading VRM model…";
      renderer?.dispose?.();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(blob);
      try {
        const module = await import(app.pluginAssetUrl("stage3d.js"));
        renderer = module.createVrmStage(canvas, {
          modelUrl: objectUrl,
          onReady: (info) => {
            status.textContent = `Loaded VRM. Expressions: ${(info.expressions || []).join(", ") || "none"} · mouth: ${info.hasMouth ? "yes" : "no"}`;
          },
          onError: (message) => { status.textContent = message; },
        });
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "VRM stage failed to load.";
      }
    }

    const modelInput = el("input", "teto-file");
    modelInput.type = "file";
    modelInput.accept = ".glb,.gltf,.vrm,model/gltf-binary,model/gltf+json";
    modelInput.addEventListener("change", async () => {
      const file = modelInput.files && modelInput.files[0];
      if (!file) return;
      const kind = /\.vrm$/i.test(file.name) ? "vrm" : "model";
      await putAsset(app.character.id, kind, file, { name: file.name });
      await app.reloadPack();
      status.textContent = `Saved ${file.name}.`;
      void (kind === "vrm" ? loadVrm(file) : load(file));
    });
    container.append(field("Load a GLB", modelInput));


    async function loadMmd(files) {
      const pmx = files.find((file) => /\.pmx$/i.test(file.name));
      if (!pmx) {
        status.textContent = "That folder has no .pmx file. In MMD, save the model as PMX.";
        return;
      }
      const vmd = files.find((file) => /\.vmd$/i.test(file.name));
      renderer?.dispose?.();
      for (const url of urls.splice(0)) URL.revokeObjectURL(url);
      if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = ""; }
      status.textContent = "Loading PMX model…";
      const pmxUrl = URL.createObjectURL(pmx);
      urls.push(pmxUrl);
      const vmdUrl = vmd ? URL.createObjectURL(vmd) : "";
      if (vmdUrl) urls.push(vmdUrl);
      const textureMap = {};
      for (const file of files) {
        if (/\.(pmx|vmd)$/i.test(file.name)) continue;
        const url = URL.createObjectURL(file);
        urls.push(url);
        const relative = String(file.webkitRelativePath || file.name).replace(/\\/g, "/").toLowerCase();
        textureMap[relative] = url;
        textureMap[file.name.toLowerCase()] = url;
      }
      try {
        const module = await import(app.pluginAssetUrl("stage3d.js"));
        renderer = module.createMmdStage(canvas, {
          modelUrl: pmxUrl,
          vmdUrl: vmdUrl || undefined,
          textureMap,
          onReady: (info) => {
            const morphs = (info.morphs || []).slice(0, 18).join(", ");
            status.textContent = `PMX loaded. Morphs: ${morphs || "none"} · mouth: ${info.hasMouth ? "yes" : "no"}`;
          },
          onError: (message) => { status.textContent = message; },
        });
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "PMX stage failed to load.";
      }
    }

    const mmdInput = el("input", "teto-file");
    mmdInput.type = "file";
    mmdInput.multiple = true;
    mmdInput.webkitdirectory = true;
    mmdInput.addEventListener("change", async () => {
      const files = [...(mmdInput.files || [])];
      if (!files.length) return;
      await loadMmd(files);
    });
    container.append(field("MMD PMX folder", mmdInput, "Select the folder containing the .pmx, its textures, and an idle .vmd."));

    const actions = el("div", "teto-dialog__actions");
    const talk = button("Toggle talk", "teto-btn");
    let speaking = false;
    talk.addEventListener("click", () => {
      speaking = !speaking;
      renderer?.setSpeaking?.(speaking);
      talk.textContent = speaking ? "Back to idle" : "Toggle talk";
    });
    actions.append(talk);

    let yaw = 0;
    const turn = button("Turn 180°", "teto-btn teto-btn--ghost");
    turn.addEventListener("click", () => {
      yaw += Math.PI;
      renderer?.setYaw?.(yaw);
    });
    actions.append(turn);

    const mouth = button("Test mouth", "teto-btn teto-btn--ghost");
    let mouthFrame = 0;
    let mouthStart = 0;
    mouth.addEventListener("click", () => {
      cancelAnimationFrame(mouthFrame);
      mouthStart = performance.now();
      const tick = () => {
        const t = (performance.now() - mouthStart) / 1000;
        renderer?.setMouth?.(Math.max(0, Math.sin(t * 12) * 0.6 + 0.35));
        mouthFrame = requestAnimationFrame(tick);
      };
      tick();
    });
    actions.append(mouth);

    const close = button("Close", "teto-btn teto-btn--ghost");
    close.addEventListener("click", () => handle?.dispose());
    actions.append(close);
    container.append(actions);

    const vrm = app.pack?.vrm;
    const model = app.pack?.model;
    if (vrm?.blob) void loadVrm(vrm.blob);
    else if (model?.blob) void load(model.blob);
    else status.textContent = "No 3D model installed for this character yet.";

    signal.addEventListener("abort", () => {
      cancelAnimationFrame(mouthFrame);
      renderer?.dispose?.();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      for (const url of urls.splice(0)) URL.revokeObjectURL(url);
      container.replaceChildren();
    }, { once: true });
    return () => {
      cancelAnimationFrame(mouthFrame);
      renderer?.dispose?.();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      for (const url of urls.splice(0)) URL.revokeObjectURL(url);
      container.replaceChildren();
    };
  };
  handle = ctx.ui.openDialog({ title: "Teto 3D preview", content }, { signal: app.activationSignal });
  return handle;
}

export { EDGE_VOICES, ASSET_LABELS };
