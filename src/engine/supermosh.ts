// Adapted from Supermosh Studio V3 (https://github.com/supermosh/supermosh.github.io, GPLv3)
// using mediabunny + native WebCodecs EncodedPacket splicing for frame-accurate H.264 datamoshing.

import {
  AudioBufferSource,
  BlobSource,
  BufferSource,
  BufferTarget,
  CanvasSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MATROSKA,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  Quality,
  VideoSampleSink,
  WEBM,
} from 'mediabunny';
import { buildSyncedAudioBuffer, sliceAudioBufferChunks } from './glitchAudio';
import { computeExitKeyframeIndices, remapRangesToExactDurations } from './timelineMath';

// Only include video container demuxers so Vite tree-shakes audio/HLS parsers (~40%+ smaller bundle!).
export const VIDEO_FORMATS = [MP4, QTFF, MATROSKA, WEBM];
import {
  MOSH_EFFECTS,
  type ClipItem,
  type MoshEffect,
  type MoshRange,
  type RenderOptions,
  type RenderResult,
  type StillMotion,
} from './types';

export const TARGET_FPS = 30;
export const FRAME_DUR = 1 / TARGET_FPS;

function makeId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function yieldMacrotask(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function chooseDims(firstW: number, firstH: number, maxSize: number): [number, number] {
  const safeW = Math.max(64, firstW || 1280);
  const safeH = Math.max(64, firstH || 720);
  const aspect = Math.max(0.25, Math.min(4, safeW / safeH));
  let w: number;
  let h: number;
  if (aspect >= 1) {
    // Never upscale past source height.
    h = Math.min(maxSize, safeH);
    w = Math.round(h * aspect);
  } else {
    // Never upscale past source width.
    w = Math.min(maxSize, safeW);
    h = Math.round(w / aspect);
  }
  // Keep safely inside H.264 Level 4.2 limits (max side 2048, ~2.08M pixels).
  const maxSide = 2048;
  const maxPixels = 1920 * 1088;
  const sideScale = Math.min(1, maxSide / Math.max(1, w), maxSide / Math.max(1, h));
  w *= sideScale;
  h *= sideScale;
  if (w * h > maxPixels) {
    const pxScale = Math.sqrt(maxPixels / (w * h));
    w *= pxScale;
    h *= pxScale;
  }
  const r16 = (n: number) => Math.max(64, Math.min(maxSide, Math.round(n / 16) * 16));
  return [r16(w), r16(h)];
}

export function isWebCodecsSupported(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';
}

export async function loadMediaFile(file: File, defaultImageSec = 8): Promise<ClipItem | null> {
  const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name);
  const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(file.name);
  if (!isImage && !isVideo) return null;

  const url = URL.createObjectURL(file);

  if (isImage) {
    try {
      const img = document.createElement('img');
      img.src = url;
      await img.decode();
      return {
        id: makeId(),
        file,
        name: file.name,
        url,
        thumbUrl: url,
        kind: 'image',
        width: img.naturalWidth || 1280,
        height: img.naturalHeight || 720,
        duration: defaultImageSec,
        stillMotion: 'zoom-in',
      };
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }

  let input: Input | null = null;
  try {
    input = new Input({
      formats: VIDEO_FORMATS,
      source: new BlobSource(file),
    });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('No video track found in file.');
    const firstTs = Math.max(0, await track.getFirstTimestamp());
    const trackEnd = await track.computeDuration();
    const rawDuration = Math.max(0.2, trackEnd - firstTs || (await input.computeDuration()) || 4);
    const duration = Math.max(FRAME_DUR * 2, Math.round(rawDuration * TARGET_FPS) / TARGET_FPS);
    const displayW = (await track.getDisplayWidth()) || (await track.getCodedWidth()) || 1280;
    const displayH = (await track.getDisplayHeight()) || (await track.getCodedHeight()) || 720;

    let thumbUrl = '';
    try {
      const sink = new VideoSampleSink(track);
      const sample = await sink.getSample(Math.min(firstTs + 0.2, firstTs + rawDuration * 0.15));
      if (sample) {
        try {
          const c = document.createElement('canvas');
          c.width = 96;
          c.height = 54;
          const ctx = c.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#151514';
            ctx.fillRect(0, 0, c.width, c.height);
            sample.drawWithFit(ctx, { fit: 'contain' });
            thumbUrl = c.toDataURL('image/jpeg', 0.72);
          }
        } finally {
          sample.close();
        }
      }
    } catch {
      // Optional poster
    }
    return {
      id: makeId(),
      file,
      name: file.name,
      url,
      thumbUrl,
      kind: 'video',
      width: displayW,
      height: displayH,
      duration,
      stillMotion: 'static',
    };
  } catch {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'metadata';
    v.src = url;
    try {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('timeout')), 4000);
        v.onloadedmetadata = () => {
          clearTimeout(t);
          resolve();
        };
        v.onerror = () => {
          clearTimeout(t);
          reject(new Error('Unsupported video format'));
        };
      });
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
    return {
      id: makeId(),
      file,
      name: file.name,
      url,
      thumbUrl: '',
      kind: 'video',
      width: v.videoWidth || 1280,
      height: v.videoHeight || 720,
      duration:
        Number.isFinite(v.duration) && v.duration > 0
          ? Math.max(FRAME_DUR * 2, Math.round(v.duration * TARGET_FPS) / TARGET_FPS)
          : 4,
      stillMotion: 'static',
    };
  } finally {
    input?.dispose();
  }
}

