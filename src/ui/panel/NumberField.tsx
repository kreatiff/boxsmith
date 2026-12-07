import { useEffect, useId, useState } from 'react';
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

/** Slider + numeric input pair. Slider drags mark the store as "interacting" for fast preview rebuilds. */
export function NumberField({ label, value, onChange, min, max, step = 0.1, unit = 'mm', hint }: Props) {
  const id = useId();
  const setInteracting = useBoxStore((s) => s.setInteracting);
  const [text, setText] = useState(fmt(value));
  useEffect(() => setText(fmt(value)), [value]);

  const commit = (raw: string) => {
    const n = Number(raw.replace(',', '.'));
    if (Number.isFinite(n)) onChange(clamp(round(n, step), min, max));
    else setText(fmt(value));
  };

  return (
    <div className="field">
      <div className="field-head">
        <label htmlFor={id}>{label}</label>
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
                const mult = e.shiftKey ? 10 : 1;
                onChange(clamp(round(value + (e.key === 'ArrowUp' ? 1 : -1) * step * mult, step), min, max));
              }
            }}
          />
          <span className="unit">{unit}</span>
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        onPointerDown={() => setInteracting(true)}
        onPointerUp={() => setInteracting(false)}
        onPointerCancel={() => setInteracting(false)}
        onBlur={() => setInteracting(false)}
        onKeyUp={() => setInteracting(false)}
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
