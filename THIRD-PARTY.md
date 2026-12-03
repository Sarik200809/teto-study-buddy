# Third-party notices

The plugin code is original. It depends on:

- **msedge-tts** (MIT) — Microsoft Edge Read Aloud client. Bundled into `dist/backend.cjs`.
- **three.js** (MIT) — 3D renderer, GLTFLoader, MMDLoader. Bundled into `dist/assets/stage3d.js`.
- **@pixiv/three-vrm** (MIT) — VRM loading, humanoid rig, MToon materials, expressions. Bundled into `dist/assets/stage3d.js`.
- **esbuild** (MIT) — build tool (development only).

Included character asset:

- **Kasane Teto Voicepeak v1.0 VRM** by **Fahmi4869**, licensed **CC-BY-SA 4.0**. Included as `src/assets/teto/kasane-teto/teto.vrm` with attribution. The model's rules require credit and prohibit using it to train AI or for NFTs. Full terms are in the model archive's README.

External software/resources referenced by the guides, but not bundled:

- **RVC / rvc-python** — local voice conversion.
- **Kasane Teto RVC v2** by **SinsuSquid** (Hugging Face `SinsuSquid/Kasane-Teto-UTAU-RVC-v2`) — downloaded to `.voice/`, not bundled. Model card license is `other`; personal use only.
- **Kasane Teto English UTAU voicebank** — official download from kasaneteto.jp; downloaded to `.voice/`, not bundled.
- **GPT-SoVITS** (MIT) — optional alternative voice server.
- **Edge Read Aloud** — cloud TTS fallback.

Teto character names, designs, and voice rights belong to their respective rights holders. The Teto VRM is used under CC-BY-SA 4.0; the RVC model and UTAU bank are used under their own terms. Do not redistribute downloaded voice models or voicebank data. Use assets only within the rights you have.