function drawStillMotion(
  ctx: OffscreenCanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
  progress: number,
  motion: StillMotion
) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  const sw = Math.max(1, img.naturalWidth);
  const sh = Math.max(1, img.naturalHeight);
  const baseScale = Math.max(w / sw, h / sh);
  const t = Math.max(0, Math.min(1, progress));

  ctx.save();
  if (motion === 'zoom-in') {
    const z = 1 + 0.25 * t;
    ctx.translate(w / 2, h / 2);
    ctx.scale(z, z);
    ctx.translate(-w / 2, -h / 2);
  } else if (motion === 'zoom-out') {
    const z = 1.25 - 0.25 * t;
    ctx.translate(w / 2, h / 2);
    ctx.scale(z, z);
    ctx.translate(-w / 2, -h / 2);
  } else if (motion === 'drift-right') {
    const z = 1.2;
    ctx.translate(w / 2 + (t - 0.5) * w * 0.14, h / 2);
    ctx.scale(z, z);
    ctx.translate(-w / 2, -h / 2);
  } else if (motion === 'drift-left') {
    const z = 1.2;
    ctx.translate(w / 2 + (0.5 - t) * w * 0.14, h / 2);
    ctx.scale(z, z);
    ctx.translate(-w / 2, -h / 2);
  }
  const rw = sw * baseScale;
  const rh = sh * baseScale;
  ctx.drawImage(img, (w - rw) / 2, (h - rh) / 2, rw, rh);
  ctx.restore();
}

interface EncodedMedia {
  pkts: EncodedPacket[];
  decoderConfig: VideoDecoderConfig;
  durationSec: number;
}

/**
 * Resamples ANY video (24fps, 30fps, 60fps, or variable-framerate phone recordings!)
 * onto exact 30fps CFR constrained-baseline H.264 (`avc1.42c02a`) packets with
 * a single keyframe at frame 0 so timeline timestamps match output 1:1 with zero drift!
 */
async function convertVideoToPackets(
  file: File,
  width: number,
  height: number,
  extraKeyFrames: Set<number>,
  onProgress: (p: number) => void
): Promise<EncodedMedia> {
  const convInput = new Input({
    formats: VIDEO_FORMATS,
    source: new BlobSource(file),
  });
  let buf: ArrayBuffer | null = null;
  try {
    const inTrack = await convInput.getPrimaryVideoTrack();
    if (!inTrack) throw new Error('No video track found in file.');
    const firstTs = Math.max(0, await inTrack.getFirstTimestamp());
    const trackEnd = await inTrack.computeDuration();
    const totalDur = Math.max(FRAME_DUR, trackEnd - firstTs || (await convInput.computeDuration()) || 1);
    const frameCount = Math.max(2, Math.round(totalDur * TARGET_FPS));
    const inSink = new VideoSampleSink(inTrack);

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas unavailable.');

    const source = new CanvasSource(canvas, {
      codec: 'avc',
      fullCodecString: 'avc1.42c02a',
      quality: new Quality('high'),
      keyFrameInterval: 999999,
    });
    const convOutput = new Output({
      format: new Mp4OutputFormat(),
      target: new BufferTarget(),
    });
    convOutput.addVideoTrack(source);
    await convOutput.start();

    // Sample sequentially onto exact CFR grid [0, 1/30, 2/30, ...].
    let frameIdx = 0;
    let firstSrcTs: number | null = null;
    let lastDrawn = false;

    for await (const sample of inSink.samples()) {
      try {
        if (firstSrcTs === null) firstSrcTs = sample.timestamp;
        const relTs = Math.max(0, sample.timestamp - firstSrcTs);
        const rawDur = Number.isFinite(sample.duration) && sample.duration > 0 ? sample.duration : FRAME_DUR;
        const sampleEnd = relTs + rawDur;

        // Draw sample once into canvas for every CFR slot it covers (respects rotation/flip!).
        let drewThisSample = false;
        while (frameIdx < frameCount && frameIdx * FRAME_DUR < sampleEnd - 0.0005) {
          if (!drewThisSample) {
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, width, height);
            sample.drawWithFit(ctx, { fit: 'cover' });
            drewThisSample = true;
            lastDrawn = true;
          }
          await source.add(frameIdx * FRAME_DUR, FRAME_DUR, {
            keyFrame: frameIdx === 0 || extraKeyFrames.has(frameIdx),
          });
          frameIdx++;
          if (frameIdx % 10 === 0) {
            onProgress(Math.min(1, frameIdx / frameCount));
            await yieldMacrotask();
          }
        }
      } finally {
        sample.close();
      }
      if (frameIdx >= frameCount) break;
    }

    if (!lastDrawn) {
      throw new Error('Could not decode any video frames from this clip.');
    }
    // Pad only tiny fractional rounding tails (max 0.5s) — never freeze-pad broken headers!
    const padCap = Math.min(frameCount, frameIdx + Math.round(TARGET_FPS * 0.5));
    while (frameIdx < padCap) {
      await source.add(frameIdx * FRAME_DUR, FRAME_DUR, {
        keyFrame: frameIdx === 0 || extraKeyFrames.has(frameIdx),
      });
      frameIdx++;
    }

    source.close();
    await convOutput.finalize();
    buf = convOutput.target.buffer;
  } finally {
    convInput.dispose();
  }
  if (!buf) throw new Error('No output buffer from video conversion.');

  const moshInput = new Input({
    formats: VIDEO_FORMATS,
    source: new BufferSource(buf),
  });
  try {
    const track = await moshInput.getPrimaryVideoTrack();
    if (!track) throw new Error('Converted video has no video track.');
    const decoderConfig = await track.getDecoderConfig();
    if (!decoderConfig) throw new Error('Missing H.264 decoderConfig.');

    const sink = new EncodedPacketSink(track);
    const pkts: EncodedPacket[] = [];
    for await (const pkt of sink.packets()) {
      // Normalize each packet strictly onto exact 30fps CFR duration!
      pkts.push(new EncodedPacket(pkt.data, pkt.type, pkts.length * FRAME_DUR, FRAME_DUR));
    }
    return { pkts, decoderConfig, durationSec: pkts.length * FRAME_DUR };
  } finally {
    moshInput.dispose();
  }
}

