import type { AudioMode, ClipItem, MoshRange } from './types';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => {
        clearTimeout(id);
        resolve(v);
      },
      (e) => {
        clearTimeout(id);
        reject(e);
      }
    );
  });
}

function synthBed(
  left: Float32Array,
  right: Float32Array,
  s0: number,
  s1: number,
  ci: number,
  sampleRate: number,
  style: AudioMode,
  rng: () => number
) {
  const baseFreq = 55 * Math.pow(2, ((ci * 5) % 12) / 12);
  let lpL = 0;
  let lpR = 0;
  for (let i = s0; i < s1; i++) {
    const t = i / sampleRate;
    const local = (i - s0) / Math.max(1, s1 - s0);
    const env = Math.min(1, local * 18) * Math.min(1, (1 - local) * 18);
    if (style === 'vhs') {
      // Warm analog tape hiss + subtle wow/flutter hum
      const nL = rng() * 2 - 1;
      const nR = rng() * 2 - 1;
      lpL += 0.14 * (nL - lpL);
      lpR += 0.14 * (nR - lpR);
      const flutter = Math.sin(t * Math.PI * 2 * (baseFreq + Math.sin(t * 5.2) * 1.6)) * 0.045;
      const hiss = 0.06;
      const crackle = rng() < 0.0007 ? (rng() * 2 - 1) * 0.25 : 0;
      left[i] += (lpL * hiss + flutter + crackle) * env;
      right[i] += (lpR * hiss + flutter * 0.92 - crackle * 0.7) * env;
    } else if (style === 'bitcrush') {
      // Gritty arcade pulse wave drone
      const lfo = 1 + 0.015 * Math.sin(t * 6);
      const sq = Math.sin(t * Math.PI * 2 * baseFreq * lfo) >= 0 ? 1 : -1;
      const fifth = Math.sin(t * Math.PI * 2 * baseFreq * 1.5) >= 0 ? 1 : -1;
      const stepEnv = Math.floor(t * 6) % 2 === 0 ? 1 : 0.45;
      left[i] += (sq * 0.055 + fifth * 0.025) * stepEnv * env;
      right[i] += (sq * 0.05 + fifth * 0.03) * stepEnv * env;
    } else if (style === 'drone') {
      // Dark cinematic sub harmonic drone + filtered industrial rumble
      const pulse = 0.45 + 0.55 * Math.sin(t * Math.PI * 2 * 0.75);
      const sub = Math.sin(t * Math.PI * 2 * 41.2) * 0.19 * pulse;
      const sub2 = Math.sin(t * Math.PI * 2 * (41.2 * 1.503)) * 0.08;
      const rumble = rng() * 2 - 1;
      lpL += 0.025 * (rumble - lpL);
      lpR += 0.025 * ((rng() * 2 - 1) - lpR);
      left[i] += (sub + sub2 + lpL * 0.12) * env;
      right[i] += (sub + sub2 * 0.9 + lpR * 0.12) * env;
    } else if (style === 'stutter') {
      // Tight rhythmic percussive synth bed
      const beat = t * 4;
      const phase = beat - Math.floor(beat);
      const kick = Math.exp(-phase * 14) * Math.sin(phase * Math.PI * 2 * 65) * 0.16;
      const hat = Math.exp(-phase * 38) * (rng() * 2 - 1) * (Math.floor(beat) % 2 === 1 ? 0.08 : 0.025);
      const tone = Math.sin(t * Math.PI * 2 * baseFreq * 2) * 0.03 * (phase < 0.35 ? 1 : 0);
      left[i] += (kick + hat + tone) * env;
      right[i] += (kick + hat * 0.85 - tone * 0.7) * env;
    } else {
      // Default 'auto' subtle ambient bed
      const pulse = 0.55 + 0.45 * Math.sin(t * Math.PI * 2 * 1.5);
      const sub = Math.sin(t * Math.PI * 2 * baseFreq) * 0.085 * pulse;
      const fifth = Math.sin(t * Math.PI * 2 * baseFreq * 1.5) * 0.025;
      const vinyl = (rng() * 2 - 1) * 0.008;
      left[i] += (sub + fifth + vinyl) * env;
      right[i] += (sub + fifth * 0.9 - vinyl * 0.6) * env;
    }
  }
}

