/** Voice setup, character asset import and the 3D preview dialog. */

import {
  deleteAsset, formatBytes, putAsset,
} from "./assets.js";
import {
  EDGE_VOICES, ENGINES, FISH_DEFAULT_VOICE, FISH_MODELS, engineForSource, setEngine, ttsRequest, voiceSource,
} from "./tts-request.js";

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

export function openVoiceDialog(app, { onClosed } = {}) {
  const ctx = app.ctx;
  let handle;
  let notified = false;
  const notifyClosed = () => {
    if (notified) return;
    notified = true;
    try { onClosed?.(); } catch { /* ignore */ }
  };
  const content = (container, signal) => {
    container.append(el("h2", "teto-dialog__title", "Voice"));
    container.append(el("p", "teto-dialog__lead", "Choose where Teto's voice comes from. Only the settings for that choice are shown."));

    const panels = [];
    const panel = (engines, ...children) => {
      const node = el("div", "teto-panel teto-dialog__panel");
      node.dataset.for = engines;
      node.append(...children);
      panels.push(node);
      return node;
    };

    /* --------------------------------------------------- source + engine */
    const sourceRow = el("div", "teto-source");
    sourceRow.setAttribute("role", "radiogroup");
    sourceRow.setAttribute("aria-label", "Where the voice runs");
    const sourceButtons = [
      ["cloud", "Cloud", "Fish Audio or Microsoft Edge. Needs internet."],
      ["local", "Local", "RVC or GPT-SoVITS on this computer."],
    ].map(([id, title, text]) => {
      const option = button("", "teto-source__option");
      option.setAttribute("role", "radio");
      option.dataset.source = id;
      option.append(el("strong", "", title), el("span", "", text));
      option.addEventListener("click", () => {
        setEngine(app.settings, engineForSource(app.settings, id));
        void app.saveSettings();
        app.narrator.clearCache();
        refresh();
      });
      sourceRow.append(option);
      return option;
    });
    container.append(sourceRow);

    const engine = el("select", "teto-input");
    engine.addEventListener("change", () => {
      setEngine(app.settings, engine.value);
      void app.saveSettings();
      app.narrator.clearCache();
      refresh();
    });
    container.append(field("Engine", engine));

    /* ------------------------------------------------------ Fish Audio */
    const fishKeyStatus = statusLine("Checking for a saved API key…");
    const fishKey = el("input", "teto-input");
    fishKey.type = "password";
    fishKey.autocomplete = "off";
    fishKey.spellcheck = false;
    fishKey.placeholder = "Paste your API key (fish.audio → API keys)";
    const keyRow = el("div", "teto-inline-row");
    const saveKey = button("Save key", "teto-btn");
    const clearKey = button("Remove", "teto-btn teto-btn--ghost");
    keyRow.append(fishKey, saveKey, clearKey);
    const keyField = field("API key", keyRow, "Kept only in this plugin's data folder (file mode 600) and sent only to api.fish.audio.");

    const showFishStatus = (state) => {
      fishKeyStatus.textContent = state?.hasKey
        ? `Key saved (${state.hint})${state.source === "env" ? " from FISH_API_KEY" : ""}.`
        : "No API key yet. Until you add one, Teto reads with the Edge voice.";
      clearKey.hidden = !(state?.hasKey && state.source === "saved");
    };
    const loadFishStatus = () => ctx.call("fish.status").then(showFishStatus).catch((error) => {
      fishKeyStatus.textContent = error instanceof Error ? error.message : "Could not read the key status.";
    });
    saveKey.addEventListener("click", async () => {
      saveKey.disabled = true;
      try {
        const state = await ctx.call("fish.setKey", { apiKey: fishKey.value });
        fishKey.value = "";
        app.narrator.clearCache();
        showFishStatus(state);
      } catch (error) {
        fishKeyStatus.textContent = error instanceof Error ? error.message : "Could not save the key.";
      } finally {
        saveKey.disabled = false;
      }
    });
    clearKey.addEventListener("click", async () => {
      await ctx.call("fish.clearKey");
      app.narrator.clearCache();
      await loadFishStatus();
    });

    const fishModel = select(FISH_MODELS, app.settings.fishModel);
    fishModel.addEventListener("change", () => {
      app.settings.fishModel = fishModel.value;
      void app.saveSettings();
    });

    const fishVoice = el("input", "teto-input");
    fishVoice.spellcheck = false;
    fishVoice.maxLength = 32;
    fishVoice.placeholder = FISH_DEFAULT_VOICE;
    const fishVoiceStatus = statusLine();
    const setFishVoice = (id, title = "") => {
      const value = String(id || "").trim().toLowerCase();
      if (value && !/^[a-f0-9]{32}$/.test(value)) {
        fishVoiceStatus.textContent = "Voice IDs are 32 hex characters, the end of a fish.audio voice URL.";
        return;
      }
      app.settings.fishVoiceId = value || FISH_DEFAULT_VOICE;
      fishVoice.value = app.settings.fishVoiceId;
      void app.saveSettings();
      app.narrator.clearCache();
      fishVoiceStatus.textContent = title ? `Using “${title}”.` : "Voice saved.";
    };
    fishVoice.addEventListener("change", () => setFishVoice(fishVoice.value));

    const searchRow = el("div", "teto-inline-row");
    const searchInput = el("input", "teto-input");
    searchInput.type = "search";
    searchInput.value = "kasane teto";
    searchInput.placeholder = "Search the voice library";
    const searchButton = button("Search", "teto-btn");
    searchRow.append(searchInput, searchButton);
    const results = el("div", "teto-fish-results");

    const runSearch = async () => {
      searchButton.disabled = true;
      fishVoiceStatus.textContent = "Searching Fish Audio…";
      results.replaceChildren();
      try {
        const found = await ctx.call("fish.voices", { query: searchInput.value });
        fishVoiceStatus.textContent = found.items.length ? "" : "No trained voices matched.";
        for (const voice of found.items) {
          const row = el("div", "teto-fish-voice");
          const info = el("div", "teto-fish-voice__info");
          info.append(el("strong", "", voice.title || voice.id));
          const meta = [voice.languages.join(", "), `${voice.uses.toLocaleString()} uses`, voice.author && `by ${voice.author}`].filter(Boolean).join(" · ");
          info.append(el("span", "", meta));
          const use = button(voice.id === app.settings.fishVoiceId ? "In use" : "Use", "teto-btn teto-btn--small");
          use.addEventListener("click", () => {
            setFishVoice(voice.id, voice.title);
            for (const other of results.querySelectorAll("button")) other.textContent = "Use";
            use.textContent = "In use";
          });
          row.append(info, use);
          results.append(row);
        }
      } catch (error) {
        fishVoiceStatus.textContent = error instanceof Error ? error.message : "Voice search failed.";
      } finally {
        searchButton.disabled = false;
      }
    };
    searchButton.addEventListener("click", () => { void runSearch(); });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); void runSearch(); }
    });

    const fishGrid = el("div", "teto-dialog__grid teto-dialog__grid--even");
    fishGrid.append(
      field("Model", fishModel, "s3-pro-free is $0 (fair use). Paid models use your Fish credit."),
      field("Voice ID", fishVoice, "From the search below or a fish.audio voice URL."),
    );
    container.append(panel("fish",
      keyField, fishKeyStatus, fishGrid,
      field("Find a voice", searchRow), fishVoiceStatus, results,
    ));

    /* ------------------------------------------- Edge voice (edge, rvc) */
    const edgeVoice = select(EDGE_VOICES, app.settings.edgeVoice);
    edgeVoice.addEventListener("change", () => {
      app.settings.edgeVoice = edgeVoice.value;
      void app.saveSettings();
      app.narrator.clearCache();
    });
    const edgeField = field("English voice", edgeVoice);
    container.append(panel("edge rvc", edgeField));

    /* ------------------------------------------------------------ RVC */
    const rvcUrl = el("input", "teto-input");
    rvcUrl.type = "url";
    rvcUrl.addEventListener("change", () => {
      app.settings.rvcUrl = rvcUrl.value.trim();
      void app.saveSettings();
    });
    container.append(panel("rvc", field("RVC server", rvcUrl, "Start it with scripts/start-teto.sh or the teto-rvc service. Loopback URLs only.")));

    /* ------------------------------------------------------ GPT-SoVITS */
    const cloneUrl = el("input", "teto-input");
    cloneUrl.type = "url";
    cloneUrl.addEventListener("change", () => {
      app.settings.cloneUrl = cloneUrl.value.trim();
      void app.saveSettings();
    });
    const refStatus = statusLine();
    const prompt = el("textarea", "teto-input teto-textarea");
    prompt.rows = 3;
    prompt.placeholder = "Transcript of the reference clip (Japanese is fine)";
    const promptLang = select([["ja", "Japanese"], ["en", "English"], ["zh", "Chinese"], ["ko", "Korean"]], app.voiceState?.promptLang || "ja");
    const saveTranscript = async () => {
      await ctx.call("voiceConfig.set", { characterId: app.character.id, promptText: prompt.value, promptLang: promptLang.value });
      await app.refreshVoiceState();
    };
    prompt.addEventListener("change", () => { void saveTranscript().catch(() => {}); });
    promptLang.addEventListener("change", () => { void saveTranscript().catch(() => {}); });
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
        const result = await ctx.call("voiceRef.save", { characterId: app.character.id, filename: file.name, dataBase64 });
        await app.refreshVoiceState();
        refStatus.textContent = `Reference saved: ${result.refName} (${formatBytes(result.refBytes)})`;
      } catch (error) {
        refStatus.textContent = error instanceof Error ? error.message : "Could not save the reference.";
      }
    });
    const clearRef = button("Clear reference", "teto-btn teto-btn--danger teto-btn--small");
    clearRef.addEventListener("click", async () => {
      await ctx.call("voiceRef.clear", { characterId: app.character.id });
      await app.refreshVoiceState();
      app.narrator.clearCache();
      refStatus.textContent = "Reference cleared.";
    });
    const promptWrap = el("div", "teto-dialog__grid");
    promptWrap.append(
      field("Reference transcript", prompt, "The words spoken in the clip. Empty is allowed but lowers quality."),
      field("Transcript language", promptLang),
    );
    container.append(panel("clone",
      field("GPT-SoVITS server", cloneUrl, "Run api_v2.py locally. Loopback URLs only."),
      field("Reference clip", refInput, "WAV or MP3, 5–10 seconds, one clean line, no music."),
      refStatus, promptWrap, clearRef,
    ));

    /* --------------------------------------------------------- actions */
    const status = statusLine();
    const actions = el("div", "teto-dialog__actions");
    const testButton = button("Test voice", "teto-btn teto-btn--primary");
    testButton.addEventListener("click", async () => {
      testButton.disabled = true;
      status.textContent = "Synthesizing…";
      try {
        if (app.settings.engine === "clone") await saveTranscript();
        const result = await ctx.call("tts", ttsRequest(
          { ...app.settings, characterId: app.character.id },
          app.voiceState,
          `Hello! I'm ${app.character.name}. Let's study together.`,
          { strict: true, engine: app.settings.engine },
        ));
        const buffer = await app.audio.decodeBase64(result.audioBase64);
        app.audio.stop();
        app.audio.play(buffer);
        const name = { fish: "Fish Audio", rvc: "RVC", clone: "GPT-SoVITS", edge: "Edge" }[result.engine] || result.engine;
        status.textContent = `Playing the ${name} voice${result.cached ? " (cached)" : ""}.`;
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "Voice test failed.";
      } finally {
        testButton.disabled = false;
      }
    });
    const checkButton = button("Check connection", "teto-btn");
    checkButton.addEventListener("click", async () => {
      checkButton.disabled = true;
      status.textContent = "Checking…";
      const current = app.settings.engine;
      try {
        const result = await ctx.call("engines", {
          fish: current === "fish",
          fishVoiceId: app.settings.fishVoiceId,
          rvcUrl: current === "rvc" ? rvcUrl.value.trim() : undefined,
          cloneUrl: current === "clone" ? cloneUrl.value.trim() : undefined,
        });
        const entry = current === "fish" ? result.fish : current === "rvc" ? result.rvc : current === "clone" ? result.clone : result.edge;
        status.textContent = entry?.reachable
          ? `Ready${entry.detail && entry.detail !== "reachable" ? `: ${entry.detail}` : "."}`
          : `Not ready: ${entry?.detail || "unreachable"}`;
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "Check failed.";
      } finally {
        checkButton.disabled = false;
      }
    });
    const closeButton = button("Close", "teto-btn teto-btn--ghost");
    closeButton.addEventListener("click", () => handle?.dispose());
    actions.append(testButton, checkButton, closeButton);
    container.append(actions, status);

    function refresh() {
      const current = app.settings.engine;
      const source = voiceSource(current);
      for (const option of sourceButtons) {
        const on = option.dataset.source === source;
        option.classList.toggle("is-active", on);
        option.setAttribute("aria-checked", String(on));
      }
      engine.replaceChildren();
      for (const [id, label] of ENGINES[source]) {
        const option = el("option", "", label);
        option.value = id;
        engine.append(option);
      }
      engine.value = current;
      for (const node of panels) node.hidden = !node.dataset.for.split(" ").includes(current);
      edgeField.querySelector(".teto-field__label").textContent = current === "rvc" ? "Base voice (RVC turns it into Teto)" : "English voice";
      checkButton.hidden = current === "edge";
      fishModel.value = app.settings.fishModel;
      fishVoice.value = app.settings.fishVoiceId || FISH_DEFAULT_VOICE;
      edgeVoice.value = app.settings.edgeVoice;
      rvcUrl.value = app.settings.rvcUrl || "http://127.0.0.1:5052";
      cloneUrl.value = app.settings.cloneUrl || "http://127.0.0.1:9880";
      prompt.value = app.voiceState?.promptText || "";
      promptLang.value = app.voiceState?.promptLang || "ja";
      refStatus.textContent = app.voiceState?.hasRef
        ? `Reference: ${app.voiceState.refName || "installed"}`
        : "No reference clip installed for this character yet.";
      status.textContent = "";
      if (current === "fish") void loadFishStatus();
    }
    refresh();

    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      container.replaceChildren();
      notifyClosed();
    };
    signal.addEventListener("abort", finish, { once: true });
    return finish;
  };
  handle = ctx.ui.openDialog({ title: "Teto voice", content, onClose: notifyClosed }, { signal: app.activationSignal });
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
