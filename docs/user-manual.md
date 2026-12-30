# User Manual

This guide walks through everything you need to know to import media, place datamosh ranges accurately on the timeline, understand every control (including variation seeds), and export clean MP4 files.

## 1. Quick Start

1. Open `datamosh` in **Chrome**, **Edge**, or **Brave** (WebCodecs is required).
2. Drop one or more videos or images onto the upload box (or click it to browse).
3. On the **Timeline**, drag a mosh range over a clip cut (or anywhere inside a clip).
4. Pick an effect from **Range effect** and adjust **Intensity**.
5. Click **Render MP4**, preview the result, and click **Download .mp4**.

All processing happens locally in your browser. Nothing is uploaded anywhere.

---

## 2. Working with Clips

### Importing Media
- Supported videos: common browser-decodable formats (`.mp4`, `.mov`, `.webm`, `.mkv`, `.m4v`, `.avi`).
- Supported images: `.png`, `.jpg`/`.jpeg`, `.webp`, `.gif`, `.bmp`.
- You can mix videos and images in the same timeline.

### Still Images
Every image becomes an **8-second clip** by default with subtle camera motion (`Zoom in`). Motion matters for datamoshing because pure static images generate almost no motion vectors (P-frame data) for effects to melt or smear.

For each image clip, you can adjust:
- **Duration**: `1` to `30` seconds (step `0.5s`).
- **Motion preset**: `Zoom in`, `Zoom out`, `Drift right`, `Drift left`, or `Static`.

### Reordering & Removing Clips
- Use `↑` and `↓` to change clip order.
- Use `×` to remove a clip. Removing the last clip clears the timeline.
- All editing controls are temporarily locked while a render is running to prevent mid-render glitches.

### Output Dimensions & Orientation
- The first clip sets the output aspect ratio.
- Subsequent clips (and images) are center-cropped (`cover` fit) to match that exact frame size.
- Rotated phone recordings (e.g., 90° portrait `.mov`/`.mp4`) use their display dimensions so they stay upright.
- Smaller clips are never upscaled past their original resolution.

---

## 3. Using the Timeline

The timeline is calibrated to **30 fps constant frame rate (CFR)** so cut markers, mosh ranges, and rendered frames align 1:1.

### Controls on the Timeline
- **Zoom (`−` / `+` / `Fit`)**: zoom between `1×` and `8×` for frame-level trimming, with horizontal scrolling.
- **`+ Melt cut`**: appears whenever there is a cut between two clips without a range covering it. Clicking it drops a `Classic Melt` range centered right across the uncovered cut.
- **`+ Add range`**: adds a new mosh range (defaults to `Classic Melt` for multi-clip timelines, or `Glide` for a single clip).
- **`Remove selected`**: deletes the currently highlighted range.
- **Ruler scrubbing**: click or drag across the top time ruler to move the red playhead and jump the preview video to that exact time.

### Editing Ranges
- **Move**: drag the body of a range left or right. Edges automatically snap to `0s`, clip cuts, the end of the timeline, other range edges, and the playhead. While dragging, a live badge in the timeline header shows `start → end (duration)`.
- **Trim**: drag the left or right edge handle of a range (minimum duration `0.15s`). Handles remain accessible even at exact `0.00s` and the end of the timeline.
- **Add by double-click**: double-click any empty area in the ranges lane to create a range centered at that timestamp.
- **Overlapping ranges**: overlapping ranges automatically stack onto separate vertical lanes so nothing is hidden or unclickable. Adjacent touching ranges stay on the same lane.
- **Precise numeric input**: when a range is selected, use **Start (s)** and **End (s)** in the editor panel below the timeline for exact timestamps.
- **Clean exit (ON by default)**: forces a clean H.264 recovery keyframe at the exact frame where a range ends so glitches stop cleanly instead of bleeding into untouched parts of the clip. Uncheck **Clean exit** if you want the raw datamoshed look to bleed forward until the next clip cut (ranges with bleed enabled show a dashed right border).
- **Motion energy sparkline**: after rendering, subtle vertical bars appear along the bottom of the clip track showing where motion (and therefore datamosh energy) peaks.

### Live Mode (`Live` tab)
Switch to the **Live** tab for real-time H.264 encoder → decoder datamoshing using either your **camera** or a looping **local video**:
- **`Melt (M)`**: suppresses automatic keyframes so live motion drags across the current base image.
- **`Hold (H)`**: replays the last motion P-frame continuously for instant liquid trails.
- **`Pulse (P)`**: bursts repeated motion P-frames rhythmically.
- **`Reset (R)` / `Space`**: inserts a clean keyframe to snap back to crisp live video.
- **`● Record MP4`**: captures the live datamoshed canvas directly to a downloadable `.mp4`.

### Keyboard Shortcuts
| Shortcut | Action |
| --- | --- |
| `Delete` / `Backspace` | Remove selected range |
| `ArrowLeft` / `ArrowRight` | Nudge selected range by `0.1s` |
| `Shift` + `ArrowLeft` / `ArrowRight` | Nudge selected range by `0.5s` |
| `Escape` | Deselect current range |
| `Space` | Play or pause the rendered preview video |

*(Shortcuts are ignored while typing inside inputs, dropdowns, or buttons.)*

---

## 4. Choosing Effects & Intensity

Click the **Range effect** dropdown to browse all 12 effects. The first time you open the dropdown, the app synthesizes real H.264 mini-previews in the browser so you can compare how each effect distorts motion before rendering.

