# Code Guide

A complete file-by-file reference explaining every module, data structure, component, and design invariant in `datamosh`.

---

## Architecture Overview

The app separates pure state-free media/math logic (`src/engine/`) from thin React UI components (`src/components/`, `src/App.tsx`):

```mermaid
sequenceDiagram
    actor User
    participant App as App.tsx
    participant TL as Timeline.tsx
    participant EP as EffectPicker.tsx
    participant Math as timelineMath.ts
    participant Engine as supermosh.ts
    participant Audio as glitchAudio.ts

    User->>App: Drop videos / images
    App->>Engine: loadMediaFile(file, 8)
    Engine-->>App: ClipItem (display dims, 30 fps snapped duration)
    App->>TL: Pass clips, ranges, playheadSec
    TL->>Math: computeClipSpans / packRangeLanes / computeRulerTicks
    User->>EP: Open effect dropdown
    EP->>App: onRequestPreviews()
    App->>Engine: generateEffectPreviews()
    User->>TL: Drag / trim / scrub range
    TL->>Math: findSnapTarget()
    TL-->>App: onUpdateRange(id, patch)
    User->>App: Click Render MP4
    App->>Engine: renderSupermosh(clips, ranges, options)
    Engine->>Math: remapRangesToExactDurations()
    Engine->>Engine: applySupermoshRanges() -> muxPacketsToMp4Buffer()
    Engine->>Audio: buildSyncedAudioBuffer() -> sliceAudioBufferChunks()
    Engine-->>App: RenderResult (mp4Url, rawMp4Url, exactClipDurations, ...)
```

---

## Root Configuration Files

| File | Purpose |
| --- | --- |
| `index.html` | Minimal HTML shell mounting `<div id="root">` and loading `/src/main.tsx`. |
| `package.json` | Defines `mediabunny`, `react`, `react-dom`, TypeScript, Vite, and scripts (`dev`, `build`, `preview`). |
| `tsconfig.json` | Strict TypeScript config (`ES2022`, `react-jsx`, `strict: true`, `noEmit: true`). |
| `vite.config.ts` | Vite + React config with `manualChunks` (`react`, `mediabunny`) for fast caching and small app chunks. No COOP/COEP headers or WASM workers are required. |

---

## Entry Point & Styling

### `src/main.tsx`
- Renders `<App />` inside `<StrictMode>` and imports `src/styles.css`.

### `src/styles.css`
- Implements the minimal 4-color light neutral palette using CSS custom properties:
  - `--bg: #f6f6f4` (page background, lane surface)
  - `--surface: #ffffff` (cards, inputs, buttons)
  - `--border: #e1e1dc` (subtle separators)
  - `--text: #151514` (primary ink, selected states, cuts)
  - `--muted: #6e6e68` (secondary labels, hints)
- Notable details:
  - `.tl-scroll` uses `overflow-x: auto; padding: 0 6px 2px;` so edge resize handles at `0s` and `totalSec` are never clipped horizontally.
  - `.tl-live-pill` displays drag timestamps inside `.tl-head` so it cannot clip inside `.tl-scroll`.
  - `.tl-ruler`, `.tl-range`, and `.tl-handle` set `touch-action: none` so touch/trackpad drags do not scroll mid-gesture.
  - `.tl-playhead` uses `#c92a2a` so playback position stands out subtly against monochrome cuts.
  - `.range-editor` and `.controls` are `<fieldset>` elements (`margin: 0; min-width: 0;`) so setting `disabled={processing}` locks all descendant inputs cleanly.
  - `@media (max-width: 520px)` stacks the `EffectPicker` popover vertically on narrow screens.

---

## Engine Modules (`src/engine/`)

