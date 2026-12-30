# How It Works

This document explains the video compression concepts behind datamoshing and the exact frame-accurate pipeline implemented in `datamosh`.

---

## 1. The Core Idea: I-Frames vs. P-Frames

Modern H.264 video does not store every frame as a standalone photograph. Instead, it stores a stream of compressed packets:

- **I-frame (Keyframe / `type: 'key'`)**: a complete image that resets the decoder. Whenever there is a scene cut, a normal encoder inserts an I-frame so the new scene starts cleanly.
- **P-frame (Delta frame / `type: 'delta'`)**: stores only the *changes* (motion vectors and pixel residuals) relative to the previous frame.

**Datamoshing** works by manipulating those packets directly:

- When you **drop an I-frame at a cut** (`Classic Melt`) and replace it with a P-frame from the incoming clip, the decoder never clears the old scene. Instead, it applies the *new scene's motion vectors* to the *old scene's pixels* — causing the previous image to melt, drag, and morph into the next shot.
- When you **repeat a high-motion P-frame** (`Glide`, `Bloom`, `Pulse`), the decoder keeps applying the same movement over and over, creating liquid trails or explosive smears.
- When you **reorder, reverse, or jitter P-frames** (`Reverse`, `Invert Pairs`, `Jiggle`, `Random`), motion deltas fire against the wrong base image, producing surreal tearing and displacement.