function applyRangeAudioFx(
  left: Float32Array,
  right: Float32Array,
  s0: number,
  s1: number,
  r: MoshRange,
  sampleRate: number,
  style: AudioMode,
  rng: () => number
) {
  const inten = Math.max(0.1, Math.min(1, Number.isFinite(r.intensity) ? r.intensity : 0.75));
  const span = s1 - s0;
  if (span <= 0) return;

  if (style === 'vhs') {
    // Slow tape dropout + tracking crackle + mild low-pass muffle
    let lpL = 0;
    let lpR = 0;
    const cutoff = Math.max(0.06, 0.25 - inten * 0.16);
    for (let i = s0; i < s1; i++) {
      const t = i / sampleRate;
      const dip = 0.7 + 0.3 * Math.sin(t * Math.PI * 2 * (3 + inten * 5));
      lpL += cutoff * (left[i] * dip - lpL);
      lpR += cutoff * (right[i] * dip - lpR);
      const crackle = rng() < 0.0018 + inten * 0.003 ? (rng() * 2 - 1) * (0.14 + inten * 0.18) : 0;
      const hiss = (rng() * 2 - 1) * (0.015 + inten * 0.03);
      left[i] = lpL + crackle + hiss;
      right[i] = lpR - crackle * 0.8 + hiss;
    }
    return;
  }

  if (style === 'bitcrush') {
    const levels = Math.max(4, Math.round(40 * Math.pow(1 - inten * 0.85, 2)));
    const hold = 3 + Math.round(inten * 18);
    let hl = 0;
    let hr = 0;
    for (let i = s0; i < s1; i++) {
      if ((i - s0) % hold === 0) {
        hl = Math.round(left[i] * levels) / levels;
        hr = Math.round(right[i] * levels) / levels;
      }
      left[i] = left[i] * 0.15 + hl * 0.85;
      right[i] = right[i] * 0.15 + hr * 0.85;
    }
    return;
  }

  if (style === 'drone') {
    // Deep saturating rumble swell across the mosh range
    for (let i = s0; i < s1; i++) {
      const local = (i - s0) / Math.max(1, span);
      const env = Math.sin(local * Math.PI);
      const t = i / sampleRate;
      const growl =
        (Math.sin(t * Math.PI * 2 * 52) * 0.22 +
          Math.sin(t * Math.PI * 2 * (52 + inten * 18)) * 0.11) *
        env *
        (0.45 + inten * 0.55);
      const crush = Math.tanh((left[i] + growl) * (1.2 + inten * 1.1));
      const crushR = Math.tanh((right[i] + growl * 0.94) * (1.2 + inten * 1.1));
      left[i] = crush * 0.85;
      right[i] = crushR * 0.85;
    }
    return;
  }

  if (style === 'stutter') {
    // Aggressive chop / reverse grain stutter + sharp stereo clicks
    const grainLen = Math.max(900, Math.round(sampleRate * (0.04 + (1 - inten) * 0.055)));
    const srcL = left.slice(s0, Math.min(s1, s0 + grainLen));
    const srcR = right.slice(s0, Math.min(s1, s0 + grainLen));
    const reverseGrain = r.effect === 'reverse' || r.effect === 'invert-pairs' || r.effect === 'heartbeat';
    for (let i = s0; i < s1; i++) {
      const k = i - s0;
      const gi = k % srcL.length;
      const idx = reverseGrain ? srcL.length - 1 - gi : gi;
      const gate = Math.floor(k / (srcL.length / 2)) % 3 === 2 && inten > 0.5 ? 0.15 : 1;
      left[i] = (left[i] * 0.25 + srcL[idx] * 0.75) * gate;
      right[i] = (right[i] * 0.25 + srcR[idx] * 0.75) * gate;
    }
    const step = Math.max(1800, Math.round(sampleRate * (0.14 - inten * 0.07)));
    for (let pos = s0; pos < s1; pos += step) {
      const tickLen = Math.min(s1 - pos, 500);
      const pitch = 900 + rng() * 1800;
      const pan = rng() * 0.8 + 0.1;
      for (let k = 0; k < tickLen; k++) {
        const s = Math.sin((k / sampleRate) * Math.PI * 2 * pitch) * Math.exp(-k / 75) * (0.07 + inten * 0.1);
        left[pos + k] += s * (1 - pan);
        right[pos + k] += s * pan;
      }
    }
    return;
  }

  // Default 'auto': subtle stutter + mild crush + tiny ticks
  const doStutter =
    r.effect === 'bloom' ||
    r.effect === 'echo-melt' ||
    r.effect === 'pulse' ||
    r.effect === 'heartbeat' ||
    r.effect === 'overlap' ||
    r.effect === 'glide' ||
    r.effect === 'jiggle';
  if (doStutter && span > 4096) {
    const sliceLen = Math.max(1200, Math.round(sampleRate * (0.045 + (1 - inten) * 0.075)));
    const grainL = left.slice(s0, Math.min(s1, s0 + sliceLen));
    const grainR = right.slice(s0, Math.min(s1, s0 + sliceLen));
    const wet = 0.25 + inten * 0.45;
    for (let i = s0; i < s1; i++) {
      const gi = (i - s0) % grainL.length;
      left[i] = left[i] * (1 - wet) + grainL[gi] * wet;
      right[i] = right[i] * (1 - wet) + grainR[gi] * wet;
    }
  }

  const levels = Math.max(8, Math.round(256 * Math.pow(1 - inten * 0.85, 2)));
  const hold = 1 + Math.round(inten * 10);
  const crushWet = 0.2 + inten * 0.5;
  let hl = 0;
  let hr = 0;
  for (let i = s0; i < s1; i++) {
    if ((i - s0) % hold === 0) {
      hl = Math.round(left[i] * levels) / levels;
      hr = Math.round(right[i] * levels) / levels;
    }
    left[i] = left[i] * (1 - crushWet) + hl * crushWet;
    right[i] = right[i] * (1 - crushWet) + hr * crushWet;
  }

  const step = Math.max(2205, Math.round(sampleRate * (0.19 - inten * 0.09)));
  for (let pos = s0; pos < s1; pos += step) {
    const tickLen = Math.min(s1 - pos, 600);
    const pitch = 680 + rng() * 1100;
    const pan = rng() * 0.6 + 0.2;
    for (let k = 0; k < tickLen; k++) {
      const env = Math.exp(-k / 95) * (0.04 + inten * 0.075);
      const s = Math.sin((k / sampleRate) * Math.PI * 2 * pitch) * env;
      left[pos + k] += s * (1 - pan);
      right[pos + k] += s * pan;
    }
  }
}