async function convertImageToPackets(
  url: string,
  width: number,
  height: number,
  durationSec: number,
  motion: StillMotion,
  extraKeyFrames: Set<number>,
  onProgress?: (p: number) => void
): Promise<EncodedMedia> {
  const img = document.createElement('img');
  img.src = url;
  await img.decode();

  const frames = Math.max(2, Math.round(durationSec * TARGET_FPS));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('OffscreenCanvas unavailable.');

  const source = new CanvasSource(canvas, {
    codec: 'avc',
    fullCodecString: 'avc1.42c02a',
    quality: new Quality('high'),
    keyFrameInterval: 999999,
  });
  const output = new Output({
    format: new Mp4OutputFormat(),
    target: new BufferTarget(),
  });
  output.addVideoTrack(source);
  await output.start();

  for (let i = 0; i < frames; i++) {
    drawStillMotion(ctx, img, width, height, frames <= 1 ? 0 : i / (frames - 1), motion);
    await source.add(i * FRAME_DUR, FRAME_DUR, {
      keyFrame: i === 0 || extraKeyFrames.has(i),
    });
    if (i % 15 === 0) {
      onProgress?.(i / frames);
      await yieldMacrotask();
    }
  }
  source.close();
  await output.finalize();

  const buf = output.target.buffer;
  if (!buf) throw new Error('Failed encoding image clip.');
  const input = new Input({
    formats: VIDEO_FORMATS,
    source: new BufferSource(buf),
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Encoded image has no video track.');
    const decoderConfig = await track.getDecoderConfig();
    if (!decoderConfig) throw new Error('Missing decoderConfig for image clip.');
    const sink = new EncodedPacketSink(track);
    const pkts: EncodedPacket[] = [];
    for await (const pkt of sink.packets()) {
      pkts.push(new EncodedPacket(pkt.data, pkt.type, pkts.length * FRAME_DUR, FRAME_DUR));
    }
    return { pkts, decoderConfig, durationSec: pkts.length * FRAME_DUR };
  } finally {
    input.dispose();
  }
}

function pickBestDelta(pkts: { data: Uint8Array; type: 'key' | 'delta'; duration: number }[]) {
  const deltas = pkts.filter((p) => p.type === 'delta');
  if (deltas.length === 0) return pkts[0];
  if (deltas.length < 8) {
    let best = deltas[0];
    for (const p of deltas) if (p.data.byteLength > best.data.byteLength) best = p;
    return best;
  }
  // Ignore rare extreme codec flash spikes (> 3.2× median) so smears carry smooth real motion.
  const sizes = deltas.map((d) => d.data.byteLength).sort((a, b) => a - b);
  const median = Math.max(1, sizes[Math.floor(sizes.length / 2)]);
  const cap = median * 3.2;
  let best = deltas[0];
  let bestSize = -1;
  for (const p of deltas) {
    const s = p.data.byteLength;
    if (s <= cap && s > bestSize) {
      best = p;
      bestSize = s;
    }
  }
  if (bestSize < 0) {
    for (const p of deltas) if (p.data.byteLength > bestSize) { best = p; bestSize = p.data.byteLength; }
  }
  return best;
}

function computeMotionBins(pkts: EncodedPacket[], binCount = 96): number[] {
  if (pkts.length === 0) return [];
  const count = Math.min(binCount, pkts.length);
  const raw = new Float64Array(count);
  const hits = new Uint32Array(count);
  for (let i = 0; i < pkts.length; i++) {
    const p = pkts[i];
    if (p.type !== 'delta') continue;
    const b = Math.min(count - 1, Math.floor((i / pkts.length) * count));
    raw[b] += p.data.byteLength;
    hits[b]++;
  }
  let maxVal = 0;
  const avg = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const v = hits[i] > 0 ? raw[i] / hits[i] : 0;
    avg[i] = v;
    if (v > maxVal) maxVal = v;
  }
  return maxVal > 0 ? avg.map((v) => v / maxVal) : avg.map(() => 0);
}

