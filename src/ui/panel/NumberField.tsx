import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { useBoxStore } from '../../store/useBoxStore';

type Props = {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  hint?: string;
};

/**
 * Number field: slider with a handle, plus typing, − / + nudging, or dragging the label sideways
 * to scrub (Shift = 10× faster). Scrubbing marks the store as "interacting" for fast preview rebuilds.
 */
export function NumberField({ label, value, onChange, min, max, step = 0.1, unit = 'mm', hint }: Props) {
  const id = useId();
  const setInteracting = useBoxStore((s) => s.setInteracting);
  const interactingRef = useRef(false);
  const markInteracting = (v: boolean) => {
    interactingRef.current = v;
    setInteracting(v);
  };
  useEffect(() => () => {
    if (interactingRef.current) setInteracting(false);
  }, [setInteracting]);
  const [text, setText] = useState(fmt(value));
  useEffect(() => setText(fmt(value)), [value]);
  const scrub = useRef<{ x: number; v: number; moved: boolean } | null>(null);

  const commit = (raw: string) => {
    const n = Number(raw.replace(',', '.'));
    if (Number.isFinite(n)) onChange(clamp(round(n, step), min, max));
    else setText(fmt(value));
  };
  const nudge = (dir: 1 | -1, fast: boolean) => onChange(clamp(round(value + dir * step * (fast ? 10 : 1), step), min, max));
  const pct = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) * 100 : 0;

  return (
    <div className="field">
      <div className="field-head">
        <label
          htmlFor={id}
          className="scrub"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            scrub.current = { x: e.clientX, v: value, moved: false };
          }}
          onPointerMove={(e) => {
            const s = scrub.current;
            if (!s) return;
            const dx = e.clientX - s.x;
            if (!s.moved && Math.abs(dx) < 3) return;
            if (!s.moved) markInteracting(true);
            s.moved = true;
            onChange(clamp(round(s.v + Math.round(dx / 4) * step * (e.shiftKey ? 10 : 1), step), min, max));
          }}
          onPointerUp={() => {
            if (scrub.current?.moved) markInteracting(false);
            // keep `moved` until the click that follows, so a drag does not focus the input
            setTimeout(() => (scrub.current = null), 0);
          }}
          onPointerCancel={() => {
            markInteracting(false);
            scrub.current = null;
          }}
          onClick={(e) => scrub.current?.moved && e.preventDefault()}
        >
          {label}
        </label>
        <span className="stepper">
          <button type="button" tabIndex={-1} aria-label={`Decrease ${label}`} onClick={(e) => nudge(-1, e.shiftKey)} disabled={value <= min}>−</button>
          <span className="field-input">
            <input
              id={id}
              inputMode="decimal"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onBlur={(e) => commit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  nudge(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey);
                }
              }}
            />
            {unit && <span className="unit">{unit}</span>}
          </span>
          <button type="button" tabIndex={-1} aria-label={`Increase ${label}`} onClick={(e) => nudge(1, e.shiftKey)} disabled={value >= max}>+</button>
        </span>
      </div>
      <input
        type="range"
        className="slider"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        style={{ '--pct': `${pct}%` } as CSSProperties}
        onPointerDown={() => markInteracting(true)}
        onPointerUp={() => markInteracting(false)}
        onPointerCancel={() => markInteracting(false)}
        onBlur={() => markInteracting(false)}
        onKeyUp={() => markInteracting(false)}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

function clamp(n: number, a: number, b: number) {
  return Math.min(b, Math.max(a, n));
}
function round(n: number, step: number) {
  const dec = Math.max(0, -Math.floor(Math.log10(step)));
  return Number(n.toFixed(dec));
}
function fmt(n: number) {
  return String(Math.round(n * 100) / 100);
}
