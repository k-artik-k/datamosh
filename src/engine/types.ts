export type MoshEffect =
  | 'classic-melt'
  | 'echo-melt'
  | 'glide'
  | 'bloom'
  | 'water-bloom'
  | 'freeze-drift'
  | 'stretch'
  | 'pulse'
  | 'heartbeat'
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

export type AudioMode =
  | 'auto'
  | 'original'
  | 'vhs'
  | 'bitcrush'
  | 'drone'
  | 'stutter'
  | 'mute';

export interface AudioStyleMeta {
  value: AudioMode;
  label: string;
  desc: string;
}

export const AUDIO_STYLES: AudioStyleMeta[] = [
  {
    value: 'auto',
    label: 'Auto (original + subtle FX)',
    desc: 'Keeps real video audio (or soft ambient bed for silent/image clips) with gentle glitch ticks.',
  },
  {
    value: 'original',
    label: 'Original only (clean)',
    desc: 'Keeps your original video audio untouched with zero added glitch FX.',
  },
  {
    value: 'vhs',
    label: 'VHS Tape Hiss',
    desc: 'Warm analog hiss, slow wobble, subtle muffled dropouts, and tracking crackle.',
  },
  {
    value: 'bitcrush',
    label: '8-bit Bitcrush',
    desc: 'Chunky lo-fi sample-rate hold and gritty digital crunch synced to mosh ranges.',
  },
  {
    value: 'drone',
    label: 'Dark Sub Drone',
    desc: 'Low pulsing cinematic bass drone with filtered industrial rumble and cut thumps.',
  },
  {
    value: 'stutter',
    label: 'Glitch Beat / Stutter',
    desc: 'Rhythmic micro-chops, reversed buffer grains, and crisp stereo clicks on ranges.',
  },
  {
    value: 'mute',
    label: 'Mute',
    desc: 'Silent video output with no audio track.',
  },
];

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
    value: 'echo-melt',
    label: 'Echo Melt (Cut Bloom)',
    desc: 'Drops cut keyframes and repeats incoming motion deltas for explosive scene morphs.',
  },
  {
    value: 'glide',
    label: 'Glide (Supermosh)',
    desc: 'Repeats one smooth motion P-frame across the range for liquid trails.',
  },
  {
    value: 'bloom',
    label: 'Bloom (P-Frame Repeat)',
    desc: 'Picks the strongest motion P-frame and duplicates it in a burst.',
  },
  {
    value: 'water-bloom',
    label: 'Water Bloom',
    desc: 'Soft periodic micro-repeats rippling forward through motion.',
  },
  {
    value: 'freeze-drift',
    label: 'Freeze Drift',
    desc: 'Holds pixels almost still while slowly leaking motion vectors for dreamy melting.',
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
    value: 'heartbeat',
    label: 'Heartbeat',
    desc: 'Alternates crisp real motion with double-time smear surges on a hypnotic pulse.',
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
    desc: 'Swaps adjacent pairs or small groups of P-frames.',
  },
  {
    value: 'jiggle',
    label: 'Jiggle',
    desc: 'Jitters delta frame offsets randomly around each position (uses Shuffle look).',
  },
  {
    value: 'random',
    label: 'Random Scramble',
    desc: 'Scrambles delta frame order inside the range (uses Shuffle look).',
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