/**
 * Exact frame-indexed H.264 packet datamosher.
 * - Uses half-open `[s, e)` mapping with `Math.round(sec / frameDur)` so EVERY frame outside a range
 *   is 100% untouched bit-for-bit!
 * - Always guarantees packet `0` is `key` and all timestamps are strictly monotonic!
 */
export function applySupermoshRanges(
  sourcePkts: EncodedPacket[],
  ranges: MoshRange[],
  seed: number
): { pkts: EncodedPacket[]; droppedKeyFrames: number } {
  if (sourcePkts.length === 0) return { pkts: [], droppedKeyFrames: 0 };

  const total = sourcePkts.length;
  const origKeys = sourcePkts.filter((p) => p.type === 'key').length;

  // Build exact cumulative timestamps (fallback to 1/30 if any packet has invalid duration).
  const starts: number[] = [];
  let acc = 0;
  for (const p of sourcePkts) {
    starts.push(acc);
    acc += Math.max(1 / 120, Number.isFinite(p.duration) && p.duration > 0 ? p.duration : FRAME_DUR);
  }
  const totalDur = acc;

  const working: { data: Uint8Array; type: 'key' | 'delta'; duration: number }[] = sourcePkts.map((p) => ({
    data: p.data,
    type: p.type,
    duration: Math.max(1 / 120, Number.isFinite(p.duration) && p.duration > 0 ? p.duration : FRAME_DUR),
  }));

  const sorted = [...ranges].sort((a, b) => a.startSec - b.startSec);

  // Exact start index: first frame whose start >= sec - epsilon
  const startIndex = (sec: number): number => {
    if (sec <= 0) return 0;
    if (sec >= totalDur) return total - 1;
    let lo = 0;
    let hi = total - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] + 0.0005 < sec) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  // Exact exclusive end index: returns `total` when `sec >= totalDur` (never drops final frame!).
  const endIndex = (sec: number): number => {
    if (sec >= totalDur - 0.0005) return total;
    let lo = 0;
    let hi = total;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] + 0.0005 < sec) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  for (let ri = 0; ri < sorted.length; ri++) {
    const r = sorted[ri];
    if (!Number.isFinite(r.startSec) || !Number.isFinite(r.endSec) || r.endSec <= r.startSec) {
      continue;
    }
    const s = Math.max(0, Math.min(total - 1, startIndex(r.startSec)));
    const e = Math.max(s + 1, Math.min(total, endIndex(r.endSec)));
    const slice = working.slice(s, e);
    const len = slice.length;
    if (len === 0) continue;

    const inten = Math.max(0.1, Math.min(1, Number.isFinite(r.intensity) ? r.intensity : 0.75));
    const rng = mulberry32((seed >>> 0) + ri * 9973 + s * 31);
    const keepFirstAnchor = s === 0;

    // Prefer first real delta AFTER a cut keyframe when available for instant sharp melts!
    const cutPos = slice.findIndex((p, idx) => idx > 0 && p.type === 'key');
    const postCutSlice = cutPos >= 0 && cutPos + 1 < len ? slice.slice(cutPos + 1) : slice;
    const bestDeltaRaw = pickBestDelta(postCutSlice);
    const bestDelta = {
      data: bestDeltaRaw.data,
      type: 'delta' as const,
      duration: bestDeltaRaw.duration,
    };

    let prevDelta = bestDelta;
    for (let k = s - 1; k >= 0; k--) {
      const wp = working[k];
      if (wp.type === 'delta') {
        prevDelta = { data: wp.data, type: 'delta', duration: wp.duration };
        break;
      }
    }

    const toDelta = (p: { data: Uint8Array; type: 'key' | 'delta'; duration: number }) =>
      p.type === 'key' ? { data: bestDelta.data, type: 'delta' as const, duration: p.duration } : p;

    let out: { data: Uint8Array; type: 'key' | 'delta'; duration: number }[] = [];

    switch (r.effect) {
      case 'classic-melt': {
        // Supermosh V3 core: drop keyframe(s) inside range, replacing with next real delta
        // so incoming motion immediately drags previous pixels across the cut!
        for (let i = 0; i < len; i++) {
          const p = slice[i];
          if (i === 0 && keepFirstAnchor) {
            out.push(p);
          } else if (p.type === 'key') {
            const nextD = slice.slice(i + 1).find((x) => x.type === 'delta') ?? prevDelta;
            out.push({ data: nextD.data, type: 'delta', duration: p.duration });
          } else {
            out.push(p);
          }
        }
        break;
      }

      case 'echo-melt': {
        // Drops cut keyframes AND repeats post-cut deltas for explosive blooming transitions.
        const burst = Math.max(2, Math.round(4 + inten * 14));
        const anchorIdx = cutPos >= 0 ? cutPos : 0;
        let injected = 0;
        for (let i = 0; i < len; i++) {
          const p = slice[i];
          if (i === 0 && keepFirstAnchor) {
            out.push(p);
          } else if (i >= anchorIdx && injected < burst) {
            out.push({ data: bestDelta.data, type: 'delta', duration: p.duration });
            injected++;
          } else if (p.type === 'key') {
            const nextD = slice.slice(i + 1).find((x) => x.type === 'delta') ?? bestDelta;
            out.push({ data: nextD.data, type: 'delta', duration: p.duration });
          } else {
            out.push(p);
          }
        }
        break;
      }

      case 'freeze-drift': {
        // Holds pixels near-frozen while gently leaking real delta frames every `stride` slots.
        const stride = Math.max(3, Math.round(5 + inten * 12));
        let held = prevDelta;
        for (let i = 0; i < len; i++) {
          if (i === 0 && keepFirstAnchor) {
            out.push(slice[0]);
            continue;
          }
          const d = toDelta(slice[i]);
          if (i % stride === 0) {
            held = { data: d.data, type: 'delta', duration: d.duration };
            out.push(d);
          } else {
            out.push({ data: held.data, type: 'delta', duration: slice[i].duration });
          }
        }
        break;
      }

      case 'heartbeat': {
        // Alternates crisp real motion with intense smear surges on a hypnotic pulse.
        const period = Math.max(6, Math.round(18 - inten * 8));
        const surgeLen = Math.max(2, Math.round(period * (0.35 + inten * 0.3)));
        for (let i = 0; i < len; i++) {
          if (i === 0 && keepFirstAnchor) {
            out.push(slice[0]);
            continue;
          }
          if (i % period >= period - surgeLen) {
            out.push({ data: bestDelta.data, type: 'delta', duration: slice[i].duration });
          } else {
            out.push(toDelta(slice[i]));
          }
        }
        break;
      }

      case 'glide': {
        const holdLen = Math.max(2, Math.round(len * (0.4 + inten * 0.6)));
        for (let i = 0; i < len; i++) {
          if (i === 0 && keepFirstAnchor) out.push(slice[0]);
          else if (i < holdLen) out.push({ data: bestDelta.data, type: 'delta', duration: slice[i].duration });
          else out.push(toDelta(slice[i]));
        }
        break;
      }

      case 'bloom': {
        const burst = Math.max(2, Math.min(len, Math.round(4 + inten * Math.min(len, 50))));
        if (keepFirstAnchor) out.push(slice[0]);
        for (let k = 0; k < burst && out.length < len; k++) {
          out.push({ data: bestDelta.data, type: 'delta', duration: slice[out.length].duration });
        }
        let idx = keepFirstAnchor ? 1 : 0;
        while (out.length < len) {
          out.push(toDelta(slice[Math.min(len - 1, idx)]));
          idx++;
        }
        break;
      }

      case 'water-bloom': {
        const every = Math.max(2, Math.round(8 - inten * 5));
        const copies = Math.max(1, Math.round(1 + inten * 3));
        let i = 0;
        while (out.length < len && i < len) {
          const p = i === 0 && keepFirstAnchor ? slice[0] : toDelta(slice[i]);
          out.push(p);
          if (i > 0 && i % every === 0) {
            for (let k = 0; k < copies && out.length < len; k++) {
              out.push({ data: p.data, type: 'delta', duration: slice[out.length].duration });
            }
          }
          i++;
        }
        break;
      }

      case 'stretch': {
        const rate = Math.max(0.15, 0.75 - inten * 0.55);
        for (let i = 0; i < len; i++) {
          const srcIdx = Math.min(len - 1, Math.floor(i * rate));
          if (i === 0 && keepFirstAnchor) out.push(slice[0]);
          else out.push(toDelta(slice[srcIdx]));
        }
        break;
      }

      case 'pulse': {
        const interval = Math.max(3, Math.round(12 - inten * 7));
        const burst = Math.max(2, Math.round(2 + inten * 6));
        let i = 0;
        while (out.length < len && i < len) {
          const p = i === 0 && keepFirstAnchor ? slice[0] : toDelta(slice[i]);
          if (i > 0 && i % interval === 0) {
            for (let k = 0; k < burst && out.length < len; k++) {
              out.push({ data: p.data, type: 'delta', duration: slice[out.length].duration });
            }
          } else {
            out.push(p);
          }
          i++;
        }
        break;
      }

      case 'overlap': {
        const win = Math.max(3, Math.round(4 + inten * 12));
        const step = Math.max(1, Math.round(win * 0.45));
        let pos = 0;
        while (out.length < len && pos < len) {
          const end = Math.min(len, pos + win);
          for (let j = pos; j < end && out.length < len; j++) {
            if (j === 0 && keepFirstAnchor) out.push(slice[0]);
            else out.push(toDelta(slice[j]));
          }
          pos += step;
        }
        while (out.length < len) {
          out.push({ data: bestDelta.data, type: 'delta', duration: slice[out.length].duration });
        }
        break;
      }

      case 'reverse': {
        if (keepFirstAnchor) {
          out.push(slice[0]);
          for (let i = len - 1; i >= 1; i--) {
            out.push({ ...toDelta(slice[i]), duration: slice[out.length].duration });
          }
        } else {
          for (let i = len - 1; i >= 0; i--) {
            out.push({ ...toDelta(slice[i]), duration: slice[out.length].duration });
          }
        }
        break;
      }

      case 'invert-pairs': {
        out = slice.map((p, i) => (i === 0 && keepFirstAnchor ? p : toDelta(p)));
        const st = keepFirstAnchor ? 1 : 0;
        const rawGroup = Math.max(2, Math.min(8, Math.round(2 + inten * 4)));
        const group = out.length - st >= 2 ? Math.min(rawGroup, out.length - st) : rawGroup;
        for (let i = st; i + group <= out.length; i += group) {
          const rev = out.slice(i, i + group).reverse();
          for (let k = 0; k < group; k++) {
            out[i + k] = { data: rev[k].data, type: rev[k].type, duration: slice[i + k].duration };
          }
        }
        break;
      }

      case 'jiggle': {
        const spread = Math.max(1, Math.round(2 + inten * 12));
        for (let i = 0; i < len; i++) {
          if (i === 0 && keepFirstAnchor) {
            out.push(slice[0]);
            continue;
          }
          const idx = Math.max(0, Math.min(len - 1, i + Math.round((rng() * 2 - 1) * spread)));
          out.push({ ...toDelta(slice[idx]), duration: slice[i].duration });
        }
        break;
      }

      case 'random': {
        out = slice.map((p, i) => (i === 0 && keepFirstAnchor ? p : toDelta(p)));
        const st = keepFirstAnchor ? 1 : 0;
        for (let i = st; i < out.length; i++) {
          if (rng() < 0.25 + inten * 0.7) {
            const j = st + Math.floor(rng() * (out.length - st));
            const di = out[i].data;
            const ti = out[i].type;
            out[i] = { data: out[j].data, type: out[j].type, duration: slice[i].duration };
            out[j] = { data: di, type: ti, duration: slice[j].duration };
          }
        }
        break;
      }

      case 'kill-big': {
        let maxSize = 1;
        for (const p of slice) {
          if (p.type === 'delta' && p.data.byteLength > maxSize) maxSize = p.data.byteLength;
        }
        const limit = maxSize * (0.85 - inten * 0.65);
        let lastKept = prevDelta;
        for (let i = 0; i < len; i++) {
          if (i === 0 && keepFirstAnchor) {
            out.push(slice[0]);
            continue;
          }
          const p = slice[i];
          if (p.type === 'key' || p.data.byteLength > limit) {
            out.push({ data: lastKept.data, type: 'delta', duration: p.duration });
          } else {
            lastKept = { data: p.data, type: 'delta', duration: p.duration };
            out.push(p);
          }
        }
        break;
      }
    }

    for (let k = 0; k < len; k++) {
      working[s + k] = out[k] ?? { data: bestDelta.data, type: 'delta', duration: slice[k].duration };
    }
  }

  // Always guarantee frame 0 is a keyframe.
  if (working[0].type !== 'key') {
    const firstKey = sourcePkts.find((p) => p.type === 'key');
    if (firstKey) {
      working[0] = {
        data: firstKey.data,
        type: 'key',
        duration: working[0].duration,
      };
    }
  }

  let ts = 0;
  const finalPkts: EncodedPacket[] = [];
  for (const p of working) {
    finalPkts.push(new EncodedPacket(p.data, p.type, ts, p.duration));
    ts += p.duration;
  }
  const newKeys = finalPkts.filter((p) => p.type === 'key').length;
  return { pkts: finalPkts, droppedKeyFrames: Math.max(0, origKeys - newKeys) };
}

