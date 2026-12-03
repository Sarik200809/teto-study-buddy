# Teto mode

The default character is now **Kasane Teto**, with a real VRM model and a Teto RVC voice reading English lesson text.

## What is included

- **Visual:** `src/assets/teto/kasane-teto/teto.vrm` — Kasane Teto Voicepeak v1.0 by **Fahmi4869**, licensed **CC-BY-SA 4.0**. Credit is required. Do not use the model to train AI or for NFTs, per the model's rules.
- **Voice for reading:** Teto RVC v2 by **SinsuSquid**, trained on the official 2024 Teto voicebank. The model is not shipped in `dist/`; it lives in `.voice/teto-model/` and is loaded by the local RVC server.
- **Voicebank for reactions:** the official **Teto English UTAU bank** is downloaded separately from kasaneteto.jp. It is not bundled here, and the simple text renderer was not intelligible enough for full narration. Reactions are still a separate step.
- **Built-in expressions:** `aa`, `ih`, `ou`, `ee`, `oh`, `blink`, `happy`, `sad`, `angry`, and others. Both the reader and the tiny corner chibi drive `aa` for lip-sync.
- **Chibi and levels:** the corner Teto is a live VRM head; click to pause/resume, drag to move, double-click for the full reader. Completed sentences earn local XP and levels (MEE6-style curve); progress is stored in the LearnHarness profile.

## Start the Teto voice server

The reader needs the local RVC server on `http://127.0.0.1:5052`:

```sh
cd /path/to/teto-study-buddy
./scripts/start-teto.sh
```

Wait for:

```json
{"ok": true, "model": "KasaneTeto.pth", "method": "pm", ...}
```

Then open LearnHarness and choose **Kasane Teto**. New prompts, including probe prompts, start reading automatically; you can also scroll to a paragraph and press **Read with Teto**. Inline reading highlights the complete rendered block(s) for the spoken sentence; click another paragraph to jump there. Double-click the chibi for the 3D reader, which should show:

- `3D VRM`
- `Cloned voice · RVC`
- `Reading aloud`

On this CPU-only machine, a sentence takes roughly 1.5–2× its spoken duration to convert. The reader prefetches, but long lessons can still leave gaps. A CUDA/ROCm machine is much faster.

## Sample


## Switching back

Use **Character** to select another character, or **Voice → Engine → English neural TTS** for the fast fallback. The Teto migration runs once per profile; after that, character/engine are ordinary settings.

## Model and voice licensing

- VRM: **Fahmi4869**, CC-BY-SA 4.0. See the README inside the model archive. Credit the model author when sharing content made with it.
- RVC model: **SinsuSquid**, Hugging Face `SinsuSquid/Kasane-Teto-UTAU-RVC-v2`; trained on the official 2024 voicebank. The model card license is `other`; treat it as personal use and do not redistribute.
- UTAU English bank: official **kasaneteto.jp** download; follow the voicebank terms.
- Teto character rights belong to their respective rights holders. This is a personal-use setup.
