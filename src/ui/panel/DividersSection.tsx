import { useMemo, useRef } from 'react';
import { useBoxStore } from '../../store/useBoxStore';
import { derive } from '../../model/derive';
import type { DividerSet } from '../../model/schema';
import { NumberField } from './NumberField';

type Axis = 'x' | 'y';

export function DividersSection() {
  const params = useBoxStore((s) => s.params);
  const setDividers = useBoxStore((s) => s.setDividers);
  const dv = params.dividers;
  const d = useMemo(() => derive(params), [params]);

  const setCount = (axis: Axis, n: number) => setDividers({ [axis]: { mode: 'count', count: Math.round(n) } });
  const countOf = (set: DividerSet) => (set.mode === 'count' ? set.count : set.positions.length);

  return (
    <>
      <NumberField label="Dividers across (X)" unit="" value={countOf(dv.x)} onChange={(v) => setCount('x', v)} min={0} max={12} step={1} hint="Walls running front to back." />
      <NumberField label="Dividers along (Y)" unit="" value={countOf(dv.y)} onChange={(v) => setCount('y', v)} min={0} max={12} step={1} hint="Walls running left to right." />

      <DividerMap />

      <NumberField label="Divider thickness" value={dv.thickness} onChange={(v) => setDividers({ thickness: v })} min={0.4} max={6} step={0.05} />

      <div>
        <div className="field-head">
          <span className="label-strong">Divider height</span>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Divider height mode">
          {(
            [
              ['follow', 'Follow walls'],
              ['percent', '% of walls'],
              ['fixed', 'Fixed'],
            ] as const
          ).map(([m, label]) => (
            <button key={m} role="radio" aria-checked={dv.heightMode === m} className={dv.heightMode === m ? 'on' : ''} onClick={() => setDividers({ heightMode: m })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {dv.heightMode === 'follow' && (
        <NumberField label="Drop below wall line" value={dv.followOffset} onChange={(v) => setDividers({ followOffset: v })} min={0} max={50} step={0.5} />
      )}
      {dv.heightMode === 'percent' && (
        <NumberField label="Height" unit="%" value={Math.min(100, dv.heightValue)} onChange={(v) => setDividers({ heightValue: v })} min={5} max={100} step={1} />
      )}
      {dv.heightMode === 'fixed' && (
        <NumberField label="Height" value={dv.heightValue} onChange={(v) => setDividers({ heightValue: v })} min={2} max={300} step={0.5} hint={`Measured from the bottom. Walls reach ${d.maxHeight.toFixed(0)} mm at most.`} />
      )}
    </>
  );
}

const W = 288;
const PAD = 8;

/**
 * Top-down view of the inside of the box. Drag a divider to move it (snaps to 1 mm),
 * double-click empty space to add one, drag it out of the box to remove it.
 */
function DividerMap() {
  const params = useBoxStore((s) => s.params);
  const setDividers = useBoxStore((s) => s.setDividers);
  const setInteracting = useBoxStore((s) => s.setInteracting);
  const d = useMemo(() => derive(params), [params]);
  const svgRef = useRef<SVGSVGElement>(null);
  /** Divider positions when the drag began; a dragged divider stops short of its neighbours instead of merging into them. */
  const dragBase = useRef<number[]>([]);

  const scale = (W - 2 * PAD) / d.innerW;
  const H = Math.round(d.innerD * scale + 2 * PAD);
  // World → svg. Y is flipped so the front (−Y) is at the bottom.
  const sx = (x: number) => PAD + (x + d.innerW / 2) * scale;
  const sy = (y: number) => H - PAD - (y + d.innerD / 2) * scale;

  const dims = { x: d.innerW, y: d.innerD };
  const resolved = { x: d.dividers.xs.map((v) => v + d.innerW / 2), y: d.dividers.ys.map((v) => v + d.innerD / 2) };

  /** Write the full resolved list back as explicit positions. */
  const commit = (axis: Axis, list: number[]) => {
    const inner = dims[axis];
    const clean = list.map((v) => Math.round(Math.min(inner, Math.max(0, v)))).sort((a, b) => a - b);
    setDividers({ [axis]: { mode: 'positions', positions: clean } });
  };

  const toLocal = (ev: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const py = ((ev.clientY - r.top) / r.height) * H;
    return { x: (px - PAD) / scale, y: (H - PAD - py) / scale }; // mm from inner left / front
  };

  /** Move divider `index` to `pos`, keeping a printable gap to the dividers either side (and never reordering). */
  const moveTo = (axis: Axis, base: number[], index: number, pos: number) => {
    const gap = d.dividers.thickness + 0.4;
    const lo = index > 0 ? Math.ceil(base[index - 1] + gap) : -Infinity;
    const hi = index < base.length - 1 ? Math.floor(base[index + 1] - gap) : Infinity;
    if (lo > hi) return;
    const next = [...base];
    next[index] = Math.min(hi, Math.max(lo, pos));
    commit(axis, next);
  };

  const drag = (axis: Axis, index: number) => ({
    onPointerDown: (ev: React.PointerEvent<SVGElement>) => {
      ev.preventDefault();
      (ev.currentTarget as Element).setPointerCapture(ev.pointerId);
      dragBase.current = [...resolved[axis]];
      setInteracting(true);
    },
    onPointerMove: (ev: React.PointerEvent<SVGElement>) => {
      if (!(ev.currentTarget as Element).hasPointerCapture(ev.pointerId)) return;
      moveTo(axis, dragBase.current, index, toLocal(ev)[axis]);
    },
    onPointerUp: (ev: React.PointerEvent<SVGElement>) => {
      (ev.currentTarget as Element).releasePointerCapture(ev.pointerId);
      setInteracting(false);
      const pos = toLocal(ev)[axis];
      const across = axis === 'x' ? toLocal(ev).y : toLocal(ev).x;
      const acrossMax = axis === 'x' ? d.innerD : d.innerW;
      if (pos < -4 || pos > dims[axis] + 4 || across < -12 || across > acrossMax + 12) {
        commit(axis, resolved[axis].filter((_, i) => i !== index));
      }
    },
    onKeyDown: (ev: React.KeyboardEvent) => {
      const dir = ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' ? -1 : 0;
      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault();
        commit(axis, resolved[axis].filter((_, i) => i !== index));
      }
      if (!dir) return;
      ev.preventDefault();
      moveTo(axis, resolved[axis], index, resolved[axis][index] + dir * (ev.shiftKey ? 10 : 1));
    },
  });

  const onDouble = (ev: React.MouseEvent) => {
    const { x, y } = toLocal(ev);
    if (x < 0 || y < 0 || x > d.innerW || y > d.innerD) return;
    const gap = d.dividers.thickness + 0.4;
    if (resolved[ev.shiftKey ? 'y' : 'x'].some((v) => Math.abs(v - (ev.shiftKey ? y : x)) < gap)) return; // would merge with an existing divider
    // Add across the longer gap direction: nearer to a vertical line → X divider, else Y.
    if (ev.shiftKey) commit('y', [...resolved.y, y]);
    else commit('x', [...resolved.x, x]);
  };

  // Compartment size labels along each axis.
  const cells = (axis: Axis) => {
    const t = d.dividers.thickness;
    const edges = [0, ...resolved[axis].flatMap((v) => [v - t / 2, v + t / 2]), dims[axis]];
    const out: { mid: number; size: number }[] = [];
    for (let i = 0; i < edges.length; i += 2) out.push({ mid: (edges[i] + edges[i + 1]) / 2, size: edges[i + 1] - edges[i] });
    return out;
  };

  return (
    <div className="chart-wrap">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="divider-map" onDoubleClick={onDouble} role="group" aria-label="Top-down view of the divider layout. Drag a divider to move it.">
        <rect x={PAD} y={PAD} width={d.innerW * scale} height={d.innerD * scale} className="map-cavity" />
        {resolved.x.map((v, i) => (
          <g key={`x${i}`}>
            <line x1={sx(v - d.innerW / 2)} x2={sx(v - d.innerW / 2)} y1={PAD} y2={H - PAD} className="map-div" strokeWidth={Math.max(2, d.dividers.thickness * scale)} />
            <line
              x1={sx(v - d.innerW / 2)}
              x2={sx(v - d.innerW / 2)}
              y1={PAD}
              y2={H - PAD}
              className="map-hit map-hit-x"
              tabIndex={0}
              role="slider"
              aria-label={`Divider ${i + 1} across X, position`}
              aria-valuenow={Math.round(v)}
              aria-valuemin={0}
              aria-valuemax={Math.round(d.innerW)}
              {...drag('x', i)}
            />
          </g>
        ))}
        {resolved.y.map((v, i) => (
          <g key={`y${i}`}>
            <line y1={sy(v - d.innerD / 2)} y2={sy(v - d.innerD / 2)} x1={PAD} x2={W - PAD} className="map-div" strokeWidth={Math.max(2, d.dividers.thickness * scale)} />
            <line
              y1={sy(v - d.innerD / 2)}
              y2={sy(v - d.innerD / 2)}
              x1={PAD}
              x2={W - PAD}
              className="map-hit map-hit-y"
              tabIndex={0}
              role="slider"
              aria-label={`Divider ${i + 1} along Y, position`}
              aria-valuenow={Math.round(v)}
              aria-valuemin={0}
              aria-valuemax={Math.round(d.innerD)}
              {...drag('y', i)}
            />
          </g>
        ))}
        {resolved.x.length > 0 &&
          cells('x').map((c, i) => (
            <text key={`cx${i}`} x={PAD + c.mid * scale} y={H - 1} textAnchor="middle" className="map-label">
              {c.size.toFixed(0)}
            </text>
          ))}
        {resolved.y.length > 0 &&
          cells('y').map((c, i) => (
            <text key={`cy${i}`} x={W - 2} y={H - PAD - c.mid * scale + 3} textAnchor="end" className="map-label">
              {c.size.toFixed(0)}
            </text>
          ))}
      </svg>
      <p className="hint">Drag to move, drag out of the box to delete. Double-click to add an X divider (Shift + double-click for Y). Sizes in mm.</p>
    </div>
  );
}