async function muxPacketsToMp4Buffer(
  pkts: EncodedPacket[],
  decoderConfig: VideoDecoderConfig,
  onProgress?: (p: number) => void
): Promise<ArrayBuffer> {
  const source = new EncodedVideoPacketSource('avc');
  const output = new Output({
    target: new BufferTarget(),
    format: new Mp4OutputFormat(),
  });
  output.addVideoTrack(source);
  await output.start();
  for (let i = 0; i < pkts.length; i++) {
    await source.add(pkts[i], { decoderConfig });
    if (i % 60 === 0) {
      onProgress?.(i / pkts.length);
      await yieldMacrotask();
    }
  }
  source.close();
  await output.finalize();
  if (!output.target.buffer) throw new Error('Muxing MP4 produced an empty buffer.');
  return output.target.buffer;
}

/**
 * Re-encodes raw moshed H.264 packets cleanly with INTERLEAVED 1-second audio chunks
 * so muxing never deadlocks and audio stays locked on long videos!
 */
async function reEncodeWithOptionalAudio(
  rawMp4Buf: ArrayBuffer,
  width: number,
  height: number,
  audioBuffer: AudioBuffer | null,
  onProgress?: (p: number) => void
): Promise<ArrayBuffer> {
  const input = new Input({
    formats: VIDEO_FORMATS,
    source: new BufferSource(rawMp4Buf),
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('No track inside raw mosh MP4.');
    const totalDur = Math.max(FRAME_DUR, (await input.computeDuration()) || 1);
    const sink = new VideoSampleSink(track);

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas unavailable.');

    const vSource = new CanvasSource(canvas, {
      codec: 'avc',
      quality: new Quality('high'),
    });
    const output = new Output({
      format: new Mp4OutputFormat(),
      target: new BufferTarget(),
    });
    output.addVideoTrack(vSource);

    let aSource: AudioBufferSource | null = null;
    const audioChunks = audioBuffer ? sliceAudioBufferChunks(audioBuffer, 1.0) : [];
    if (audioBuffer && audioChunks.length > 0) {
      aSource = new AudioBufferSource({
        codec: 'aac',
        quality: new Quality('high'),
      });
      output.addAudioTrack(aSource);
    }

    await output.start();

    let audioIdx = 0;
    let audioCursor = 0;
    let idx = 0;
    let lastTs = -1;

    for await (const sample of sink.samples()) {
      let ts: number;
      try {
        ctx.drawImage(sample.toCanvasImageSource(), 0, 0, width, height);
        const dur = Math.max(1 / 120, sample.duration || FRAME_DUR);
        ts = idx === 0 ? Math.max(0, sample.timestamp) : Math.max(lastTs + 1 / 120, sample.timestamp);
        lastTs = ts;
        await vSource.add(ts, dur);
      } finally {
        sample.close();
      }

      // Interleave audio chunks up to the current video timestamp!
      while (aSource && audioIdx < audioChunks.length && audioCursor <= ts + 0.5) {
        const ch = audioChunks[audioIdx++];
        await aSource.add(ch);
        audioCursor += ch.duration;
      }

      idx++;
      if (idx % 12 === 0) {
        onProgress?.(Math.min(1, ts / totalDur));
        await yieldMacrotask();
      }
    }

    // Flush any remaining audio chunk tail (within video duration).
    while (aSource && audioIdx < audioChunks.length) {
      await aSource.add(audioChunks[audioIdx++]);
    }

    vSource.close();
    aSource?.close();
    await output.finalize();
    if (!output.target.buffer) throw new Error('Re-encode produced an empty buffer.');
    return output.target.buffer;
  } finally {
    input.dispose();
  }
}

export async function renderSupermosh(
  clips: ClipItem[],
  ranges: MoshRange[],
  options: RenderOptions,
  onProgress: (p: number, stage: string) => void
): Promise<RenderResult> {
  if (!isWebCodecsSupported()) {
    throw new Error('WebCodecs is not supported in this browser. Please use Chrome, Edge, or Brave.');
  }
  if (clips.length === 0) throw new Error('Upload at least one video or image first.');

  const [w, h] = chooseDims(clips[0].width, clips[0].height, options.maxSize);
  let decoderConfig: VideoDecoderConfig | null = null;
  const allPkts: EncodedPacket[] = [];
  const exactClipDurations: number[] = [];

  const exitKeyFramesByClip = computeExitKeyframeIndices(ranges, clips, TARGET_FPS);

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const base = (i / clips.length) * 0.55;
    const span = 0.55 / clips.length;
    const exitKeys = exitKeyFramesByClip[i] ?? new Set<number>();
    onProgress(base, `Preparing clip ${i + 1}/${clips.length} (${w}×${h} @ ${TARGET_FPS}fps)…`);

    const encoded =
      clip.kind === 'image'
        ? await convertImageToPackets(clip.url, w, h, clip.duration, clip.stillMotion, exitKeys, (p) =>
            onProgress(base + p * span, `Encoding image ${i + 1}/${clips.length} (${Math.round(p * 100)}%)`)
          )
        : await convertVideoToPackets(clip.file, w, h, exitKeys, (p) =>
            onProgress(base + p * span, `Converting clip ${i + 1}/${clips.length} (${Math.round(p * 100)}%)`)
          );

    if (!decoderConfig) decoderConfig = encoded.decoderConfig;
    exactClipDurations.push(encoded.durationSec);
    for (const p of encoded.pkts) allPkts.push(p);
  }

  if (!decoderConfig || allPkts.length === 0) {
    throw new Error('No video packets were produced.');
  }

  onProgress(0.58, 'Splicing H.264 packets…');
  const motionBins = computeMotionBins(allPkts, 96);
  const exactRanges = remapRangesToExactDurations(ranges, clips, exactClipDurations);
  const { pkts: repkts, droppedKeyFrames } = applySupermoshRanges(allPkts, exactRanges, options.seed);
  const rawMp4Buf = await muxPacketsToMp4Buffer(repkts, decoderConfig, (p) =>
    onProgress(0.60 + p * 0.14, 'Muxing datamoshed MP4…')
  );
  const totalDur = repkts.reduce((s, p) => s + p.duration, 0);

  let audioBuffer: AudioBuffer | null = null;
  let audioLabel = options.compatPass ? 'Muted' : 'Muted (raw splice)';
  if (options.compatPass && options.audioMode !== 'mute') {
    onProgress(0.75, 'Syncing audio / generating track…');
    try {
      const built = await buildSyncedAudioBuffer(
        clips,
        exactClipDurations,
        exactRanges,
        totalDur,
        options.seed,
        options.audioMode
      );
      audioBuffer = built.audioBuffer;
      audioLabel = built.label;
    } catch {
      audioLabel = 'No audio';
    }
  }

  let finalBuf = rawMp4Buf;
  let isRawOnly = !options.compatPass;
  if (options.compatPass) {
    onProgress(0.80, 'Finalizing playable MP4 + audio…');
    try {
      finalBuf = await reEncodeWithOptionalAudio(rawMp4Buf, w, h, audioBuffer, (p) =>
        onProgress(0.80 + p * 0.19, `Finalizing MP4 (${Math.round(p * 100)}%)`)
      );
    } catch {
      if (audioBuffer) {
        try {
          finalBuf = await reEncodeWithOptionalAudio(rawMp4Buf, w, h, null, (p) =>
            onProgress(0.85 + p * 0.14, `Finalizing MP4 (${Math.round(p * 100)}%)`)
          );
          audioLabel = 'Video only (AAC unsupported)';
        } catch {
          finalBuf = rawMp4Buf;
          isRawOnly = true;
          audioLabel = 'Raw mosh (no audio)';
        }
      } else {
        finalBuf = rawMp4Buf;
        isRawOnly = true;
      }
    }
  }

  const mp4Blob = new Blob([finalBuf], { type: 'video/mp4' });
  const rawMp4Blob = new Blob([rawMp4Buf], { type: 'video/mp4' });
  onProgress(1, 'Done');

  return {
    mp4Blob,
    mp4Url: URL.createObjectURL(mp4Blob),
    rawMp4Blob,
    rawMp4Url: URL.createObjectURL(rawMp4Blob),
    width: w,
    height: h,
    durationSec: totalDur,
    frameCount: repkts.length,
    droppedKeyFrames,
    exactClipDurations,
    motionBins,
    isRawOnly,
    audioLabel,
  };
}

