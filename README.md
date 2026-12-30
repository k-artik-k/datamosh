# datamosh

A minimal, frame-accurate browser datamoshing tool built on WebCodecs and [mediabunny](https://mediabunny.dev/), with its H.264 packet-splicing engine adapted from [Supermosh](https://github.com/supermosh/supermosh.github.io) (GPLv3).

Everything runs locally in your browser — no uploads, no backend server, and no WASM FFmpeg download.

## Features

- **Real H.264 packet datamoshing** — splices encoded I-frame and P-frame packets directly instead of simulating glitches with Canvas filters.
- **12 effects with live previews** — `classic-melt`, `glide`, `bloom`, `water-bloom`, `stretch`, `pulse`, `overlap`, `reverse`, `invert-pairs`, `jiggle`, `random`, and `kill-big`, complete with synthesized looping flipbook previews inside the effect picker.
- **Videos and still images** — combine any number of videos and images; images convert to 8-second clips (editable `1–30s`) with optional subtle motion presets (`zoom-in`, `zoom-out`, `drift-right`, `drift-left`, `static`).
- **Frame-accurate 30 fps CFR timeline** — normalizes clips to constant 30 fps, remaps ranges onto exact encoded cut frames, inserts **Clean exit** recovery keyframes so glitches never bleed into untouched clips, and renders a subtle motion-energy sparkline inside the clip track.
- **Live real-time datamosh mode** — switch to the **Live** tab for a real WebCodecs H.264 encoder → decoder loopback using your webcam or a looping video (`Melt`, `Hold`, `Pulse`, `Reset`, and `.mp4` recording).
- **Lightweight bundle** — imports only video demuxers (`MP4`, `QTFF`, `MATROSKA`, `WEBM`) and lazy-loads Live mode (zero WASM downloads).
- **Synced audio** — preserves original clip audio (with linear resampling to 48 kHz), synthesizes a subtle ambient bed for silent videos and images, and applies range-locked stutter, bitcrush, and tick effects.
- **Two export modes** — download either a universally playable re-encoded MP4 (with audio) or the raw spliced H.264 MP4 bitstream.
- **Deterministic variation seeds** — shuffle randomness for `jiggle`, `random`, and glitch audio ticks while keeping renders reproducible for the same seed.
- **Privacy-first** — all media decoding, packet manipulation, audio processing, and encoding stay on your machine.

## Browser Requirements

A Chromium-based browser with **WebCodecs** support (`VideoEncoder` and `VideoDecoder`):

- Google Chrome
- Microsoft Edge
- Brave

## Local Usage

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (typically `http://localhost:5173`).

To type-check and compile the app locally:

```bash
npm run build
```

To preview the compiled bundle locally:

```bash
npm run preview
```

## Project Structure

```text
datamosh/
├── index.html                    # Entry HTML document
├── package.json                  # Dependencies and npm scripts
├── tsconfig.json                 # TypeScript configuration (strict mode)
├── vite.config.ts                # Vite + React configuration
├── docs/
│   ├── user-manual.md            # Complete usage guide and effect reference
│   ├── how-it-works.md           # H.264 datamoshing concepts and pipeline architecture
│   └── code-guide.md             # File-by-file breakdown of the codebase
└── src/
    ├── main.tsx                  # React root entry point
    ├── App.tsx                   # App state, shortcuts, controls, preview, render flow
    ├── styles.css                # Minimal 4-color light neutral stylesheet
    ├── components/
    │   ├── EffectPicker.tsx      # Effect dropdown with live H.264 flipbook previews
    │   ├── LiveMosh.tsx          # Lazy-loaded real-time WebCodecs datamosh studio + MP4 recorder
    │   └── Timeline.tsx          # Zoomable multi-lane timeline with motion sparkline, snapping, playhead
    └── engine/
        ├── types.ts              # Shared types, effect metadata, still-motion presets
        ├── timelineMath.ts       # Pure math: spans, clamping, lane packing, snapping, ticks, remapping
        ├── glitchAudio.ts        # Audio decoding, resampling, glitch synthesis, chunk slicing
        └── supermosh.ts          # Media ingest, CFR H.264 encoding, packet splicing, muxing, previews
```

## Documentation

- [User Manual](docs/user-manual.md) — importing clips, editing the timeline, effects, seeds, audio, and troubleshooting.
- [How It Works](docs/how-it-works.md) — I-frames vs. P-frames, exact CFR pipeline, packet algorithms, and audio synchronization.
- [Code Guide](docs/code-guide.md) — detailed walkthrough of every file, module, and invariant in the codebase.

## License & Attribution

The H.264 packet-splicing logic is adapted from [Supermosh](https://github.com/supermosh/supermosh.github.io), licensed under the **GNU General Public License v3.0 (GPLv3)**. Any redistribution of this project or derivative works must comply with GPLv3 and retain attribution to Supermosh.

Media demuxing, encoding, and muxing are powered by [mediabunny](https://mediabunny.dev/) (MPL-2.0) and the browser's native WebCodecs API.
