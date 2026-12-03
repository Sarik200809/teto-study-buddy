# Teto Study Buddy

A standalone, personal-use [LearnHarness](https://learnharness.ai) companion for **Kasane Teto**.

Teto sits beside the lesson in a real VRM model, reads the current teaching/practice material aloud in English through a local RVC voice, and highlights each sentence as it is spoken.

## What this is

- **Character:** Kasane Teto Voicepeak v1.0 VRM, loaded with three-vrm. Humanoid rig, MToon materials, expressions, blink, and `aa` lip-sync.
- **Voice:** [Fish Audio](https://fish.audio) cloud TTS with a community Teto voice (default, free `s3-pro-free` model), or the local Teto RVC v2 model over Edge English TTS.
- **Reader:** latest explanation or whole lesson, complete block-aware sentence highlighting, prefetch, pause/resume, speed control, click-any-paragraph jumping, and automatic reading of every new prompt (teaching, practice and probe phases).
- **Chibi:** a small always-on Teto head in the corner. It lip-syncs with the voice, can be dragged anywhere, pauses/resumes when clicked, and opens the full reader on double-click.
- **Progression:** local reading XP, levels and titles using the [MEE6-style curve](https://github.com/Mee6/Mee6-documentation/blob/master/docs/levels_xp.md), with a daily streak bonus. Everything is stored in the LearnHarness profile; no model calls or network.
- **No Uma catalog, no Uma assets, no Special Week demo.** This project is Teto-only. The old Uma project is left untouched in `../uma-study-buddy`.

## Install

The plugin is installed at:

```text
~/.config/LearnHarness/data/plugins/teto-study-buddy/dist
```

To build and install it yourself:

```sh
cd teto-study-buddy
npm install --cache ./.npm-cache
npm run build
node scripts/install-local.mjs "$HOME/.config/LearnHarness/data/plugins"
```

Then enable **Teto Study Buddy** in **Settings → Community plugins** and restart LearnHarness.

> The old `uma-study-buddy` plugin should be disabled so two reader actions do not appear. Its project folder is untouched.

## Fish Audio voice (default)

1. Create an API key at <https://fish.audio/app/api-keys>.
2. In LearnHarness open **Settings → Teto Study Buddy → Voice setup**, paste the key under **Fish Audio** and press **Save key**.
   The key is stored only in the plugin's data folder (`data/fish.json`, mode 600) and is never sent back to the page. A `FISH_API_KEY` environment variable also works.
3. Pick a voice with **Search voices** (default: `a3b3f0a9c49340bd8fa722d83c81cb08`, "teto", English) and press **Test voice**.

Notes, from the [Fish Audio docs](https://docs.fish.audio):

- The model is sent in the `model` header. Only `s3-pro-free`, `s3-pro`, `s2.1-pro` and `drama-3` are allowed, because Fish quietly bills an unknown header as `s2.1-pro`. `s3-pro-free` is $0 under fair-use limits; the others cost API credit.
- S3 Pro reads `[text]` as a delivery direction and skips it, so square brackets in lessons are sent as parentheses.
- 429 and 5xx are retried twice with backoff; at most 3 requests run at once (pay-as-you-go allows 5). Any other failure falls back to Edge for that sentence and is not cached.

## Start the local RVC voice (optional)

The RVC voice runs as a supervised user service:

```sh
systemctl --user enable --now teto-rvc.service
```

Check it with:

```sh
curl http://127.0.0.1:5052/health
```

The service warms the model at startup, so the first real sentence is not paying the lazy HuBERT load. Manual startup is still available with `./scripts/start-teto.sh`, but do not run it while the service owns port 5052.

Then open a teaching/practice session. Teto reads every new prompt automatically, including probe prompts, and highlights the corresponding rendered block(s) as she speaks. You can still press **Read with Teto** to (re)start manually. You should see the small chibi in the corner with her level badge, plus:

- `Cloned voice · RVC`
- `Reading aloud`

Double-click the chibi for the large reader with the 3D VRM stage (`3D VRM`).

If the server is not running, the plugin falls back to Edge TTS.

On this CPU-only machine, a typical sentence takes roughly 10–16 seconds to synthesize (about 1.3–2× its spoken duration), and the first sentence after clicking is usually 10–20 seconds. The reader prefetches the next three sentences and caches repeats, so normal lessons stay continuous; long sentences and heavy CPU load can still leave gaps.

## Voice notes

- The RVC model and the official Teto English UTAU bank are downloaded locally, not bundled.
- The UTAU bank is **not** a text-to-speech engine. It is not bundled; the simple phoneme renderer was not intelligible enough for full narration. Reactions remain a later step. For reading, use RVC.

See [docs/TETO.md](docs/TETO.md) for model/voice details and licensing.

## Controls

- **Read with Teto** in the teaching/practice top bar, or `Ctrl/Cmd+Shift+U`.
- **Question prompts:** when a question/recall card appears (including one opened from the dock), Teto reads the prompt itself and not your answer, verdict or thinking. This also applies to **Read with Teto**.
- **Automatic reading:** new prompts — including probe prompts — start on their own after the turn settles. Turn off **Read each new prompt automatically (including probes)** in settings to disable this.
- **Start position:** scroll so the paragraph you want is at the top of the lesson, then press **Read with Teto**. While she is reading, click any paragraph to jump there and continue from it.
- **Chibi:** drag to move; click to pause/resume; double-click for the full reader.
- Inline reading highlights the spoken sentence (including headings and display equations) in the lesson. Turn off **Read inline in the lesson** in settings to open the full reader on **Read with Teto** instead.
- **XP / levels:** each completed sentence earns a few XP, finishing a passage earns a bonus, and the first read of the day pays a streak bonus. The badge under the chibi shows level and progress.
- **Latest explanation** / **whole lesson** toggle, sentence jumping, play/pause, previous/next, stop and speed live in the full reader.
- **Character** opens model/clip import; **Voice** switches between Fish Audio, Edge, RVC, and GPT-SoVITS, and holds the Fish Audio key and voice search; **Cheer me on** uses reaction clips when installed.

## Project layout

```text
manifest.json            plugin identity (teto-study-buddy)
src/main.js              activation, action, chibi wiring, settings
src/floating-head.js     draggable VRM chibi (fallback head crop)
src/inline-reader.js     complete, multi-range lesson highlighting
src/reader/progress.js   local XP, levels, titles and streaks
src/backend.cjs          Edge/RVC/GPT-SoVITS TTS + cache
src/reader/              reader, narration, stage adapters, dialogs
src/stage3d.js           three.js GLTF/VRM/MMD stage bundle
src/assets/teto/         Teto catalog, VRM, icon
scripts/rvc_server.py    localhost RVC conversion server
scripts/start-teto.sh    starts the Teto voice server
docs/TETO.md             Teto assets, setup, licensing
```

## Licence / credits

Plugin code is MIT. The Teto VRM is **CC-BY-SA 4.0 by Fahmi4869** and is included with attribution; do not use it to train AI or for NFTs. The RVC model, UTAU bank, and any game assets are not included in `dist/` and are for personal use only. See [THIRD-PARTY.md](THIRD-PARTY.md).