### `src/engine/types.ts`
Central TypeScript contracts and static UI metadata:
- `MoshEffect`: union of the 12 effect IDs (`classic-melt`, `glide`, `bloom`, `water-bloom`, `stretch`, `pulse`, `overlap`, `reverse`, `invert-pairs`, `jiggle`, `random`, `kill-big`).
- `StillMotion`: union of image animation modes (`zoom-in`, `zoom-out`, `drift-right`, `drift-left`, `static`).
- `ClipItem`: represents one uploaded video or image (`id`, `file`, `name`, `url`, `thumbUrl`, `kind`, `width`, `height`, `duration`, `stillMotion`).
- `MoshRange`: represents a timeline effect bar (`id`, `startSec`, `endSec`, `effect`, `intensity` in `0.1..1.0`).
- `AudioMode`: `'auto' | 'mute'`.
- `RenderOptions`: `maxSize` (`480 | 720 | 1080`), `audioMode`, `compatPass`, `seed`.
- `RenderResult`: output blobs/object URLs (`mp4Blob`, `mp4Url`, `rawMp4Blob`, `rawMp4Url`), dimensions, `durationSec`, `frameCount`, `droppedKeyFrames`, `exactClipDurations`, `isRawOnly`, `audioLabel`.
- `MOSH_EFFECTS` & `STILL_MOTIONS`: display labels and short descriptions consumed by `EffectPicker` and `App`.

### `src/engine/timelineMath.ts`
Zero-dependency pure helper functions (easy to unit-test in Node):
- `computeClipSpans(clips)`: computes contiguous `{ clip, index, startSec, endSec }` spans, interior `cuts[]`, and `totalSec`. Enforces minimum clip duration `0.1s` and guards non-finite values.
- `clampRangesToDuration(ranges, totalSec, minLen)`: clamps `startSec`, `endSec`, and `intensity` cleanly into `[0, totalSec]` and `[0.1, 1.0]`, handling `NaN`, `Infinity`, negative values, and reversed bounds.
- `packRangeLanes(ranges)`: greedy interval packing that assigns overlapping ranges to vertical lanes while keeping adjacent touching ranges (`gap >= -0.001s`) on the same lane. Guards `NaN`/reversed ends.
- `remapRangesToExactDurations(ranges, clips, exactClipDurations)`: piecewise-linear map from UI clip timeline coordinates onto exact encoded packet coordinates, ensuring cut boundaries remain locked across any number of clips.
- `computeExitKeyframeIndices(ranges, clips, fps)`: returns per-clip `Set<number>` of local frame indices where clean recovery keyframes should be inserted for `cleanExit !== false` ranges, skipping ends that overlap or touch a following range.
- `findSnapTarget(sec, targets, thresholdSec)`: returns the closest target within `thresholdSec` or `null`.
- `computeRulerTicks(totalSec, pxPerSec)`: chooses the cleanest step from `[0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120]` targeting `>= 58px` per tick, capped at 400 ticks.
- `formatTime(sec, precise)`: formats seconds (`1.25s`, `2s`) or `M:SS.cc` / `M:SS` with proper rollover at `59.996s → 1:00.00`.

### `src/engine/glitchAudio.ts`
Sample-accurate stereo audio builder using Web Audio `OfflineAudioContext`:
- `mulberry32(seed)`: deterministic PRNG seeded with `seed + 4242`.
- `withTimeout(promise, ms)`: prevents hanging on corrupted audio headers during `arrayBuffer()` or `decodeAudioData()`.
- `buildSyncedAudioBuffer(clips, exactClipDurations, ranges, totalSec, seed, sampleRate = 48000)`:
  - Iterates over clips using `exactClipDurations` so audio stays locked to encoded video cuts.
  - Decodes real video audio (files `<= 60 MB`) with linear-interpolation resampling and a 64-sample fade-in/out.
  - Synthesizes a subtle ambient harmonic bed + vinyl texture for silent videos and images, pitched per clip index.
  - Adds a short `140 Hz` micro-thump at every interior cut (`ci > 0`).
  - Applies range-synced effects (granular stutter on motion-repeating effects, mild bitcrush/hold, and seeded high-frequency ticks) while skipping invalid/zero-length ranges.
  - Soft-limits every sample with `Math.tanh()` and returns `{ audioBuffer, label }`.
