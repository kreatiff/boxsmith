import { dividerRuns, type Derived } from '../model/derive';
import { WALL_IDS, type WallId } from '../model/schema';
import { dividerTops, wallHeightsAtDivider } from './dividers';
import type { Footprint } from './path';

/** A clear stretch along one axis, origin at the box centre. */
export type Gap = { from: number; to: number };

/** Numbers for the detailed dimension overlay (mm, origin at the box centre, z up from the bed). */
export type Measurements = {
  /** Nominal outer size, without hinge knuckles, latches or a bead rim. */
  outer: { w: number; d: number };
  inner: { w: number; d: number };
  wall: number;
  floor: number;
  /** Rim height at both ends of each wall, in CCW order: front runs left → right, right runs front → back, and so on. */
  walls: { id: WallId; start: number; end: number }[];
  /** Clear widths between the inner wall faces and the dividers: along X (left → right) and Y (front → back). */
  gaps: { x: Gap[]; y: Gap[] };
  /** Lowest and highest divider top, and a point on top of one divider to hang the label on. Null without dividers. */
  dividers: null | { min: number; max: number; at: [number, number, number] };
  /** Highest point of the rim line. */
  top: number;
  /** Stacking lip height (0 for recess-only boxes) and the depth of the recess under the walls, or null without a stacking lip. */
  lip: null | { height: number; recess: number };
};

/** Gaps between the inner faces at ±inner/2 and dividers of thickness t centred at `centres` (sorted). */
export function gapsAlong(inner: number, centres: number[], t: number): Gap[] {
  const edges = [-inner / 2, ...centres.flatMap((c) => [c - t / 2, c + t / 2]), inner / 2];
  const out: Gap[] = [];
  // A divider may sink 0.2 mm into a wall, so a gap at the wall can be slightly negative; that is no gap.
  for (let i = 0; i < edges.length; i += 2) if (edges[i + 1] - edges[i] > 0.05) out.push({ from: edges[i], to: edges[i + 1] });
  return out;
}

export function measure(d: Derived, fp: Footprint): Measurements {
  const dv = d.dividers;
  let dividers: Measurements['dividers'] = null;
  for (const r of dividerRuns(d)) {
    const inner = (r.axis === 'x' ? d.innerD : d.innerW) / 2;
    const [ta, tb] = dividerTops(...wallHeightsAtDivider(r.axis, r.at, fp, d), d);
    // Same top line as buildDividers: level through the wall overlap, straight between the inner wall faces.
    const top = (s: number) => {
      const u = Math.min(1, Math.max(0, (s + inner) / (2 * inner)));
      return ta + u * (tb - ta);
    };
    const lo = Math.min(top(r.from), top(r.to));
    const hi = Math.max(top(r.from), top(r.to));
    if (!dividers) {
      const mid = (r.from + r.to) / 2;
      const at: [number, number, number] = r.axis === 'x' ? [r.at, mid, top(mid)] : [mid, r.at, top(mid)];
      dividers = { min: lo, max: hi, at };
    } else {
      dividers.min = Math.min(dividers.min, lo);
      dividers.max = Math.max(dividers.max, hi);
    }
  }
  return {
    outer: { w: d.outerW, d: d.outerD },
    inner: { w: d.innerW, d: d.innerD },
    wall: d.wall,
    floor: d.floor,
    walls: WALL_IDS.map((id, i) => ({ id, start: d.wallEnds[i].start, end: d.wallEnds[i].end })),
    gaps: { x: gapsAlong(d.innerW, dv.xs, dv.thickness), y: gapsAlong(d.innerD, dv.ys, dv.thickness) },
    dividers,
    top: d.maxHeight,
    lip: d.rim.style === 'lip' ? { height: d.rim.size, recess: d.rim.recess } : null,
  };
}