Because `datamosh` operates on real WebCodecs `EncodedPacket` streams (adapted from [Supermosh Studio V3](https://github.com/supermosh/supermosh.github.io)), the distortions are genuine H.264 codec artifacts rather than simulated pixel shaders.

---

## 2. End-to-End Pipeline

```mermaid
flowchart TD
    A["Input clips (videos & images)"] --> B["Normalize to 30 fps CFR H.264 (avc1.42c02a)<br/>1 keyframe at frame 0 per clip"]
    B --> C["Concatenate EncodedPackets & record exactClipDurations"]
    C --> D["Remap UI timeline ranges onto exact encoded cut boundaries"]
    D --> E["applySupermoshRanges: half-open [s, e) packet splicing"]
    E --> F["Mux raw MP4 via EncodedVideoPacketSource"]
    F --> G{"Playback compatibility?"}
    G -- "Raw H.264 splice" --> H["Return raw MP4 (video only)"]
    G -- "Re-encode (default)" --> I["Build 48 kHz synced audio (optional)"]
    I --> J["Decode raw MP4 & re-encode H.264 + interleaved 1s AAC chunks"]
    J --> K["Return playable MP4 + raw splice backup"]
```

### Step 1: Ingest & Display Dimensions
When a file is dropped:
- Images are validated via `img.decode()` and assigned a default duration of `8s` with `zoom-in` motion.
- Videos are inspected with `mediabunny`'s `Input` and `VideoSampleSink`. Display dimensions come from `getDisplayWidth()` / `getDisplayHeight()` so rotated portrait phone recordings (e.g., 90° metadata) are handled upright instead of squashed. Duration uses `track.computeDuration() - firstTs` (avoiding audio-tail inflation) and snaps to the 30 fps grid (`Math.round(rawDuration * 30) / 30`).
- If loading fails, object URLs are immediately revoked and `Input` instances are disposed.

### Step 2: Normalization to Exact 30 fps CFR
Why normalize? Real-world videos mix 24 fps, 29.97 fps, 60 fps, variable frame rate (VFR) phone recordings, and arbitrary GOP keyframe spacing. Splicing mismatched streams causes drifting cuts and unpredictable keyframes.

Every clip is re-encoded into a uniform **Constrained Baseline H.264 (`avc1.42c02a`)** stream at `(w, h)` and exact **30 fps CFR** (`FRAME_DUR = 1/30`):
- **Output sizing (`chooseDims`)**: matches the first clip's aspect ratio, never upscales smaller clips, rounds to multiples of 16, and caps within H.264 Level 4.2 limits (`maxSide = 2048`, `w * h <= 1920 * 1088`).
- **Keyframes**: `keyFrameInterval: 999999` with `keyFrame: frameIdx === 0 || extraKeyFrames.has(frameIdx)`. By default, each clip gets one keyframe at frame `0`, plus clean recovery keyframes computed by `computeExitKeyframeIndices` wherever a `cleanExit !== false` range ends inside the clip (skipped if another range covers or immediately continues at that timestamp). This eliminates H.264 decoder state bleed into untouched sections of a clip without requiring a second encoding pass.
- **Smart `bestDelta` filtering**: when a range has `>= 8` delta frames, `pickBestDelta` ignores extreme outlier codec flash spikes (`> 3.2×` median packet size) so `Glide` and `Bloom` latch onto smooth real motion instead of a blank spike.
- **Motion energy bins**: `computeMotionBins` summarizes normalized delta-packet sizes into 96 bins so the timeline can display where motion peaks.
- **Video resampling (`convertVideoToPackets`)**: each decoded `VideoSample` is drawn using `sample.drawWithFit(ctx, { fit: 'cover' })` (respecting rotation and flip metadata) and emitted onto every CFR slot `[0, 1/30, 2/30, ...]` covered by `[relTs, relTs + sample.duration)`. Trailing freeze-padding is capped at `0.5s` so corrupt headers cannot produce huge frozen tails.
- **Image encoding (`convertImageToPackets`)**: draws the still image with smooth motion transforms (`zoom-in`, `zoom-out`, `drift-right`, `drift-left`, or `static`) across `Math.round(durationSec * 30)` frames.
- **Packet normalization**: every extracted `EncodedPacket` is stamped with exact presentation timestamp `index * (1/30)` and duration `1/30`.
- **Background-tab safety**: long loops yield via `setTimeout(r, 0)` instead of `requestAnimationFrame`, so renders continue even if you switch browser tabs.
- **Resource cleanup**: every `Input` is disposed in `finally`, every `VideoSample` is closed in `finally`, and every `MediaSource` is closed before `output.finalize()`.

### Step 3: Exact Timeline-to-Packet Remapping
Even after snapping metadata durations to 30 fps, an unusual video container can report a slightly different length than its actual decoded frame count. Before splicing, `remapRangesToExactDurations` linearly maps each UI timestamp within its clip span onto that clip's real encoded span in `exactClipDurations`:

- Every UI cut boundary `uiCut[i]` maps precisely to the real encoded cut frame `exactCut[i]`.
- Zero cumulative drift builds up across 10, 20, or more clips.
- The exact same remapped ranges are passed to both the video packet splicer and the audio engine.

### Step 4: Frame-Indexed Packet Splicing (`applySupermoshRanges`)
Ranges are sorted by `startSec` and processed sequentially over a working copy of the packet array:
- Time-to-frame mapping uses a half-open interval `[s, e)`:
  - `startIndex(sec)` finds the first frame whose start timestamp is `>= sec - 0.0005`.
  - `endIndex(sec)` returns `total` when `sec >= totalDur - 0.0005`, so ranges reaching the end of the timeline never drop the final frame.
- **Bit-exact preservation**: packets strictly before `s` and strictly after `e` are never modified.
- **Anchor guarantee**: frame `0` is always kept (or restored) as a `'key'` packet so decoders always have a valid starting reference frame.
- **Post-cut delta selection**: when a range straddles a cut keyframe, `bestDelta` searches the slice *after* the cut first so effects grab real incoming motion immediately.
- **Monotonic timestamps**: after all ranges finish, final packets are re-stamped strictly onto cumulative monotonic timestamps starting at `0`.

### Step 5: Raw MP4 Muxing
The spliced packets are muxed into an in-memory MP4 buffer using `EncodedVideoPacketSource('avc')` and `Mp4OutputFormat` with the `decoderConfig` captured during encoding.

### Step 6: Synced Audio Synthesis (`buildSyncedAudioBuffer`)
When `audioMode === 'auto'` and compatibility re-encoding is active, a stereo `48 kHz` `AudioBuffer` matching the exact encoded video duration is built clip by clip:
- **Video clips with audio**: decoded via `OfflineAudioContext.decodeAudioData` (files `<= 60 MB`, guarded by timeouts) and **linearly resampled** to 48 kHz with a tiny 64-sample fade-in/out to prevent boundary clicks.
- **Silent videos & images**: filled with a subtle animated low-frequency ambient bed (`55 Hz` harmonic drone with gentle modulation and faint vinyl noise) pitched differently per clip index.
- **Cut thump**: adds a short decaying `140 Hz` micro-thump at every clip boundary.
- **Range-synced FX**:
  - `bloom`, `pulse`, `overlap`, `glide`, `jiggle` add a short granular stutter inside the range.
  - Every range applies mild sample-rate hold + bitcrushing scaled by intensity.
  - Deterministic high-frequency stereo micro-ticks fire across each range *(uses Seed)*.
- **Limiter**: every sample passes through `Math.tanh(x)` so output stays bounded within `[-1, 1]`.
- **Chunking (`sliceAudioBufferChunks`)**: slices the buffer into `1.0s` chunks (skipping tiny trailing fragments `< 256` samples to avoid AAC edge errors).

### Step 7: Compatibility Re-Encode Pass
In **Re-encode (plays everywhere)** mode:
1. Decodes the raw moshed MP4 frame by frame using `VideoSampleSink`.
2. Re-encodes clean H.264 frames onto a fresh `CanvasSource`.
3. Interleaves the `1.0s` AAC audio chunks incrementally alongside video frames (`audioCursor <= ts + 0.5`) so the muxer queue never stalls on long videos.
4. Falls back gracefully to video-only re-encode if AAC encoding is unavailable, or raw MP4 if re-encoding fails entirely.

---

## 3. How Each of the 12 Effects Modifies Packets

All effects preserve frame count (`out.length === slice.length`), keep frame `0` as a keyframe when `s === 0`, and convert remaining keyframes inside `[s, e)` to deltas:

| Effect | Algorithm Inside `[s, e)` |
| --- | --- |
| `classic-melt` | Keeps P-frames untouched; replaces every non-anchor `'key'` packet with the next available `'delta'` inside the slice (or `prevDelta`). |
| `echo-melt` | Drops cut keyframes AND repeats post-cut deltas in a burst for explosive blooming scene transitions. |
| `freeze-drift` | Holds delta frames near-still while gently leaking a fresh real delta every `stride` frames (`5–17`). |
| `heartbeat` | Alternates crisp real deltas with sustained smear bursts of `bestDelta` on a fixed pulse (`period = 10..18`). |
| `glide` | Repeats `bestDelta` for the first `40%–100%` of the range (`holdLen`), then resumes normal deltas. |
| `bloom` | Inserts a burst of `4 + intensity * min(len, 50)` copies of `bestDelta`, then plays the rest of the slice's deltas. |
| `water-bloom` | Every `every` frames (`3–8`), inserts `1–4` copies of the current delta packet, truncating cleanly at `len`. |
| `stretch` | Samples delta indices at `Math.floor(i * rate)` where `rate` ranges from `0.70` down to `0.20`, stretching motion across the slice. |
| `pulse` | Every `interval` frames (`5–12`), emits a burst of `2–8` copies of that delta packet. |
| `overlap` | Copies overlapping windows of width `win` (`4–16`) advancing by `win * 0.45`. |
| `reverse` | Writes delta packets from index `len - 1` down to `0` (preserving frame 0 if anchored). |
| `invert-pairs` | Splits non-anchor frames into groups of size `2–6` (clamped to slice length if shorter when `>= 2`) and reverses each group. |
| `jiggle` | For each slot `i`, picks a delta from `i ± round(rand * spread)` (`spread = 2..14`) using the seeded PRNG. |
| `random` | Fisher–Yates-style swap pass over non-anchor frames, swapping with probability `0.25 + intensity * 0.70` using the seeded PRNG. |
| `kill-big` | Finds max delta size in the slice, sets `limit = maxSize * (0.85 - intensity * 0.65)`, and replaces keyframes and deltas exceeding `limit` with the last kept delta. |

---

## 4. How Seeds Work (`mulberry32`)

Both `supermosh.ts` and `glitchAudio.ts` use the lightweight **Mulberry32** deterministic pseudo-random number generator (PRNG):

- Given an integer `seed` (e.g., `48219`), each range derives its own sub-seed:
  `(seed >>> 0) + rangeIndex * 9973 + startFrame * 31`
- Audio derives its PRNG from `seed + 4242`.
- Mulberry32 produces the exact same sequence of floats in `[0, 1)` every time for the same seed.
- Clicking **Shuffle** simply picks a new integer between `0` and `99998`, producing a different jitter/scramble/tick pattern while guaranteeing repeatability if you reuse the same number.

---

## 5. Attribution

The packet-splicing design and effect concepts are adapted from [Supermosh Studio V3](https://github.com/supermosh/supermosh.github.io) (GPLv3). Media container parsing, WebCodecs orchestration, and MP4 muxing use [mediabunny](https://mediabunny.dev/) (MPL-2.0).