export type EffectPreviewMap = Partial<Record<MoshEffect, string[]>>;

export async function generateEffectPreviews(
  onPartial?: (map: EffectPreviewMap) => void
): Promise<EffectPreviewMap> {
  if (!isWebCodecsSupported()) return {};

  const w = 160;
  const h = 96;
  const fps = 15;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return {};

  const encodeScene = async (scene: 0 | 1): Promise<EncodedMedia> => {
    const src = new CanvasSource(canvas, {
      codec: 'avc',
      fullCodecString: 'avc1.42c02a',
      quality: new Quality('medium'),
      keyFrameInterval: 999999,
    });
    const out = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    out.addVideoTrack(src);
    await out.start();
    for (let i = 0; i < 12; i++) {
      if (scene === 0) {
        ctx.fillStyle = '#181818';
        ctx.fillRect(0, 0, w, h);
        for (let b = 0; b < 5; b++) {
          ctx.fillStyle = ['#ff4d4d', '#ffd43b', '#51cf66', '#339af0', '#cc5de8'][b];
          ctx.fillRect(((i * 11 + b * 32) % (w + 30)) - 20, b * 19, 28, 17);
        }
      } else {
        ctx.fillStyle = '#f2f2ef';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#151514';
        ctx.beginPath();
        ctx.arc(w / 2 + Math.cos(i * 0.55) * 44, h / 2 + Math.sin(i * 0.7) * 24, 24, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ff6b35';
        ctx.fillRect(0, (i * 9) % h, w, 12);
      }
      await src.add(i / fps, 1 / fps, { keyFrame: i === 0 });
    }
    src.close();
    await out.finalize();
    const input = new Input({ formats: VIDEO_FORMATS, source: new BufferSource(out.target.buffer!) });
    try {
      const track = (await input.getPrimaryVideoTrack())!;
      const decoderConfig = (await track.getDecoderConfig())!;
      const sink = new EncodedPacketSink(track);
      const pkts: EncodedPacket[] = [];
      for await (const p of sink.packets()) {
        pkts.push(new EncodedPacket(p.data, p.type, pkts.length / fps, 1 / fps));
      }
      return { pkts, decoderConfig, durationSec: 12 / fps };
    } finally {
      input.dispose();
    }
  };

  const a = await encodeScene(0);
  const b = await encodeScene(1);
  const basePkts = [...a.pkts, ...b.pkts];
  const map: EffectPreviewMap = {};

  for (const meta of MOSH_EFFECTS) {
    const { pkts } = applySupermoshRanges(
      basePkts,
      [{ id: 'pv', startSec: 0.6, endSec: 1.5, effect: meta.value, intensity: 0.85 }],
      1337
    );
    const rawBuf = await muxPacketsToMp4Buffer(pkts, a.decoderConfig);
    const frames: string[] = [];
    const inp = new Input({ formats: VIDEO_FORMATS, source: new BufferSource(rawBuf) });
    try {
      const trk = await inp.getPrimaryVideoTrack();
      if (trk) {
        const sink = new VideoSampleSink(trk);
        let idx = 0;
        for await (const s of sink.samples()) {
          try {
            if (idx >= 8 && idx % 3 === 0 && frames.length < 5) {
              ctx.drawImage(s.toCanvasImageSource(), 0, 0, w, h);
              const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
              frames.push(URL.createObjectURL(blob));
            }
          } finally {
            s.close();
          }
          idx++;
        }
      }
    } catch {
      // skip if one synthetic preview hiccups
    } finally {
      inp.dispose();
    }
    if (frames.length > 0) {
      map[meta.value] = frames;
      onPartial?.({ ...map });
    }
  }
  return map;
}