| Effect | What It Does | Best Used For |
| --- | --- | --- |
| **Classic Melt (Key Drop)** | Drops keyframes inside the range and replaces them with incoming delta frames so the next clip's motion melts across the previous clip's pixels. | Hard cuts between two clips |
| **Glide (Supermosh)** | Repeats the strongest motion delta frame across the start of the range for smooth liquid trails. | Panning shots, moving subjects |
| **Bloom (P-Frame Repeat)** | Duplicates the highest-motion delta frame in a sustained burst before resuming. | Explosive smears and drift |
| **Water Bloom** | Inserts periodic micro-repeats that ripple forward through motion. | Subtle wavy distortion |
| **Stretch (Supermosh)** | Slows and stretches delta frames over time across the range. | Slow motion melting |
| **Pulse** | Repeats bursts of delta frames at rhythmic fixed intervals. | Beat-like visual stuttering |
| **Overlap (Echo Window)** | Plays overlapping sliding windows of delta frames. | Stuttering echo trails |
| **Reverse P-Frames** | Plays delta frames in reverse order inside the range. | Surreal backwards smears |
| **Invert Pairs** | Reverses consecutive pairs or small groups of delta frames. | Jittery micro-rewinds |
| **Jiggle** | Randomly offsets delta frame lookup around each frame position *(uses Seed)*. | Nervous, glitchy jitter |
| **Random Scramble** | Randomly shuffles delta frames inside the range *(uses Seed)*. | Chaotic frame scrambling |
| **Kill Big Frames** | Replaces large high-motion deltas and keyframes above a threshold with held frames. | Frozen/stuck smear textures |

**Intensity (`10%–100%`)** scales how strongly each effect operates — for example, longer hold bursts in `Glide`/`Bloom`, wider jitter offset in `Jiggle`, heavier shuffle probability in `Random Scramble`, more aggressive thresholds in `Kill Big Frames`, or slower rates in `Stretch`. *(For `Classic Melt`, keyframe dropping is binary — every cut keyframe inside the range is dropped regardless of intensity, though intensity still shapes the synced glitch audio.)*

---

## 5. Render Settings

### Resolution
- **480p (fast)**: quickest encoding and smallest output; great for testing timing and effects.
- **720p** *(default)*: crisp balance of quality and speed.
- **1080p**: highest detail, slowest encode; automatically capped within H.264 Level 4.2 bounds for ultra-wide footage.

Clips smaller than the chosen resolution are **never upscaled**.

### Audio
- **Auto (original / subtle glitch)**: keeps original audio from video clips (resampled cleanly to 48 kHz), creates a subtle ambient glitch bed for silent videos and images, adds a soft thump at cuts, and applies range-locked stutter, bitcrush, and tiny ticks matching each effect's intensity.
- **Mute**: exports silent video.

### Playback Compatibility
- **Re-encode (plays everywhere)** *(default)*: re-encodes the spliced bitstream once with interleaved 1-second AAC audio chunks so the output plays smoothly in browsers, phones, Discord, Instagram, and desktop players.
- **Raw H.264 splice (video only)**: skips the final compatibility pass and outputs the raw spliced H.264 MP4 directly. Faster and useful for inspecting pure bitstream glitches in VLC or editing tools, though some players/apps may refuse to seek or play it, and audio is omitted.

### Variation Seed (`Shuffle`)
A **seed** is just a starting number fed into the app's deterministic random-number generator (`mulberry32`).

- **What it changes**:
  - Frame jitter offsets in **Jiggle**.
  - Frame shuffle order in **Random Scramble**.
  - Subtle background noise grain and high-frequency glitch tick timing/panning in generated **glitch audio**.
- **What it does NOT change**: predictable effects like `Classic Melt`, `Glide`, `Bloom`, `Water Bloom`, `Stretch`, `Pulse`, `Overlap`, `Reverse`, `Invert Pairs`, or `Kill Big Frames` (aside from any generated audio ticks inside their range).
- **Why it is useful**:
  - Click **Shuffle** to roll a brand-new random variation until the glitch feels right.
  - Because the generator is deterministic, **the same seed + same clips + same ranges always reproduces the exact same output**. Note down the number shown on the button (e.g. `Shuffle (48219)`) if you want to recreate a look later.

---

## 6. Exporting & Preview

- After rendering, the preview loops automatically and syncs its playback position to the red playhead on the timeline.
- If you tweak any clip, range, or setting after rendering, a clear banner appears with an inline **Re-render** button: `Timeline changed — preview is outdated.`
- In **Re-encode** mode, you get two download buttons:
  - **Download .mp4**: the universally playable version with audio.
  - **Raw splice**: the untouched spliced bitstream prior to re-encoding.
- In **Raw H.264 splice** mode, only **Download raw .mp4** is shown.

---

## 7. Tips & Troubleshooting

- **My cut doesn't melt much**: make sure the clip *after* the cut has clear camera or subject motion. Static shots produce tiny delta frames, so pixels barely move when a keyframe is dropped. For images, pick `Zoom in`, `Zoom out`, `Drift right`, or `Drift left` instead of `Static`.
- **Render feels slow**: drop **Resolution** to `480p (fast)` while dialing in timeline timing, then switch back to `720p` or `1080p` for the final render.
- **Browser says WebCodecs is required**: open the site in Chrome, Edge, or Brave. Firefox/older browsers may lack full WebCodecs H.264 encoding support.
- **Output looks different from the timeline?**: after rendering finishes, check the status line — it shows exact dimensions, duration, and how many keyframes were dropped. If a clip's container metadata disagreed with its real decoded length by more than `0.04s`, the app automatically snaps that clip's duration and remaps ranges to match the real video.
- **A video fails to load**: very exotic codecs or corrupted headers may not be decodable by WebCodecs. Converting the clip to standard H.264 `.mp4` resolves this.