const STYLE_LABELS: Record<AudioMode, string> = {
  auto: 'Original + glitch FX',
  original: 'Original audio',
  vhs: 'VHS tape audio',
  bitcrush: '8-bit bitcrush audio',
  drone: 'Sub drone audio',
  stutter: 'Stutter beat audio',
  mute: 'Muted',
};

/**
 * Builds a sample-accurate stereo AudioBuffer using exact encoded clip durations
 * so audio, cuts, and mosh ranges stay 100% locked with zero drift!
 */
export async function buildSyncedAudioBuffer(
  clips: ClipItem[],
  exactClipDurations: number[],
  ranges: MoshRange[],
  totalSec: number,
  seed: number,
  style: AudioMode = 'auto',
  sampleRate = 48000
): Promise<{ audioBuffer: AudioBuffer; label: string }> {
  const safeSec = Math.max(0.25, totalSec);
  const totalSamples = Math.max(1, Math.round(safeSec * sampleRate));
  const offline = new OfflineAudioContext(2, totalSamples, sampleRate);
  const outBuf = offline.createBuffer(2, totalSamples, sampleRate);
  const left = outBuf.getChannelData(0);
  const right = outBuf.getChannelData(1);

  let realCount = 0;
  let synthCount = 0;
  const rng = mulberry32(seed + 4242);

  let cursorSec = 0;
  for (let ci = 0; ci < clips.length; ci++) {
    const clip = clips[ci];
    const clipDur = Math.max(0.05, exactClipDurations[ci] ?? clip.duration);
    const s0 = Math.round(cursorSec * sampleRate);
    const len = Math.max(1, Math.round(clipDur * sampleRate));
    const s1 = Math.min(totalSamples, s0 + len);

    let decodedReal = false;
    if (clip.kind === 'video' && clip.file.size <= 60 * 1024 * 1024) {
      try {
        const buf = await withTimeout(clip.file.arrayBuffer(), 4000);
        const audioBuf = await withTimeout(offline.decodeAudioData(buf), 5000);
        const srcRate = audioBuf.sampleRate;
        const ch0 = audioBuf.getChannelData(0);
        const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
        const outLen = s1 - s0;
        const maxSrcIdx = ch0.length - 1;
        const fade = Math.min(64, Math.floor(outLen / 2));
        for (let i = 0; i < outLen; i++) {
          const pos = (i * srcRate) / sampleRate;
          const si = Math.floor(pos);
          if (si > maxSrcIdx) break;
          const frac = pos - si;
          const ni = si < maxSrcIdx ? si + 1 : si;
          const g =
            i < fade
              ? i / Math.max(1, fade)
              : i >= outLen - fade
                ? (outLen - 1 - i) / Math.max(1, fade)
                : 1;
          const vl = ch0[si] * (1 - frac) + ch0[ni] * frac;
          const vr = ch1[si] * (1 - frac) + ch1[ni] * frac;
          left[s0 + i] += vl * 0.9 * g;
          right[s0 + i] += vr * 0.9 * g;
        }
        decodedReal = ch0.length > srcRate * 0.05;
      } catch {
        // Silent video or unsupported codec -> fall back to style bed unless 'original'
      }
    }

    if (decodedReal) {
      realCount++;
      // Layer subtle texture under real audio for stylistic modes
      if (style === 'vhs' || style === 'drone' || style === 'stutter') {
        const tmpL = new Float32Array(s1 - s0);
        const tmpR = new Float32Array(s1 - s0);
        synthBed(tmpL, tmpR, 0, s1 - s0, ci, sampleRate, style, rng);
        const mix = style === 'drone' ? 0.55 : 0.35;
        for (let i = s0; i < s1; i++) {
          left[i] += tmpL[i - s0] * mix;
          right[i] += tmpR[i - s0] * mix;
        }
      }
    } else if (style !== 'original') {
      synthCount++;
      synthBed(left, right, s0, s1, ci, sampleRate, style, rng);
    }

    // Subtle cut thump (skip in clean 'original' mode)
    if (style !== 'original' && ci > 0 && s0 + 900 < totalSamples) {
      const thumpAmp = style === 'drone' ? 0.28 : style === 'stutter' ? 0.22 : 0.14;
      for (let k = 0; k < 900; k++) {
        const decay = Math.exp(-k / (style === 'drone' ? 240 : 160));
        const freq = style === 'drone' ? 85 : 140;
        const tone = Math.sin((k / sampleRate) * Math.PI * 2 * freq) * thumpAmp * decay;
        left[s0 + k] += tone;
        right[s0 + k] += tone;
      }
    }

    cursorSec += clipDur;
  }

  if (style !== 'original') {
    for (const r of ranges) {
      if (!Number.isFinite(r.startSec) || !Number.isFinite(r.endSec) || r.endSec <= r.startSec) {
        continue;
      }
      const s0 = Math.max(0, Math.min(totalSamples - 1, Math.round(r.startSec * sampleRate)));
      const s1 = Math.max(s0 + 1, Math.min(totalSamples, Math.round(r.endSec * sampleRate)));
      applyRangeAudioFx(left, right, s0, s1, r, sampleRate, style, rng);
    }
  }

  for (let i = 0; i < totalSamples; i++) {
    left[i] = Math.tanh(left[i]);
    right[i] = Math.tanh(right[i]);
  }

  let label = STYLE_LABELS[style] ?? 'Audio';
  if (style === 'auto') {
    label =
      realCount > 0 && synthCount > 0
        ? 'Original + glitch audio'
        : synthCount > 0
          ? 'Generated glitch audio'
          : 'Original + synced FX';
  } else if (style === 'original' && realCount === 0) {
    label = 'Silent (no original audio)';
  }

  return { audioBuffer: outBuf, label };
}

