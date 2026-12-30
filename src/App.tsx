import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { EffectPicker } from './components/EffectPicker';
import { Timeline } from './components/Timeline';
import {
  generateEffectPreviews,
  isWebCodecsSupported,
  loadMediaFile,
  renderSupermosh,
  type EffectPreviewMap,
} from './engine/supermosh';
import {
  clampRangesToDuration,
  computeClipSpans,
  formatTime,
  remapRangesToExactDurations,
} from './engine/timelineMath';
import {
  STILL_MOTIONS,
  type AudioMode,
  type ClipItem,
  type MoshEffect,
  type MoshRange,
  type RenderResult,
  type StillMotion,
} from './engine/types';

const LiveMosh = lazy(() => import('./components/LiveMosh'));

function makeId(): string {
  return Math.random().toString(36).slice(2, 9);
}

export default function App() {
  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [tab, setTab] = useState<'timeline' | 'live'>('timeline');
  const [clips, setClips] = useState<ClipItem[]>([]);
  const [ranges, setRanges] = useState<MoshRange[]>([]);
  const [selectedRangeId, setSelectedRangeId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [maxSize, setMaxSize] = useState<480 | 720 | 1080>(720);
  const [compatPass, setCompatPass] = useState(true);
  const [audioMode, setAudioMode] = useState<AudioMode>('auto');
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 9999));

  const [previews, setPreviews] = useState<EffectPreviewMap>({});
  const [previewsLoading, setPreviewsLoading] = useState(false);
  const previewsStartedRef = useRef(false);
  const previewsRef = useRef<EffectPreviewMap>({});
  previewsRef.current = previews;

  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<RenderResult | null>(null);
  const [staleResult, setStaleResult] = useState(false);
  const [playheadSec, setPlayheadSec] = useState<number | null>(null);
  const hasResultRef = useRef(false);
  const clipsRef = useRef<ClipItem[]>([]);
  const rangesRef = useRef<MoshRange[]>([]);
  const resultRef = useRef<RenderResult | null>(null);
  hasResultRef.current = result !== null;
  clipsRef.current = clips;
  rangesRef.current = ranges;
  resultRef.current = result;

  const { totalSec } = computeClipSpans(clips);
  const supported = isWebCodecsSupported();

  // Keep ranges and playhead strictly clamped whenever total duration shrinks.
  useEffect(() => {
    if (totalSec <= 0) return;
    setRanges((prev) => {
      const clamped = clampRangesToDuration(prev, totalSec, 0.15);
      const changed = clamped.some(
        (r, i) => r.startSec !== prev[i].startSec || r.endSec !== prev[i].endSec
      );
      return changed ? clamped : prev;
    });
    setPlayheadSec((ph) => (ph !== null && ph > totalSec ? totalSec : ph));
  }, [totalSec]);

  // Keyboard shortcuts: Delete removes selected range, Escape deselects, Arrow keys nudge range, Space toggles preview.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (e.key === 'Escape' && selectedRangeId) {
        setSelectedRangeId(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedRangeId && !processing) {
        e.preventDefault();
        const next = ranges.filter((r) => r.id !== selectedRangeId);
        setRanges(next);
        setSelectedRangeId(next[0]?.id ?? null);
        if (hasResultRef.current) setStaleResult(true);
      } else if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        selectedRangeId &&
        totalSec > 0 &&
        !processing
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 0.5 : 0.1;
        const delta = e.key === 'ArrowLeft' ? -step : step;
        setRanges((prev) =>
          prev.map((r) => {
            if (r.id !== selectedRangeId) return r;
            const len = r.endSec - r.startSec;
            const ns = Math.max(0, Math.min(totalSec - len, r.startSec + delta));
            return { ...r, startSec: ns, endSec: ns + len };
          })
        );
        if (hasResultRef.current) setStaleResult(true);
      } else if (
        e.key === ' ' &&
        tag !== 'BUTTON' &&
        tag !== 'A' &&
        tag !== 'VIDEO' &&
        videoRef.current &&
        hasResultRef.current
      ) {
        e.preventDefault();
        const v = videoRef.current;
        if (v.paused) void v.play();
        else v.pause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedRangeId, ranges, totalSec, processing]);

  useEffect(() => {
    return () => {
      clipsRef.current.forEach((c) => URL.revokeObjectURL(c.url));
      if (resultRef.current) {
        URL.revokeObjectURL(resultRef.current.mp4Url);
        URL.revokeObjectURL(resultRef.current.rawMp4Url);
      }
      Object.values(previewsRef.current).forEach((list) =>
        list?.forEach((u) => URL.revokeObjectURL(u))
      );
    };
  }, []);

  const markDirty = useCallback(() => {
    if (hasResultRef.current) setStaleResult(true);
  }, []);

  const requestPreviews = useCallback(() => {
    if (previewsStartedRef.current) return;
    previewsStartedRef.current = true;
    setPreviewsLoading(true);
    generateEffectPreviews((partial) => {
      setPreviews(partial);
    })
      .catch(() => {
        previewsStartedRef.current = false;
      })
      .finally(() => setPreviewsLoading(false));
  }, []);

  const addFiles = async (fileList: FileList | File[]) => {
    if (processing) return;
    setError('');
    const loaded: ClipItem[] = [];
    for (const f of Array.from(fileList)) {
      try {
        const item = await loadMediaFile(f, 8);
        if (item) loaded.push(item);
      } catch (err) {
        setError(`Could not read ${f.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (loaded.length > 0) {
      const prevClips = clipsRef.current;
      const merged = [...prevClips, ...loaded];
      clipsRef.current = merged;
      setClips(merged);
      markDirty();

      if (prevClips.length === 0 && rangesRef.current.length === 0) {
        const tot = merged.reduce((s, c) => s + c.duration, 0);
        const center = merged.length > 1 ? merged[0].duration : Math.min(tot * 0.45, Math.max(0, tot - 0.5));
        const len = Math.min(2.0, tot);
        const start = Math.max(0, Math.min(tot - len, center - 0.6));
        const end = Math.min(tot, start + Math.max(Math.min(0.3, tot), len));
        const starter: MoshRange = {
          id: makeId(),
          startSec: start,
          endSec: end,
          effect: merged.length > 1 ? 'classic-melt' : 'glide',
          intensity: 0.75,
          cleanExit: true,
        };
        setRanges([starter]);
        setSelectedRangeId(starter.id);
      }
    }
  };

  const updateClip = (id: string, patch: Partial<ClipItem>) => {
    setClips((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    markDirty();
  };

  const moveClip = (idx: number, dir: -1 | 1) => {
    setClips((prev) => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
    markDirty();
  };

  const removeClip = (id: string) => {
    if (processing) return;
    const hit = clipsRef.current.find((c) => c.id === id);
    if (hit) URL.revokeObjectURL(hit.url);
    const next = clipsRef.current.filter((c) => c.id !== id);
    clipsRef.current = next;
    setClips(next);
    if (next.length === 0) {
      setRanges([]);
      setSelectedRangeId(null);
      setPlayheadSec(null);
    }
    markDirty();
  };

  const addRange = (atSec?: number, effect?: MoshEffect) => {
    if (processing || totalSec <= 0) return;
    const len = Math.min(totalSec, Math.min(1.6, Math.max(0.3, totalSec * 0.25)));
    const center =
      atSec !== undefined
        ? atSec
        : clips.length > 1
          ? clips[0].duration
          : totalSec * 0.5;
    const startSec = Math.max(0, Math.min(totalSec - len, center - len / 2));
    const next: MoshRange = {
      id: makeId(),
      startSec,
      endSec: Math.min(totalSec, startSec + len),
      effect: effect ?? (clips.length > 1 ? 'classic-melt' : 'glide'),
      intensity: 0.75,
      cleanExit: true,
    };
    setRanges((prev) => [...prev, next]);
    setSelectedRangeId(next.id);
    markDirty();
  };

  const updateRange = useCallback((id: string, patch: Partial<MoshRange>) => {
    setRanges((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    if (hasResultRef.current) setStaleResult(true);
  }, []);

  const removeRange = (id: string) => {
    const next = ranges.filter((r) => r.id !== id);
    setRanges(next);
    if (selectedRangeId === id) setSelectedRangeId(next[0]?.id ?? null);
    markDirty();
  };

  const handleSeek = useCallback((sec: number) => {
    setPlayheadSec(sec);
    if (videoRef.current && Number.isFinite(videoRef.current.duration)) {
      videoRef.current.currentTime = Math.max(0, Math.min(videoRef.current.duration, sec));
    }
  }, []);

  const clearAll = () => {
    clips.forEach((c) => URL.revokeObjectURL(c.url));
    if (result) {
      URL.revokeObjectURL(result.mp4Url);
      URL.revokeObjectURL(result.rawMp4Url);
    }
    setClips([]);
    setRanges([]);
    setSelectedRangeId(null);
    setResult(null);
    setStaleResult(false);
    setPlayheadSec(null);
    setProgress(0);
    setStage('');
    setError('');
  };

  const handleRender = async () => {
    if (clips.length === 0) return;
    if (result) {
      URL.revokeObjectURL(result.mp4Url);
      URL.revokeObjectURL(result.rawMp4Url);
    }
    setResult(null);
    setStaleResult(false);
    setError('');
    setProcessing(true);
    setProgress(0.02);
    setStage('Starting Supermosh engine…');

    try {
      const res = await renderSupermosh(
        clips,
        ranges,
        { maxSize, audioMode, compatPass, seed },
        (p, msg) => {
          setProgress(p);
          setStage(msg);
        }
      );
      // Sync clip metadata & range times if a video's decoded length differed from container metadata.
      if (
        res.exactClipDurations.length === clips.length &&
        res.exactClipDurations.some((d, i) => Math.abs(d - clips[i].duration) > 0.04)
      ) {
        setRanges((prev) => remapRangesToExactDurations(prev, clips, res.exactClipDurations));
        setClips((prev) =>
          prev.map((c, i) =>
            c.kind === 'video' ? { ...c, duration: res.exactClipDurations[i] ?? c.duration } : c
          )
        );
      }
      setResult(res);
      setPlayheadSec(0);
      const dropInfo =
        res.droppedKeyFrames > 0
          ? ` · ${res.droppedKeyFrames} keyframe${res.droppedKeyFrames === 1 ? '' : 's'} dropped`
          : '';
      setStage(`Done · ${res.width}×${res.height} · ${formatTime(res.durationSec, true)}${dropInfo}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStage('');
    } finally {
      setProcessing(false);
    }
  };

  const selectedRange = ranges.find((r) => r.id === selectedRangeId) ?? null;

  return (
    <main className="wrap">
      <header className="top-head">
        <div>
          <h1>datamosh</h1>
          <p>Frame-accurate H.264 packet engine + live WebCodecs mode. Runs locally in your browser.</p>
        </div>
        <nav className="mode-tabs" aria-label="Mode">
          <button
            type="button"
            className={tab === 'timeline' ? 'tab active' : 'tab'}
            disabled={processing}
            onClick={() => setTab('timeline')}
          >
            Timeline
          </button>
          <button
            type="button"
            className={tab === 'live' ? 'tab active' : 'tab'}
            disabled={processing}
            onClick={() => setTab('live')}
          >
            Live
          </button>
        </nav>
      </header>

      {!supported && (
        <div className="error-box">
          <pre>WebCodecs is required. Open this page in Chrome, Edge, or Brave.</pre>
        </div>
      )}

      {tab === 'live' ? (
        <Suspense fallback={<div className="status">Loading live mode…</div>}>
          <LiveMosh />
        </Suspense>
      ) : (
        <>

      <div
        className={`dropzone ${dragging ? 'dragging' : ''} ${processing ? 'disabled' : ''}`}
        onClick={() => {
          if (!processing) fileRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!processing) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!processing && e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
        }}
      >
        <input
          ref={fileRef}
          type="file"
          multiple
          disabled={processing}
          accept="video/*,image/*"
          onChange={(e) => {
            if (e.target.files?.length) void addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <strong>Drop videos or images</strong> or click to browse
        <div className="status">
          Images become 8s clips. Silent videos/images get subtle synced glitch audio.
        </div>
      </div>

      {clips.length > 0 && (
        <section className="clips">
          {clips.map((clip, idx) => (
            <div className="clip-row" key={clip.id}>
              {clip.thumbUrl ? (
                <img src={clip.thumbUrl} alt="" />
              ) : (
                <div className="thumb-fallback">{clip.kind === 'image' ? 'IMG' : 'VID'}</div>
              )}
              <div className="clip-meta">
                <div className="clip-name">{clip.name}</div>
                <div className="clip-sub">
                  <span>{clip.kind}</span>
                  <span>
                    {clip.width}×{clip.height}
                  </span>
                  {clip.kind === 'image' ? (
                    <>
                      <input
                        className="dur"
                        type="number"
                        min={1}
                        max={30}
                        step={0.5}
                        disabled={processing}
                        value={clip.duration}
                        onChange={(e) => {
                          if (e.target.value === '') return;
                          const raw = Number(e.target.value);
                          if (!Number.isFinite(raw)) return;
                          updateClip(clip.id, {
                            duration: Math.max(1, Math.min(30, raw)),
                          });
                        }}
                      />
                      <span>s</span>
                      <select
                        disabled={processing}
                        value={clip.stillMotion}
                        onChange={(e) =>
                          updateClip(clip.id, { stillMotion: e.target.value as StillMotion })
                        }
                      >
                        {STILL_MOTIONS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <span>{formatTime(clip.duration, true)}</span>
                  )}
                </div>
              </div>
              <div className="clip-actions">
                <button
                  className="icon"
                  disabled={processing || idx === 0}
                  onClick={() => moveClip(idx, -1)}
                >
                  ↑
                </button>
                <button
                  className="icon"
                  disabled={processing || idx === clips.length - 1}
                  onClick={() => moveClip(idx, 1)}
                >
                  ↓
                </button>
                <button
                  className="icon"
                  disabled={processing}
                  onClick={() => removeClip(clip.id)}
                >
                  ×
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {clips.length > 0 && (
        <Timeline
          clips={clips}
          ranges={ranges}
          selectedRangeId={selectedRangeId}
          playheadSec={playheadSec}
          motionBins={staleResult ? undefined : result?.motionBins}
          disabled={processing}
          onSeek={handleSeek}
          onSelectRange={setSelectedRangeId}
          onUpdateRange={updateRange}
          onAddRange={addRange}
          onRemoveRange={removeRange}
        />
      )}

      {selectedRange && (
        <fieldset className="range-editor" disabled={processing}>
          <div className="field grow">
            <label>
              Range effect ({formatTime(selectedRange.startSec, true)} →{' '}
              {formatTime(selectedRange.endSec, true)})
            </label>
            <EffectPicker
              value={selectedRange.effect}
              onChange={(effect: MoshEffect) => updateRange(selectedRange.id, { effect })}
              previews={previews}
              previewsLoading={previewsLoading}
              onRequestPreviews={requestPreviews}
            />
          </div>

          <div className="field">
            <label>Intensity ({Math.round(selectedRange.intensity * 100)}%)</label>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={selectedRange.intensity}
              onChange={(e) =>
                updateRange(selectedRange.id, { intensity: Number(e.target.value) })
              }
            />
          </div>

          <div className="field tiny">
            <label>Start (s)</label>
            <input
              className="dur"
              type="number"
              min={0}
              max={Math.max(0, Number((selectedRange.endSec - 0.15).toFixed(2)))}
              step={0.1}
              value={Number(selectedRange.startSec.toFixed(2))}
              onChange={(e) => {
                if (e.target.value === '') return;
                const raw = Number(e.target.value);
                if (!Number.isFinite(raw)) return;
                const v = Math.max(0, Math.min(selectedRange.endSec - 0.15, raw));
                updateRange(selectedRange.id, { startSec: v });
              }}
            />
          </div>

          <div className="field tiny">
            <label>End (s)</label>
            <input
              className="dur"
              type="number"
              min={Math.min(totalSec, Number((selectedRange.startSec + 0.15).toFixed(2)))}
              max={Number(totalSec.toFixed(2))}
              step={0.1}
              value={Number(selectedRange.endSec.toFixed(2))}
              onChange={(e) => {
                if (e.target.value === '') return;
                const raw = Number(e.target.value);
                if (!Number.isFinite(raw)) return;
                const v = Math.min(totalSec, Math.max(selectedRange.startSec + 0.15, raw));
                updateRange(selectedRange.id, { endSec: v });
              }}
            />
          </div>

          <label
            className="toggle-check"
            title="Inserts a clean H.264 keyframe right where this range ends so glitches stop cleanly instead of bleeding into untouched clips."
          >
            <input
              type="checkbox"
              checked={selectedRange.cleanExit !== false}
              onChange={(e) =>
                updateRange(selectedRange.id, { cleanExit: e.target.checked })
              }
            />
            <span>Clean exit</span>
          </label>
        </fieldset>
      )}

      <fieldset className="controls" disabled={processing}>
        <div className="field">
          <label>Resolution</label>
          <select
            value={maxSize}
            onChange={(e) => {
              setMaxSize(Number(e.target.value) as 480 | 720 | 1080);
              markDirty();
            }}
          >
            <option value={480}>480p (fast)</option>
            <option value={720}>720p</option>
            <option value={1080}>1080p</option>
          </select>
        </div>

        <div className="field">
          <label>Audio</label>
          <select
            value={compatPass ? audioMode : 'mute'}
            disabled={!compatPass}
            title={!compatPass ? 'Raw H.264 splice outputs video only' : undefined}
            onChange={(e) => {
              setAudioMode(e.target.value as AudioMode);
              markDirty();
            }}
          >
            <option value="auto">Auto (original / subtle glitch)</option>
            <option value="mute">{compatPass ? 'Mute' : 'Muted (raw splice)'}</option>
          </select>
        </div>

        <div className="field">
          <label>Playback compatibility</label>
          <select
            value={compatPass ? 'clean' : 'raw'}
            onChange={(e) => {
              setCompatPass(e.target.value === 'clean');
              markDirty();
            }}
          >
            <option value="clean">Re-encode (plays everywhere)</option>
            <option value="raw">Raw H.264 splice (video only)</option>
          </select>
        </div>

        <div className="field">
          <label title="Changes the random pattern for Jiggle, Scramble, and glitch audio ticks. Same seed reproduces the exact same output.">
            Variation seed
          </label>
          <button
            type="button"
            title="Pick a new random pattern for Jiggle, Scramble, and glitch audio ticks"
            onClick={() => {
              setSeed(Math.floor(Math.random() * 99999));
              markDirty();
            }}
          >
            Shuffle ({seed})
          </button>
        </div>
      </fieldset>

      <div className="bar">
        <button
          className="primary"
          disabled={clips.length === 0 || processing || !supported}
          onClick={() => void handleRender()}
        >
          {processing ? 'Rendering…' : `Render MP4${clips.length > 0 ? ` (${formatTime(totalSec, true)})` : ''}`}
        </button>
        {clips.length > 0 && !processing && <button onClick={clearAll}>Clear</button>}
        {processing && (
          <div className="progress">
            <div style={{ width: `${Math.max(4, Math.round(progress * 100))}%` }} />
          </div>
        )}
        {stage && <span className="status">{stage}</span>}
      </div>

      {error && (
        <div className="error-box">
          <pre>{error}</pre>
          <button className="icon" onClick={() => setError('')}>
            Dismiss
          </button>
        </div>
      )}

      {result && (
        <section className="output">
          {staleResult && (
            <div className="stale-note">
              <span>Timeline changed — preview is outdated.</span>
              <button
                type="button"
                className="icon primary"
                disabled={processing || clips.length === 0}
                onClick={() => void handleRender()}
              >
                Re-render
              </button>
            </div>
          )}
          <video
            ref={videoRef}
            src={result.mp4Url}
            controls
            loop
            autoPlay
            playsInline
            onTimeUpdate={(e) => setPlayheadSec(e.currentTarget.currentTime)}
            onSeeked={(e) => setPlayheadSec(e.currentTarget.currentTime)}
          />
          <div className="output-foot">
            <span className="status">
              {result.width}×{result.height} · {result.frameCount}f ·{' '}
              {(result.mp4Blob.size / 1024 / 1024).toFixed(2)} MB · {result.audioLabel}
            </span>
            <div className="dl-group">
              {!result.isRawOnly && (
                <a
                  className="btn-link"
                  href={result.rawMp4Url}
                  download={`datamosh-raw-${Date.now()}.mp4`}
                >
                  Raw splice
                </a>
              )}
              <a
                className="btn-link primary"
                href={result.mp4Url}
                download={`datamosh${result.isRawOnly ? '-raw' : ''}-${Date.now()}.mp4`}
              >
                {result.isRawOnly ? 'Download raw .mp4' : 'Download .mp4'}
              </a>
            </div>
          </div>
        </section>
      )}
        </>
      )}

      <footer className="status">
        Packet engine adapted from{' '}
        <a href="https://github.com/supermosh/supermosh.github.io" target="_blank" rel="noreferrer">
          Supermosh
        </a>{' '}
        (GPLv3) · mediabunny + WebCodecs.
      </footer>
    </main>
  );
}
