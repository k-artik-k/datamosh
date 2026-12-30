import { useEffect, useRef, useState } from 'react';
import type { EffectPreviewMap } from '../engine/supermosh';
import { MOSH_EFFECTS, type MoshEffect } from '../engine/types';

interface EffectPickerProps {
  value: MoshEffect;
  onChange: (next: MoshEffect) => void;
  previews: EffectPreviewMap;
  previewsLoading: boolean;
  onRequestPreviews: () => void;
}

function Flipbook({ frames }: { frames?: string[] }) {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (!frames || frames.length <= 1) {
      setIdx(0);
      return;
    }
    const id = setInterval(() => {
      setIdx((i) => (i + 1) % frames.length);
    }, 180);
    return () => clearInterval(id);
  }, [frames]);

  if (!frames || frames.length === 0) {
    return <div className="pv-empty">preview</div>;
  }
  return <img className="pv-img" src={frames[idx % frames.length]} alt="" />;
}

export function EffectPicker({
  value,
  onChange,
  previews,
  previewsLoading,
  onRequestPreviews,
}: EffectPickerProps) {
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState<MoshEffect>(value);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setHovered(value);
  }, [value]);

  useEffect(() => {
    if (!open) return;
    onRequestPreviews();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onRequestPreviews]);

  const currentMeta = MOSH_EFFECTS.find((e) => e.value === value) ?? MOSH_EFFECTS[0];
  const activeMeta = MOSH_EFFECTS.find((e) => e.value === hovered) ?? currentMeta;

  return (
    <div className="effect-picker" ref={ref}>
      <button type="button" className="effect-trigger" onClick={() => setOpen((o) => !o)}>
        <span>{currentMeta.label}</span>
        <span className="caret">▾</span>
      </button>

      {open && (
        <div className="effect-popover">
          <div className="effect-list">
            {MOSH_EFFECTS.map((ef) => (
              <button
                type="button"
                key={ef.value}
                className={`effect-opt ${ef.value === value ? 'selected' : ''}`}
                onMouseEnter={() => setHovered(ef.value)}
                onFocus={() => setHovered(ef.value)}
                onClick={() => {
                  onChange(ef.value);
                  setOpen(false);
                }}
              >
                {ef.label}
              </button>
            ))}
          </div>

          <div className="effect-preview-pane">
            <Flipbook frames={previews[activeMeta.value]} />
            <div className="pv-title">{activeMeta.label}</div>
            <div className="pv-desc">{activeMeta.desc}</div>
            {previewsLoading && !previews[activeMeta.value] && (
              <div className="status">Generating real H.264 previews…</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
