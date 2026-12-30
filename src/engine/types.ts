export type MoshEffect =
  | 'classic-melt'
  | 'glide'
  | 'bloom'
  | 'water-bloom'
  | 'stretch'
  | 'pulse'
  | 'overlap'
  | 'reverse'
  | 'invert-pairs'
  | 'jiggle'
  | 'random'
  | 'kill-big';

export type StillMotion =
  | 'zoom-in'
  | 'zoom-out'
  | 'drift-right'
  | 'drift-left'
  | 'static';

export interface ClipItem {
  id: string;
  file: File;
  name: string;
  url: string;
  thumbUrl: string;
  kind: 'video' | 'image';
  width: number;
  height: number;
  duration: number;
  stillMotion: StillMotion;
}

export interface MoshRange {
  id: string;
  startSec: number;
  endSec: number;
  effect: MoshEffect;
  intensity: number; // 0.1..=1.0
  /** Insert a clean H.264 recovery keyframe where this range ends so glitches never bleed into clean clips. */
  cleanExit?: boolean;
}

export type AudioMode = 'auto' | 'mute';

export interface RenderOptions {
  maxSize: 480 | 720 | 1080;
  audioMode: AudioMode;
  compatPass: boolean;
  seed: number;
}

export interface RenderResult {
  mp4Blob: Blob;
  mp4Url: string;
  rawMp4Blob: Blob;
  rawMp4Url: string;
  width: number;
  height: number;
  durationSec: number;
  frameCount: number;
  droppedKeyFrames: number;
  exactClipDurations: number[];
  /** Normalized delta-packet motion energy (0..1) binned across the timeline for subtle UI feedback. */
  motionBins: number[];
  isRawOnly: boolean;
  audioLabel: string;
}

export interface EffectMeta {
  value: MoshEffect;
  label: string;
  desc: string;
}

export const MOSH_EFFECTS: EffectMeta[] = [
  {
    value: 'classic-melt',
    label: 'Classic Melt (Key Drop)',
    desc: 'Supermosh core: drops keyframes so incoming P-frames melt previous pixels.',
  },
  {
    value: 'glide',
    label: 'Glide (Supermosh)',
    desc: 'Repeats one motion P-frame continuously across the range for liquid trails.',
  },
  {
    value: 'bloom',
    label: 'Bloom (P-Frame Repeat)',
    desc: 'Picks the highest-motion P-frame and duplicates it in a burst.',
  },
  {
    value: 'water-bloom',
    label: 'Water Bloom',
    desc: 'Soft periodic micro-repeats rippling forward through motion.',
  },
  {
    value: 'stretch',
    label: 'Stretch (Supermosh)',
    desc: 'Slows and stretches P-frames across the range like Supermosh V3.',
  },
  {
    value: 'pulse',
    label: 'Pulse',
    desc: 'Rhythmic burst repeats of P-frames at fixed intervals.',
  },
  {
    value: 'overlap',
    label: 'Overlap (Echo Window)',
    desc: 'Repeats overlapping P-frame windows for stuttering echoes.',
  },
  {
    value: 'reverse',
    label: 'Reverse P-Frames',
    desc: 'Reverses delta frame order inside the range.',
  },
  {
    value: 'invert-pairs',
    label: 'Invert Pairs',
    desc: 'Swaps adjacent pairs or groups of P-frames.',
  },
  {
    value: 'jiggle',
    label: 'Jiggle',
    desc: 'Randomly jitters delta frame offsets around each position.',
  },
  {
    value: 'random',
    label: 'Random Scramble',
    desc: 'Deterministically scrambles delta frame order inside the range.',
  },
  {
    value: 'kill-big',
    label: 'Kill Big Frames',
    desc: 'Replaces large delta packets above a threshold with held frames.',
  },
];

export const STILL_MOTIONS: { value: StillMotion; label: string }[] = [
  { value: 'zoom-in', label: 'Zoom in' },
  { value: 'zoom-out', label: 'Zoom out' },
  { value: 'drift-right', label: 'Drift right' },
  { value: 'drift-left', label: 'Drift left' },
  { value: 'static', label: 'Static' },
];
