import type { ClipItem, MoshRange } from './types';

export interface ClipSpan {
  clip: ClipItem;
  index: number;
  startSec: number;
  endSec: number;
}

export interface PackedRange {
  range: MoshRange;
  lane: number;
}

/** Computes exact sequential clip spans and cut boundaries. */
export function computeClipSpans(clips: ClipItem[]): {
  spans: ClipSpan[];
  cuts: number[];
  totalSec: number;
} {
  const spans: ClipSpan[] = [];
  const cuts: number[] = [];
  let cursor = 0;
  for (let i = 0; i < clips.length; i++) {
    const dur = Math.max(0.1, Number.isFinite(clips[i].duration) ? clips[i].duration : 1);
    const startSec = cursor;
    const endSec = cursor + dur;
    if (i > 0) cuts.push(startSec);
    spans.push({ clip: clips[i], index: i, startSec, endSec });
    cursor = endSec;
  }
  return { spans, cuts, totalSec: cursor };
}

/** Clamps all mosh ranges cleanly inside `[0, totalSec]` with safe minimum duration. */
export function clampRangesToDuration(
  ranges: MoshRange[],
  totalSec: number,
  minLen = 0.1
): MoshRange[] {
  if (totalSec <= 0) return [];
  const effMin = Math.min(minLen, totalSec);
  return ranges.map((r) => {
    const rawS = Number.isFinite(r.startSec) ? r.startSec : 0;
    const rawE = Number.isFinite(r.endSec) ? r.endSec : totalSec;
    const startSec = Math.max(0, Math.min(totalSec - effMin, rawS));
    const endSec = Math.max(startSec + effMin, Math.min(totalSec, rawE));
    const intensity = Number.isFinite(r.intensity)
      ? Math.max(0.1, Math.min(1, r.intensity))
      : 0.75;
    return { ...r, startSec, endSec, intensity };
  });
}

/**
 * Greedily packs overlapping mosh ranges into non-overlapping vertical lanes
 * so every single range remains visible, clickable, and draggable!
 */
export function packRangeLanes(ranges: MoshRange[]): {
  packed: PackedRange[];
  laneCount: number;
} {
  const sorted = [...ranges].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const laneEnds: number[] = [];
  const packed: PackedRange[] = [];

  for (const r of sorted) {
    const start = Number.isFinite(r.startSec) ? r.startSec : 0;
    const end = Number.isFinite(r.endSec) ? Math.max(start, r.endSec) : start;
    let assigned = -1;
    for (let li = 0; li < laneEnds.length; li++) {
      // Tiny epsilon prevents adjacent touching ranges from jumping lanes needlessly.
      if (start >= laneEnds[li] - 0.001) {
        assigned = li;
        break;
      }
    }
    if (assigned === -1) {
      assigned = laneEnds.length;
      laneEnds.push(end);
    } else {
      laneEnds[assigned] = end;
    }
    packed.push({ range: r, lane: assigned });
  }
  return { packed, laneCount: Math.max(1, laneEnds.length) };
}

/**
 * Remaps ranges from UI timeline coordinates (`clips` metadata durations)
 * onto exact encoded CFR packet coordinates (`exactClipDurations`) so cuts
 * and mosh ranges stay 100% locked across any number of clips.
 */
export function remapRangesToExactDurations(
  ranges: MoshRange[],
  clips: ClipItem[],
  exactClipDurations: number[]
): MoshRange[] {
  if (clips.length === 0 || exactClipDurations.length !== clips.length) return ranges;

  const uiEdges: number[] = [0];
  const exEdges: number[] = [0];
  for (let i = 0; i < clips.length; i++) {
    const uiDur = Math.max(0.1, Number.isFinite(clips[i].duration) ? clips[i].duration : 1);
    const exDur = Math.max(
      1 / 30,
      Number.isFinite(exactClipDurations[i]) ? exactClipDurations[i] : uiDur
    );
    uiEdges.push(uiEdges[i] + uiDur);
    exEdges.push(exEdges[i] + exDur);
  }
  const uiTotal = uiEdges[uiEdges.length - 1];
  const exTotal = exEdges[exEdges.length - 1];

  const mapTime = (t: number): number => {
    if (!Number.isFinite(t) || t <= 0) return 0;
    if (t >= uiTotal) return exTotal;
    for (let i = 0; i < clips.length; i++) {
      const a = uiEdges[i];
      const b = uiEdges[i + 1];
      if (t <= b || i === clips.length - 1) {
        const span = Math.max(1e-6, b - a);
        const frac = Math.max(0, Math.min(1, (t - a) / span));
        return exEdges[i] + frac * (exEdges[i + 1] - exEdges[i]);
      }
    }
    return exTotal;
  };

  return clampRangesToDuration(
    ranges.map((r) => ({
      ...r,
      startSec: mapTime(r.startSec),
      endSec: mapTime(r.endSec),
    })),
    exTotal,
    1 / 30
  );
}

