import { useEffect, useMemo, useRef, useState } from 'react';
import {
  computeClipSpans,
  computeRulerTicks,
  findSnapTarget,
  formatTime,
  packRangeLanes,
} from '../engine/timelineMath';
import { MOSH_EFFECTS, type ClipItem, type MoshRange } from '../engine/types';

interface TimelineProps {
  clips: ClipItem[];
  ranges: MoshRange[];
  selectedRangeId: string | null;
  playheadSec: number | null;
  motionBins?: number[];
  disabled?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onAutoMosh?: () => void;
  onDragStart?: () => void;
  onSeek: (sec: number) => void;
  onSelectRange: (id: string | null) => void;
  onUpdateRange: (id: string, patch: Partial<MoshRange>) => void;
  onAddRange: (atSec?: number, effect?: MoshRange['effect']) => void;
  onDuplicateRange?: (id: string) => void;
  onRemoveRange: (id: string) => void;
}

type DragState = {
  id: string;
  mode: 'move' | 'left' | 'right';
  startX: number;
  origStart: number;
  origEnd: number;
  trackWidth: number;
};

type DragTip = {
  startSec: number;
  endSec: number;
};

const LANE_H = 26;
const LANE_GAP = 4;

export function Timeline({
  clips,
  ranges,
  selectedRangeId,
  playheadSec,
  motionBins,
  disabled = false,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onAutoMosh,
  onDragStart,
  onSeek,
  onSelectRange,
  onUpdateRange,
  onAddRange,
  onDuplicateRange,
  onRemoveRange,
}: TimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);

  const [zoom, setZoom] = useState(1);
  const [viewportW, setViewportW] = useState(720);
  const [isDragging, setIsDragging] = useState(false);
  const [dragTip, setDragTip] = useState<DragTip | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [snapLineSec, setSnapLineSec] = useState<number | null>(null);

  const { spans, cuts, totalSec } = useMemo(() => computeClipSpans(clips), [clips]);
  const safeTotal = Math.max(0.25, totalSec);

  const { packed, laneCount } = useMemo(() => packRangeLanes(ranges), [ranges]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewportW(Math.max(240, el.clientWidth - 12));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const trackW = Math.max(viewportW, Math.round(viewportW * zoom));
  const pxPerSec = trackW / safeTotal;
  const ticks = useMemo(() => computeRulerTicks(safeTotal, pxPerSec), [safeTotal, pxPerSec]);

  // Keep latest values in refs so window drag listeners attach once per drag (60fps smooth).
  const latestRef = useRef({
    safeTotal,
    cuts,
    ranges,
    playheadSec,
    onUpdateRange,
    onSeek,
  });
  latestRef.current = {
    safeTotal,
    cuts,
    ranges,
    playheadSec,
    onUpdateRange,
    onSeek,
  };

  useEffect(() => {
    if (!isDragging) return;

    const getSnapTargets = (dragId: string): number[] => {
      const { safeTotal: tot, cuts: cList, ranges: rList, playheadSec: ph } = latestRef.current;
      const t = new Set<number>([0, tot, ...cList]);
      if (ph !== null && Number.isFinite(ph) && ph >= 0 && ph <= tot) t.add(ph);
      for (const r of rList) {
        if (r.id === dragId) continue;
        t.add(r.startSec);
        t.add(r.endSec);
      }
      return Array.from(t);
    };

    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const { safeTotal: tot, onUpdateRange: update } = latestRef.current;
      const minLen = Math.min(0.15, tot);
      const snapThresh = Math.min(0.35, 9 / Math.max(1, drag.trackWidth / tot));
      const snapTargets = getSnapTargets(drag.id);
      const dt = ((e.clientX - drag.startX) / Math.max(1, drag.trackWidth)) * tot;
      let nextSnap: number | null = null;

      if (drag.mode === 'move') {
        const len = drag.origEnd - drag.origStart;
        let nextStart = Math.max(0, Math.min(tot - len, drag.origStart + dt));
        const sLeft = findSnapTarget(nextStart, snapTargets, snapThresh);
        const sRight = findSnapTarget(nextStart + len, snapTargets, snapThresh);
        if (sLeft !== null) {
          nextStart = Math.max(0, Math.min(tot - len, sLeft));
          nextSnap = sLeft;
        } else if (sRight !== null) {
          nextStart = Math.max(0, Math.min(tot - len, sRight - len));
          nextSnap = sRight;
        }
        const nextEnd = nextStart + len;
        setSnapLineSec(nextSnap);
        setDragTip({ startSec: nextStart, endSec: nextEnd });
        update(drag.id, { startSec: nextStart, endSec: nextEnd });
      } else if (drag.mode === 'left') {
        let nextStart = Math.max(0, Math.min(drag.origEnd - minLen, drag.origStart + dt));
        const s = findSnapTarget(nextStart, snapTargets, snapThresh);
        if (s !== null && s <= drag.origEnd - minLen) {
          nextStart = s;
          nextSnap = s;
        }
        setSnapLineSec(nextSnap);
        setDragTip({ startSec: nextStart, endSec: drag.origEnd });
        update(drag.id, { startSec: nextStart });
      } else {
        let nextEnd = Math.min(tot, Math.max(drag.origStart + minLen, drag.origEnd + dt));
        const s = findSnapTarget(nextEnd, snapTargets, snapThresh);
        if (s !== null && s >= drag.origStart + minLen) {
          nextEnd = s;
          nextSnap = s;
        }
        setSnapLineSec(nextSnap);
        setDragTip({ startSec: drag.origStart, endSec: nextEnd });
        update(drag.id, { endSec: nextEnd });
      }
    };

    const finish = () => {
      dragRef.current = null;
      setIsDragging(false);
      setDragTip(null);
      setSnapLineSec(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [isDragging]);

  // Playhead ruler scrub bound to `window`.
  useEffect(() => {
    if (!scrubbing) return;
    const seekAt = (clientX: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      latestRef.current.onSeek(frac * latestRef.current.safeTotal);
    };
    const onMove = (e: PointerEvent) => seekAt(e.clientX);
    const finish = () => setScrubbing(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [scrubbing]);

  const startDrag = (e: React.PointerEvent, r: MoshRange, mode: DragState['mode']) => {
    if (disabled || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    onDragStart?.();
    const w = trackRef.current?.getBoundingClientRect().width || trackW;
    onSelectRange(r.id);
    dragRef.current = {
      id: r.id,
      mode,
      startX: e.clientX,
      origStart: r.startSec,
      origEnd: r.endSec,
      trackWidth: w,
    };
    setDragTip({ startSec: r.startSec, endSec: r.endSec });
    setIsDragging(true);
  };

  // Find first cut not currently covered by any range for quick "+ Melt cut".
  const uncoveredCut = cuts.find(
    (c) => !ranges.some((r) => r.startSec <= c - 0.05 && r.endSec >= c + 0.05)
  );

  const rangesLaneH = laneCount * LANE_H + (laneCount - 1) * LANE_GAP + 8;

  return (
    <section className="tl-card">
      <div className="tl-head">
        <div className="tl-title-group">
          <span className="tl-title">
            Timeline · {formatTime(safeTotal, true)}
            {cuts.length > 0 ? ` · ${cuts.length} cut${cuts.length === 1 ? '' : 's'}` : ''}
          </span>
          {dragTip && (
            <span className="tl-live-pill">
              {formatTime(dragTip.startSec, true)} → {formatTime(dragTip.endSec, true)} (
              {formatTime(dragTip.endSec - dragTip.startSec, true)})
            </span>
          )}
        </div>
        <div className="tl-head-actions">
          <div className="tl-zoom">
            <button
              type="button"
              className="icon"
              title="Zoom out"
              disabled={zoom <= 1}
              onClick={() => setZoom((z) => Math.max(1, Number((z / 1.5).toFixed(2))))}
            >
              −
            </button>
            <span className="tl-zoom-lbl">{zoom.toFixed(1).replace('.0', '')}×</span>
            <button
              type="button"
              className="icon"
              title="Zoom in"
              disabled={zoom >= 8}
              onClick={() => setZoom((z) => Math.min(8, Number((z * 1.5).toFixed(2))))}
            >
              +
            </button>
            {zoom > 1 && (
              <button type="button" className="icon" onClick={() => setZoom(1)}>
                Fit
              </button>
            )}
          </div>
          {onUndo && onRedo && (
            <div className="tl-zoom">
              <button
                type="button"
                className="icon"
                title="Undo (Ctrl+Z)"
                disabled={disabled || !canUndo}
                onClick={onUndo}
              >
                ↶
              </button>
              <button
                type="button"
                className="icon"
                title="Redo (Ctrl+Y)"
                disabled={disabled || !canRedo}
                onClick={onRedo}
              >
                ↷
              </button>
            </div>
          )}
          {onAutoMosh && (
            <button
              type="button"
              className="icon"
              disabled={disabled}
              title="Automatically place tasteful datamosh ranges across your cuts and clips"
              onClick={onAutoMosh}
            >
              Auto-mosh
            </button>
          )}
          {uncoveredCut !== undefined && (
            <button
              type="button"
              className="icon"
              disabled={disabled}
              onClick={() => onAddRange(uncoveredCut, 'classic-melt')}
            >
              + Melt cut
            </button>
          )}
          <button type="button" className="icon" disabled={disabled} onClick={() => onAddRange()}>
            + Add range
          </button>
        </div>
      </div>

      <div className="tl-scroll" ref={scrollRef}>
        <div className="tl-inner" ref={trackRef} style={{ width: `${trackW}px` }}>
          {/* Interactive Ruler */}
          <div
            className="tl-ruler"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
              onSeek(frac * safeTotal);
              setScrubbing(true);
            }}
          >
            {ticks.map((t) => {
              const pct = (t / safeTotal) * 100;
              return (
                <div className="tl-tick" key={t} style={{ left: `${pct}%` }}>
                  <span className="tl-tick-lbl">{formatTime(t)}</span>
                </div>
              );
            })}
          </div>

          {/* Mosh Ranges Lane (auto-stacked when overlapping!) */}
          <div
            className="tl-lane tl-mosh-lane"
            style={{ height: `${rangesLaneH}px` }}
            onPointerDown={() => onSelectRange(null)}
            onDoubleClick={(e) => {
              if (disabled) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const frac = (e.clientX - rect.left) / Math.max(1, rect.width);
              onAddRange(frac * safeTotal);
            }}
          >
            {packed.length === 0 && (
              <span className="tl-hint">Double-click or click “+ Add range”</span>
            )}
            {packed.map(({ range: r, lane }) => {
              const leftPct = (r.startSec / safeTotal) * 100;
              const widthPct = Math.max(0.4, ((r.endSec - r.startSec) / safeTotal) * 100);
              const topPx = 4 + lane * (LANE_H + LANE_GAP);
              const selected = r.id === selectedRangeId;
              const label =
                MOSH_EFFECTS.find((e) => e.value === r.effect)?.label.split(' (')[0] ?? r.effect;
              return (
                <div
                  key={r.id}
                  className={`tl-range ${selected ? 'selected' : ''} ${r.cleanExit === false ? 'bleed' : ''}`}
                  style={{
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    top: `${topPx}px`,
                    height: `${LANE_H}px`,
                  }}
                  onPointerDown={(e) => startDrag(e, r, 'move')}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title={`${label} · ${formatTime(r.startSec, true)} → ${formatTime(r.endSec, true)} · ${Math.round(r.intensity * 100)}%${r.cleanExit === false ? ' · bleeds forward' : ' · clean exit'}`}
                >
                  <div
                    className="tl-handle left"
                    onPointerDown={(e) => startDrag(e, r, 'left')}
                  />
                  <span className="tl-range-lbl">
                    {label} · {Math.round(r.intensity * 100)}%
                  </span>
                  <div
                    className="tl-handle right"
                    onPointerDown={(e) => startDrag(e, r, 'right')}
                  />
                </div>
              );
            })}
          </div>

          {/* Clips Lane (click anywhere to jump playhead) */}
          <div
            className="tl-lane tl-clips-lane"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
              onSeek(frac * safeTotal);
            }}
          >
            {spans.map(({ clip, index, startSec, endSec }) => (
              <div
                key={clip.id}
                className="tl-clip"
                style={{
                  left: `${(startSec / safeTotal) * 100}%`,
                  width: `${((endSec - startSec) / safeTotal) * 100}%`,
                }}
                title={`${clip.name} (${formatTime(startSec, true)} → ${formatTime(endSec, true)})`}
              >
                {clip.thumbUrl && <img src={clip.thumbUrl} alt="" />}
                <span className="tl-clip-lbl">
                  {index + 1}. {clip.name}
                </span>
              </div>
            ))}
            {cuts.map((c) => (
              <div
                key={c}
                className="tl-cut"
                style={{ left: `${(c / safeTotal) * 100}%` }}
                title={`Cut at ${formatTime(c, true)}`}
              />
            ))}
            {motionBins && motionBins.length > 0 && (
              <div className="tl-motion" aria-hidden="true">
                {motionBins.map((v, i) => (
                  <span key={i} style={{ height: `${Math.max(2, Math.round(v * 100))}%` }} />
                ))}
              </div>
            )}
          </div>

          {/* Snap guide line */}
          {snapLineSec !== null && (
            <div className="tl-snap-line" style={{ left: `${(snapLineSec / safeTotal) * 100}%` }} />
          )}

          {/* Synced Playhead line */}
          {playheadSec !== null && playheadSec >= 0 && playheadSec <= safeTotal + 0.05 && (
            <div
              className="tl-playhead"
              style={{ left: `${(Math.min(safeTotal, playheadSec) / safeTotal) * 100}%` }}
            />
          )}
        </div>
      </div>

      {/* Tiny selected-range hint bar */}
      <div className="tl-foot">
        <span className="status">
          Drag edges to trim · Drag body to move · Click clips to seek · Ctrl+Z undo · Delete removes selected
        </span>
        {selectedRangeId && (
          <div className="tl-foot-actions">
            {onDuplicateRange && (
              <button
                type="button"
                className="icon"
                disabled={disabled}
                title="Duplicate selected range (Ctrl+D)"
                onClick={() => onDuplicateRange(selectedRangeId)}
              >
                Duplicate
              </button>
            )}
            <button
              type="button"
              className="icon"
              disabled={disabled}
              onClick={() => onRemoveRange(selectedRangeId)}
            >
              Remove selected
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