- `sliceAudioBufferChunks(src, chunkSec = 1.0)`: cuts the stereo `AudioBuffer` into 1-second chunks for deadlock-free muxer interleaving, skipping degenerate tail chunks `< 256` samples.

### `src/engine/supermosh.ts`
Core WebCodecs + `mediabunny` video engine:
- Constants: `TARGET_FPS = 30`, `FRAME_DUR = 1 / 30`.
- `yieldMacrotask()`: yields with `setTimeout(r, 0)` so background tabs never pause rendering.
- `chooseDims(firstW, firstH, maxSize)`: preserves aspect ratio without upscaling, rounds to multiples of 16, and fits safely inside H.264 Level 4.2 limits (`maxSide = 2048`, `w * h <= 1920 * 1088`).
- `isWebCodecsSupported()`: checks global `VideoEncoder` and `VideoDecoder`.
- `loadMediaFile(file, defaultImageSec = 8)`: loads an image or video, inspects display dimensions (respecting rotation metadata), snaps video track duration to 30 fps (`track.computeDuration() - firstTs`), captures a `96×54` poster thumbnail via `sample.drawWithFit(ctx, { fit: 'contain' })`, revokes object URLs on error, and disposes `Input` in `finally`.
- `drawStillMotion(...)`: renders smooth `cover`-fit Ken Burns transforms (`zoom-in`, `zoom-out`, `drift-right`, `drift-left`, `static`).
- `convertVideoToPackets(...)`: decodes any input video via `VideoSampleSink`, draws each frame via `sample.drawWithFit(ctx, { fit: 'cover' })`, encodes onto exact 30 fps CFR constrained-baseline H.264 (`avc1.42c02a`) with a single keyframe at frame 0, caps trailing padding to `0.5s`, disposes `Input`, closes `CanvasSource`/`VideoSample`, and normalizes extracted `EncodedPacket` timestamps strictly to `index * FRAME_DUR`.
- `convertImageToPackets(...)`: encodes still-motion frames onto the exact same CFR H.264 format and packet structure.
- `applySupermoshRanges(sourcePkts, ranges, seed)`: pure function implementing all 12 packet effects with exact binary-search half-open `[s, e)` bounds, bit-exact preservation outside ranges, frame-0 keyframe guarantee, zero-allocation backward `prevDelta` lookup, monotonic timestamps, and `droppedKeyFrames` count.
- `muxPacketsToMp4Buffer(...)`: pipes `EncodedPacket` items straight into `EncodedVideoPacketSource('avc')` → `Mp4OutputFormat`.
- `reEncodeWithOptionalAudio(...)`: decodes the raw moshed MP4, re-encodes clean H.264 via `CanvasSource`, and interleaves `1.0s` AAC chunks from `AudioBufferSource` so muxing remains fast and deadlock-free.
- `renderSupermosh(clips, ranges, options, onProgress)`: orchestrates conversion, range remapping, packet splicing, raw MP4 muxing, optional synced audio, and optional compatibility re-encode (skipping audio/re-encode cleanly when `compatPass === false` and marking `isRawOnly = true`).
- `generateEffectPreviews(onPartial)`: encodes two tiny `160×96` 15 fps synthetic clips, splices each of the 12 effects over the cut, decodes up to 5 JPEG frames per effect as object URLs, and streams partial maps into `EffectPicker`.

---

## UI Components (`src/components/`)

### `src/components/EffectPicker.tsx`
- Renders a custom dropdown button and popover with the 12 effects on the left and a looping preview pane (`Flipbook`, `180ms` frame interval) on the right.
- Triggers `onRequestPreviews()` lazily the first time the user opens the picker.
- Supports `onMouseEnter` and `onFocus` preview switching, click-outside dismissal, and `Escape` dismissal.