/**
 * Computes per-clip local frame indices where a clean recovery keyframe should be forced
 * so H.264 P-frame corruption from a range stops cleanly at `range.endSec` instead of
 * bleeding into untouched portions of the clip (or subsequent clips).
 */
export function computeExitKeyframeIndices(
  ranges: MoshRange[],
  clips: ClipItem[],
  fps = 30
): Set<number>[] {
  const perClip = clips.map(() => new Set<number>());
  if (clips.length === 0 || ranges.length === 0) return perClip;

  const edges: number[] = [0];
  for (let i = 0; i < clips.length; i++) {
    const dur = Math.max(0.1, Number.isFinite(clips[i].duration) ? clips[i].duration : 1);
    edges.push(edges[i] + dur);
  }
  const totalUi = edges[edges.length - 1];
  const eps = 1 / fps;

  for (const r of ranges) {
    if (r.cleanExit === false) continue;
    if (!Number.isFinite(r.startSec) || !Number.isFinite(r.endSec) || r.endSec <= r.startSec) {
      continue;
    }
    const end = r.endSec;
    if (end <= eps || end >= totalUi - eps) continue;

    // Skip if another range covers or immediately continues at this exit timestamp.
    const continuedByOther = ranges.some(
      (o) =>
        o.id !== r.id &&
        Number.isFinite(o.startSec) &&
        Number.isFinite(o.endSec) &&
        o.endSec > o.startSec &&
        o.startSec <= end + eps * 0.5 &&
        o.endSec > end + eps * 0.5
    );
    if (continuedByOther) continue;

    // Locate which clip contains `end`.
    for (let i = 0; i < clips.length; i++) {
      const a = edges[i];
      const b = edges[i + 1];
      if (end > a + eps * 0.5 && end < b - eps * 0.5) {
        const localFrac = (end - a) / Math.max(1e-6, b - a);
        const estFrameCount = Math.max(2, Math.round((b - a) * fps));
        const localIdx = Math.round(localFrac * estFrameCount);
        if (localIdx > 0 && localIdx < estFrameCount) {
          perClip[i].add(localIdx);
        }
        break;
      }
    }
  }
  return perClip;
}

/** Returns nearest snap target within `thresholdSec`, or null if none. */
export function findSnapTarget(
  sec: number,
  targets: number[],
  thresholdSec: number
): number | null {
  let best: number | null = null;
  let bestDist = thresholdSec;
  for (const t of targets) {
    const d = Math.abs(sec - t);
    if (d <= bestDist) {
      bestDist = d;
      best = t;
    }
  }
  return best;
}

/** Generates clean adaptive ruler tick positions for any timeline duration and zoom level. */
export function computeRulerTicks(totalSec: number, pxPerSec: number): number[] {
  const safeTotal = Math.max(0.1, totalSec);
  const minPxPerTick = 58;
  const candidates = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
  let step = candidates[candidates.length - 1];
  for (const c of candidates) {
    if (c * Math.max(1, pxPerSec) >= minPxPerTick) {
      step = c;
      break;
    }
  }
  const ticks: number[] = [];
  const count = Math.ceil(safeTotal / step);
  for (let i = 0; i <= count && ticks.length < 400; i++) {
    const t = Number((i * step).toFixed(3));
    if (t <= safeTotal + 0.0001) ticks.push(Math.min(safeTotal, t));
  }
  return ticks;
}

export function formatTime(sec: number, precise = false): string {
  const s = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  if (precise) {
    const rounded = Math.round(s * 100) / 100;
    if (rounded >= 60) {
      const m = Math.floor(rounded / 60);
      const rem = rounded - m * 60;
      return `${m}:${rem.toFixed(2).padStart(5, '0')}`;
    }
    return `${rounded.toFixed(2)}s`;
  }
  const rounded = Math.round(s * 10) / 10;
  if (rounded >= 60) {
    const m = Math.floor(rounded / 60);
    const rem = rounded - m * 60;
    return `${m}:${Math.round(rem).toString().padStart(2, '0')}`;
  }
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}s`;
}
