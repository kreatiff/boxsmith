import { useMemo, useRef } from 'react';
import { useBoxStore } from '../../store/useBoxStore';
import { resolveWallEnds, type WallEnds } from '../../model/derive';
import { WALL_IDS, type BoxParams, type WallHeight, type WallId } from '../../model/schema';
import { heightAt } from '../../geometry/heights';
import { heightPresets } from '../../model/presets';
import { NumberField } from './NumberField';

const WALL_LABEL: Record<WallId, string> = { front: 'Front', right: 'Right', back: 'Back', left: 'Left' };
const MAX_H = 300;
const MIN_H = 2;

const W = 288;
const H = 140;
const PAD = { l: 26, r: 6, t: 8, b: 20 };
const px = (p: number) => PAD.l + (p / 8) * (W - PAD.l - PAD.r);

type Ends = [WallEnds, WallEnds, WallEnds, WallEnds];

function modeOf(w: WallHeight) {
  return w.mode;
}

export function WallHeightsSection() {
  const walls = useBoxStore((s) => s.params.walls);
  const transition = useBoxStore((s) => s.params.cornerTransition);
  const set = useBoxStore((s) => s.set);
  const setWall = useBoxStore((s) => s.setWall);
  const setWalls = useBoxStore((s) => s.setWalls);

  const ends = useMemo(() => resolveWallEnds(walls) as Ends, [walls]);
  const max = Math.round(Math.max(...ends.flatMap((e) => [e.start, e.end])));
  const presets = useMemo(() => heightPresets(max), [max]);

  const changeMode = (id: WallId, mode: WallHeight['mode']) => {
    const i = WALL_IDS.indexOf(id);
    const e = ends[i];
    if (mode === 'flat') setWall(id, { mode, height: Math.max(e.start, e.end) });
    else if (mode === 'slope') setWall(id, { mode, start: e.start, end: e.end });
    else setWall(id, { mode });
  };

  return (
    <>
      <div className="chips" role="group" aria-label="Wall height presets">
        {presets.map((pr) => (
          <button key={pr.id} className="chip" onClick={() => setWalls(pr.walls, pr.cornerTransition)}>
            {pr.label}
          </button>
        ))}
      </div>

      <HeightChart walls={walls} ends={ends} transition={transition} onChange={setWall} />

      {WALL_IDS.map((id, i) => {
        const w = walls[id];
        return (
          <div key={id} className="wall-row">
            <div className="wall-row-head">
              <span className="wall-name">{WALL_LABEL[id]}</span>
              <div className="segmented small" role="radiogroup" aria-label={`${WALL_LABEL[id]} wall mode`}>
                {(['flat', 'slope', 'auto'] as const).map((m) => (
                  <button key={m} role="radio" aria-checked={modeOf(w) === m} className={modeOf(w) === m ? 'on' : ''} onClick={() => changeMode(id, m)}>
                    {m[0].toUpperCase() + m.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            {w.mode === 'flat' && (
              <NumberField label="Height" value={w.height} onChange={(v) => setWall(id, { mode: 'flat', height: v })} min={MIN_H} max={MAX_H} step={0.5} />
            )}
            {w.mode === 'slope' && (
              <>
                <NumberField label="Start height" value={w.start} onChange={(v) => setWall(id, { ...w, start: v })} min={MIN_H} max={MAX_H} step={0.5} />
                <NumberField label="End height" value={w.end} onChange={(v) => setWall(id, { ...w, end: v })} min={MIN_H} max={MAX_H} step={0.5} />
              </>
            )}
            {w.mode === 'auto' && (
              <p className="hint">
                Slopes from {ends[i].start.toFixed(0)} to {ends[i].end.toFixed(0)} mm to meet its neighbours.
              </p>
            )}
          </div>
        );
      })}

      <div>
        <div className="field-head">
          <span className="label-strong">Corner transition</span>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Corner transition">
          {(['linear', 'smooth', 'step'] as const).map((m) => (
            <button key={m} role="radio" aria-checked={transition === m} className={transition === m ? 'on' : ''} onClick={() => set('cornerTransition', m)}>
              {m[0].toUpperCase() + m.slice(1)}
            </button>
          ))}
        </div>
        <p className="hint">How the rim height changes around each rounded corner.</p>
      </div>
    </>
  );
}

/**
 * Unrolled perimeter: x = distance around the box (front → right → back → left),
 * y = rim height. Drag a handle to change the height at that end of a wall.
 */
function HeightChart({
  walls,
  ends,
  transition,
  onChange,
}: {
  walls: BoxParams['walls'];
  ends: Ends;
  transition: BoxParams['cornerTransition'];
  onChange: (id: WallId, w: WallHeight) => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const setInteracting = useBoxStore((s) => s.setInteracting);

  const top = Math.max(20, Math.ceil(Math.max(...ends.flatMap((e) => [e.start, e.end])) / 10) * 10 + 10);
  const py = (h: number) => PAD.t + (1 - h / top) * (H - PAD.t - PAD.b);
  const hy = (y: number) => (1 - (y - PAD.t) / (H - PAD.t - PAD.b)) * top;

  const curve = useMemo(() => {
    const d = { wallEnds: ends, cornerTransition: transition };
    const pts: string[] = [];
    const N = 160;
    for (let i = 0; i <= N; i++) {
      const p = (i / N) * 8;
      pts.push(`${px(p).toFixed(1)},${py(heightAt(p === 8 ? 7.9999 : p, d)).toFixed(1)}`);
    }
    return pts.join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ends, transition, top]);

  /** Apply a new height at one end of a wall; flat walls become slopes unless `keepFlat`. */
  const apply = (k: number, which: 'start' | 'end', h: number, keepFlat: boolean) => {
    const id = WALL_IDS[k];
    const hh = Math.min(MAX_H, Math.max(MIN_H, Math.round(h)));
    const cur = walls[id];
    const e = ends[k];
    if (keepFlat) onChange(id, { mode: 'flat', height: hh });
    else onChange(id, { mode: 'slope', start: cur.mode === 'slope' ? cur.start : e.start, end: cur.mode === 'slope' ? cur.end : e.end, [which]: hh });
  };

  const startDrag = (ev: React.PointerEvent<SVGCircleElement>) => {
    ev.preventDefault();
    (ev.target as Element).setPointerCapture(ev.pointerId);
    setInteracting(true);
  };
  const onDrag = (k: number, which: 'start' | 'end') => (ev: React.PointerEvent<SVGCircleElement>) => {
    if (!(ev.target as Element).hasPointerCapture(ev.pointerId)) return;
    const rect = svgRef.current!.getBoundingClientRect();
    const y = ((ev.clientY - rect.top) / rect.height) * H;
    apply(k, which, hy(y), ev.shiftKey);
  };
  const endDrag = (ev: React.PointerEvent<SVGCircleElement>) => {
    (ev.target as Element).releasePointerCapture(ev.pointerId);
    setInteracting(false);
  };
  const onKey = (k: number, which: 'start' | 'end') => (ev: React.KeyboardEvent) => {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    const step = (ev.shiftKey ? 10 : 1) * (ev.key === 'ArrowUp' ? 1 : -1);
    apply(k, which, ends[k][which] + step, false);
  };

  const gridLines = [0, 0.5, 1].map((f) => Math.round((top * f) / 10) * 10);

  return (
    <div className="chart-wrap">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="height-chart" role="group" aria-label="Rim height around the box, unrolled. Drag the handles to change wall heights.">
        {[0, 1, 2, 3].map((k) => (
          <g key={k}>
            <rect x={px(2 * k + 1)} y={PAD.t} width={px(2 * k + 2) - px(2 * k + 1)} height={H - PAD.t - PAD.b} className="chart-corner" />
            <text x={(px(2 * k) + px(2 * k + 1)) / 2} y={H - 6} textAnchor="middle" className="chart-label">
              {WALL_LABEL[WALL_IDS[k]]}
            </text>
          </g>
        ))}
        {gridLines.map((g) => (
          <g key={g}>
            <line x1={PAD.l} x2={W - PAD.r} y1={py(g)} y2={py(g)} className="chart-grid" />
            <text x={PAD.l - 4} y={py(g) + 3} textAnchor="end" className="chart-label">
              {g}
            </text>
          </g>
        ))}
        <polyline points={curve} className="chart-line" />
        {[0, 1, 2, 3].flatMap((k) =>
          (['start', 'end'] as const).map((which) => {
            const p = 2 * k + (which === 'start' ? 0 : 1);
            const h = ends[k][which];
            return (
              <circle
                key={`${k}${which}`}
                cx={px(p)}
                cy={py(h)}
                r={6}
                tabIndex={0}
                role="slider"
                aria-label={`${WALL_LABEL[WALL_IDS[k]]} wall ${which} height`}
                aria-valuemin={MIN_H}
                aria-valuemax={MAX_H}
                aria-valuenow={Math.round(h)}
                className="chart-handle"
                onPointerDown={startDrag}
                onPointerMove={onDrag(k, which)}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={onKey(k, which)}
              />
            );
          }),
        )}
      </svg>
      <p className="hint">Drag a handle to slope a wall. Hold Shift to keep it flat.</p>
    </div>
  );
}