### `src/components/LiveMosh.tsx`
- Lazy-loaded via `React.lazy` in `App.tsx` so it adds zero bytes to the initial Timeline load.
- Runs a real-time WebCodecs `VideoEncoder` → `VideoDecoder` loopback (`avc1.42c02a` with fallbacks `avc1.42001f`, `avc1.42E01E`) from either `getUserMedia` webcam input or a looping local `<video>`.
- Supports `Melt (M)`, `Hold (H)`, `Pulse (P)`, `Reset (R/Space)`, and direct `.mp4` canvas recording via `mediabunny` `CanvasSource` + `Mp4OutputFormat`.
- Reuses monotonic timestamps, drops frames if `encodeQueueSize >= 4`, self-recovers via keyframe reset on decoder errors, and cleanly tears down encoders, decoders, media tracks, timers, and object URLs on unmount.

### `src/components/Timeline.tsx`
- Receives `clips`, `ranges`, `selectedRangeId`, `playheadSec`, `disabled`, and callbacks.
- Measures its scroll container via `ResizeObserver`, subtracting the `12px` horizontal padding from `clientWidth` so `1×` zoom sits flush with zero horizontal scrollbar.
- Stores active drag state in `dragRef` and latest props in `latestRef`, attaching `window` `pointermove`/`pointerup`/`pointercancel` listeners **once per drag** for smooth 60 fps dragging without dropped events.
- Snaps move and trim drags against `0`, `totalSec`, all clip cuts, other range edges, and `playheadSec`.
- Renders interactive ruler ticks, stacked range lanes (`.tl-mosh-lane`), proportional clip strips with cut lines (`.tl-clips-lane`), snap guide line, and playhead.
- Prevents double-clicking an existing range from bubbling to `.tl-mosh-lane`'s double-click handler.

---

## Application Root (`src/App.tsx`)

Coordinates all UI state and lifecycle:
- **State**: `clips`, `ranges`, `selectedRangeId`, `dragging`, `maxSize`, `compatPass`, `audioMode`, `seed`, `previews`, `previewsLoading`, `processing`, `progress`, `stage`, `error`, `result`, `staleResult`, `playheadSec`.
- **Stability refs**: `hasResultRef`, `clipsRef`, `rangesRef`, `resultRef`, `previewsRef` keep callbacks (`markDirty`, `updateRange`) stable, prevent stale closures on rapid double-drops or deletes, and revoke all object URLs on unmount.
- **Duration sync**:
  - Automatically clamps ranges and `playheadSec` whenever `totalSec` shrinks.
  - After rendering, if any video clip's decoded `exactClipDurations[i]` differs from metadata `duration` by `> 0.04s`, remaps `ranges` and updates that clip's displayed duration so the timeline mirrors the rendered video.
- **Keyboard shortcuts**: `Delete`/`Backspace`, `ArrowLeft`/`ArrowRight` (with `Shift` for `0.5s`), `Escape`, and `Space` (ignoring inputs, buttons, links, and focused `<video>` elements).
- **Render locking**: disables dropzone, clip actions, timeline interactions, `<fieldset>` editors/controls, and Clear while `processing` is `true`.

---

## Extending the App: Adding a New Effect

1. Add the new ID to `MoshEffect` and add its `{ value, label, desc }` entry to `MOSH_EFFECTS` in `src/engine/types.ts`.
2. Add a `case 'your-effect':` branch inside the `switch (r.effect)` block in `applySupermoshRanges` (`src/engine/supermosh.ts`). Make sure:
   - `out.length === len` (exact frame count preserved).
   - If `keepFirstAnchor` is `true`, `out[0]` remains `slice[0]` (keyframe preserved).
   - Every output packet has `type: 'delta'` (except anchored frame 0) and uses `slice[idx].duration` so timestamps stay on the 30 fps CFR grid.
   - Any randomness uses the provided `rng()` (seeded via `mulberry32`) so `Shuffle` controls it deterministically.
3. Optionally include the effect in `doStutter` inside `src/engine/glitchAudio.ts` if it benefits from granular audio stutter.
4. `EffectPicker` previews and `Timeline` labels pick up the new entry automatically from `MOSH_EFFECTS`.
5. Run `npm run build` and verify packet invariants (frame count, frame 0 keyframe, monotonic timestamps, bit-exact outside ranges).