/** Slices an AudioBuffer into 1-second chunks for deadlock-free MP4 interleaving. */
export function sliceAudioBufferChunks(src: AudioBuffer, chunkSec = 1.0): AudioBuffer[] {
  const sr = src.sampleRate;
  const chCount = src.numberOfChannels;
  const total = src.length;
  const chunkLen = Math.max(1024, Math.round(sr * chunkSec));
  const out: AudioBuffer[] = [];
  const ctx = new OfflineAudioContext(chCount, chunkLen, sr);
  for (let off = 0; off < total; off += chunkLen) {
    const len = Math.min(chunkLen, total - off);
    // Avoid degenerate tiny tail chunks (< ~5ms at 48kHz) that can trip AAC encoders.
    if (len < 256 && out.length > 0) break;
    const piece = ctx.createBuffer(chCount, len, sr);
    for (let c = 0; c < chCount; c++) {
      piece.copyToChannel(src.getChannelData(c).subarray(off, off + len), c);
    }
    out.push(piece);
  }
  return out;
}

/** Plays an instant 2.4-second audition of the selected audio style using Web Audio. */
let activePreviewCtx: AudioContext | null = null;
export function previewAudioStyle(style: AudioMode, seed: number): void {
  if (activePreviewCtx) {
    void activePreviewCtx.close();
    activePreviewCtx = null;
  }
  if (style === 'mute' || style === 'original') return;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  const ctx = new AudioCtx();
  activePreviewCtx = ctx;
  const sr = ctx.sampleRate;
  const sec = 2.4;
  const len = Math.round(sr * sec);
  const buf = ctx.createBuffer(2, len, sr);
  const left = buf.getChannelData(0);
  const right = buf.getChannelData(1);
  const rng = mulberry32(seed + 4242);

  synthBed(left, right, 0, len, 0, sr, style, rng);
  applyRangeAudioFx(
    left,
    right,
    Math.round(sr * 0.6),
    Math.round(sr * 1.9),
    { id: 'pv', startSec: 0.6, endSec: 1.9, effect: 'pulse', intensity: 0.8 },
    sr,
    style,
    rng
  );
  for (let i = 0; i < len; i++) {
    left[i] = Math.tanh(left[i]);
    right[i] = Math.tanh(right[i]);
  }

  const src = ctx.createBufferSource();
  src.buffer = buf;
  const gain = ctx.createGain();
  gain.gain.value = 0.7;
  src.connect(gain);
  gain.connect(ctx.destination);
  src.onended = () => {
    if (activePreviewCtx === ctx) {
      void ctx.close();
      activePreviewCtx = null;
    }
  };
  src.start();
}
