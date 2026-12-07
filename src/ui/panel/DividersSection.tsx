import { useMemo, useRef } from 'react';
import { useBoxStore } from '../../store/useBoxStore';
import { derive, dividerRuns } from '../../model/derive';
import type { DividerSet, Dividers } from '../../model/schema';
import {
  compartmentSpan,
  deleteDivider,
  insertDivider,
  otherAxis,
  pruneRemoved,
  removedOf,
  togglePiece,
  type Axis,
  type Layout,
} from '../../model/dividerLayout';
import { NumberField } from './NumberField';

const countOf = (set: DividerSet) => (set.mode === 'count' ? set.count : set.positions.length);

export function DividersSection() {
  const params = useBoxStore((s) => s.params);
  const setDividers = useBoxStore((s) => s.setDividers);
  const dv = params.dividers;
  const d = useMemo(() => derive(params), [params]);

  const setCount = (axis: Axis, n: number) => {
    const count = Math.round(n);
    const counts = { x: countOf(dv.x), y: countOf(dv.y), [axis]: count } as Record<Axis, number>;
    setDividers({ [axis]: { mode: 'count', count }, removed: pruneRemoved(dv.removed, counts) });
  };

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
/** Pointer travel (px) before a press on a divider becomes a drag rather than a click. */
const DRAG_SLOP = 4;
/** Most dividers the schema stores per axis. */
const MAX_PER_AXIS = 20;

/**
 * Top-down view of the inside of the box. A divider is cut into pieces by the dividers crossing it.
 * Click a piece to leave it out (the compartments either side merge) or to put it back; drag a divider to move
 * it (snaps to 1 mm); drag it out of the box to delete it; double-click inside a compartment to split it.
 */
function DividerMap() {
  const params = useBoxStore((s) => s.params);
  const setDividers = useBoxStore((s) => s.setDividers);
  const setInteracting = useBoxStore((s) => s.setInteracting);
  const d = useMemo(() => derive(params), [params]);
  const svgRef = useRef<SVGSVGElement>(null);
  /** The press in progress on a divider piece. `base` = positions when it began; a drag never merges dividers. */
  const press = useRef<{ base: number[]; x0: number; y0: number; dragging: boolean } | null>(null);

  const scale = (W - 2 * PAD) / d.innerW;
  const H = Math.round(d.innerD * scale + 2 * PAD);
  // Local mm (from the inner left / front wall) → svg. Y is flipped so the front is at the bottom.
  const sx = (x: number) => PAD + x * scale;
  const sy = (y: number) => H - PAD - y * scale;

  const t = d.dividers.thickness;
  const dims: Record<Axis, number> = { x: d.innerW, y: d.innerD };
  const layout: Layout = {
    pos: { x: d.dividers.xs.map((v) => v + d.innerW / 2), y: d.dividers.ys.map((v) => v + d.innerD / 2) },
    on: d.dividers.on,
  };

  /**
   * Store a layout. Positions are written only for axes whose dividers moved, were added or removed (so an
   * evenly spaced count stays a count when you only merge compartments) — or that no longer match what is shown.
   */
  const commit = (next: Layout, changed: Axis[] = []) => {
    const patch: Partial<Dividers> = { removed: removedOf(next.on) };
    for (const a of ['x', 'y'] as const) {
      if (changed.includes(a) || countOf(params.dividers[a]) !== layout.pos[a].length) {
        patch[a] = { mode: 'positions', positions: next.pos[a].map((v) => Math.round(Math.min(dims[a], Math.max(0, v)))) };
      }
    }
    setDividers(patch);
  };

  const toLocal = (ev: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const py = ((ev.clientY - r.top) / r.height) * H;
    return { x: (px - PAD) / scale, y: (H - PAD - py) / scale }; // mm from inner left / front
  };

  /** Move divider `index` to `pos`, keeping a printable gap to the dividers either side (and never reordering). */
  const moveTo = (axis: Axis, base: number[], index: number, pos: number) => {
    const gap = t + 0.4;
    const lo = index > 0 ? Math.ceil(base[index - 1] + gap) : -Infinity;
    const hi = index < base.length - 1 ? Math.floor(base[index + 1] - gap) : Infinity;
    if (lo > hi) return;
    const next = [...base];
    next[index] = Math.min(hi, Math.max(lo, pos));
    commit({ ...layout, pos: { ...layout.pos, [axis]: next } }, [axis]);
  };

  const pieceHandlers = (axis: Axis, index: number, piece: number) => ({
    onPointerDown: (ev: React.PointerEvent<SVGElement>) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      (ev.currentTarget as Element).setPointerCapture(ev.pointerId);
      press.current = { base: [...layout.pos[axis]], x0: ev.clientX, y0: ev.clientY, dragging: false };
    },
    onPointerMove: (ev: React.PointerEvent<SVGElement>) => {
      const p = press.current;
      if (!p || !(ev.currentTarget as Element).hasPointerCapture(ev.pointerId)) return;
      if (!p.dragging) {
        if (Math.hypot(ev.clientX - p.x0, ev.clientY - p.y0) < DRAG_SLOP) return;
        p.dragging = true;
        setInteracting(true);
      }
      moveTo(axis, p.base, index, toLocal(ev)[axis]);
    },
    onPointerUp: (ev: React.PointerEvent<SVGElement>) => {
      const p = press.current;
      press.current = null;
      (ev.currentTarget as Element).releasePointerCapture(ev.pointerId);
      if (!p) return;
      if (!p.dragging) {
        commit(togglePiece(layout, axis, index, piece));
        return;
      }
      setInteracting(false);
      const at = toLocal(ev);
      const across = at[otherAxis(axis)];
      const acrossMax = dims[otherAxis(axis)];
      if (at[axis] < -4 || at[axis] > dims[axis] + 4 || across < -12 || across > acrossMax + 12) {
        commit(deleteDivider(layout, axis, index), [axis]);
      }
    },
    onPointerCancel: () => {
      if (press.current?.dragging) setInteracting(false);
      press.current = null;
    },
    onKeyDown: (ev: React.KeyboardEvent) => {
      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault();
        commit(deleteDivider(layout, axis, index), [axis]);
        return;
      }
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        commit(togglePiece(layout, axis, index, piece));
        return;
      }
      const dir = ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' ? -1 : 0;
      if (!dir) return;
      ev.preventDefault();
      moveTo(axis, layout.pos[axis], index, layout.pos[axis][index] + dir * (ev.shiftKey ? 10 : 1));
    },
  });

  /** Double-click: split the compartment under the pointer (Shift: left↔right, Alt: wall to wall). */
  const onDouble = (ev: React.MouseEvent) => {
    if ((ev.target as Element).classList.contains('map-hit')) return; // a double-click on a divider is two clicks
    const at = toLocal(ev);
    if (at.x < 0 || at.y < 0 || at.x > d.innerW || at.y > d.innerD) return;
    const axis: Axis = ev.shiftKey ? 'y' : 'x';
    const pos = at[axis];
    if (layout.pos[axis].length >= MAX_PER_AXIS) return;
    if (layout.pos[axis].some((v) => Math.abs(v - pos) < t + 0.4)) return; // would merge with an existing divider
    const span = ev.altKey ? undefined : compartmentSpan(layout, axis, pos, at[otherAxis(axis)]);
    commit(insertDivider(layout, axis, pos, span), [axis]);
  };

  /** Piece `c` of a divider on `axis` spans between the faces of the crossing dividers either side (local mm). */
  const pieceExtent = (axis: Axis, c: number): [number, number] => {
    const cross = layout.pos[otherAxis(axis)];
    return [c === 0 ? 0 : cross[c - 1] + t / 2, c === cross.length ? dims[otherAxis(axis)] : cross[c] - t / 2];
  };
  /** An svg line along a divider on `axis` at `at`, from `a` to `b` along it (local mm). */
  const seg = (axis: Axis, at: number, a: number, b: number) =>
    axis === 'x' ? { x1: sx(at), x2: sx(at), y1: sy(a), y2: sy(b) } : { y1: sy(at), y2: sy(at), x1: sx(a), x2: sx(b) };

  const runs = dividerRuns(d);
  const strokeW = Math.max(2, t * scale);

  // Compartment size labels along each axis.
  const cells = (axis: Axis) => {
    const edges = [0, ...layout.pos[axis].flatMap((v) => [v - t / 2, v + t / 2]), dims[axis]];
    const out: { mid: number; size: number }[] = [];
    for (let i = 0; i < edges.length; i += 2) out.push({ mid: (edges[i] + edges[i + 1]) / 2, size: edges[i + 1] - edges[i] });
    return out;
  };

  const removedCount = removedOf(layout.on).length;
  const axisName = { x: 'across X', y: 'along Y' };

  return (
    <div className="chart-wrap">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="divider-map" onDoubleClick={onDouble} role="group" aria-label="Top-down view of the divider layout. Drag a divider to move it, click a piece to remove or restore it.">
        <rect x={PAD} y={PAD} width={d.innerW * scale} height={d.innerD * scale} className="map-cavity" />
        {(['x', 'y'] as const).map((axis) =>
          layout.on[axis].map((pieces, i) =>
            pieces.map((kept, c) => {
              if (kept) return null;
              const [a, b] = pieceExtent(axis, c);
              return b > a ? <line key={`g${axis}${i}-${c}`} {...seg(axis, layout.pos[axis][i], a, b)} className="map-ghost" /> : null;
            }),
          ),
        )}
        {runs.map((r) => {
          const half = dims[otherAxis(r.axis)] / 2;
          return <line key={`r${r.axis}${r.index}-${r.from}`} {...seg(r.axis, r.at + dims[r.axis] / 2, r.from + half, r.to + half)} className="map-div" strokeWidth={strokeW} />;
        })}
        {(['x', 'y'] as const).map((axis) =>
          layout.on[axis].map((pieces, i) =>
            pieces.map((kept, c) => {
              const [a, b] = pieceExtent(axis, c);
              const v = layout.pos[axis][i];
              return (
                <line
                  key={`h${axis}${i}-${c}`}
                  {...seg(axis, v, a, Math.max(a + 0.01, b))}
                  className={`map-hit map-hit-${axis}${kept ? '' : ' off'}`}
                  tabIndex={0}
                  role="slider"
                  aria-label={`Divider ${i + 1} ${axisName[axis]}, piece ${c + 1} of ${pieces.length}`}
                  aria-valuenow={Math.round(v)}
                  aria-valuetext={`${Math.round(v)} mm${kept ? '' : ', piece removed'}`}
                  aria-valuemin={0}
                  aria-valuemax={Math.round(dims[axis])}
                  {...pieceHandlers(axis, i, c)}
                >
                  <title>{kept ? 'Click to remove this piece · drag to move' : 'Click to put this piece back · drag to move'}</title>
                </line>
              );
            }),
          ),
        )}
        {layout.pos.x.length > 0 &&
          cells('x').map((c, i) => (
            <text key={`cx${i}`} x={sx(c.mid)} y={H - 1} textAnchor="middle" className="map-label">
              {c.size.toFixed(0)}
            </text>
          ))}
        {layout.pos.y.length > 0 &&
          cells('y').map((c, i) => (
            <text key={`cy${i}`} x={W - 2} y={sy(c.mid) + 3} textAnchor="end" className="map-label">
              {c.size.toFixed(0)}
            </text>
          ))}
      </svg>
      <p className="hint">
        Click a piece of a divider to remove it and merge the compartments either side; click the dashed outline to put it back. Drag to move, drag out of the box to delete.
        Double-click a compartment to split it front to back (Shift: left to right, Alt: wall to wall). Sizes in mm.
      </p>
      {removedCount > 0 && (
        <button className="chip map-reset" onClick={() => commit({ ...layout, on: { x: layout.on.x.map((p) => p.map(() => true)), y: layout.on.y.map((p) => p.map(() => true)) } })}>
          {removedCount === 1 ? 'Restore the removed piece' : `Restore all ${removedCount} removed pieces`}
        </button>
      )}
    </div>
  );
}
