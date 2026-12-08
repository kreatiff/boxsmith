import type { Manifold, ManifoldToplevel } from 'manifold-3d/manifold.js';
import { dividerRuns, type Derived } from '../model/derive';
import { heightAt } from './heights';
import { MIN_RADIUS, ringPoints, type Footprint } from './path';

/** How far dividers reach into the walls so the union fuses (never butt faces together). */
const WALL_OVERLAP = 0.2;

const HALF_PI = Math.PI / 2;
const clamp1 = (v: number) => Math.min(1, Math.max(-1, v));

/** Perimeter parameter (see path.ts) where an X-divider at x = c meets the front or back wall. */
export function pAtX(c: number, fp: Footprint, back: boolean): number {
  const r = fp.radius;
  const cx = fp.halfW - r;
  if (!back) {
    if (c < -cx) return 7 + (2 * Math.PI - Math.acos(clamp1((c + cx) / r)) - Math.PI) / HALF_PI;
    if (c > cx) return 1 + (-Math.acos(clamp1((c - cx) / r)) + HALF_PI) / HALF_PI;
    return cx > 1e-9 ? (c + cx) / (2 * cx) : 0.5;
  }
  if (c > cx) return 3 + Math.acos(clamp1((c - cx) / r)) / HALF_PI;
  if (c < -cx) return 5 + (Math.acos(clamp1((c + cx) / r)) - HALF_PI) / HALF_PI;
  return cx > 1e-9 ? 4 + (cx - c) / (2 * cx) : 4.5;
}

/** Perimeter parameter where a Y-divider at y = c meets the right or left wall. */
export function pAtY(c: number, fp: Footprint, left: boolean): number {
  const r = fp.radius;
  const cy = fp.halfD - r;
  if (!left) {
    if (c < -cy) return 1 + (Math.asin(clamp1((c + cy) / r)) + HALF_PI) / HALF_PI;
    if (c > cy) return 3 + Math.asin(clamp1((c - cy) / r)) / HALF_PI;
    return cy > 1e-9 ? 2 + (c + cy) / (2 * cy) : 2.5;
  }
  if (c > cy) return 5 + (Math.PI - Math.asin(clamp1((c - cy) / r)) - HALF_PI) / HALF_PI;
  if (c < -cy) return 7 + (Math.PI - Math.asin(clamp1((c + cy) / r)) - Math.PI) / HALF_PI;
  return cy > 1e-9 ? 6 + (cy - c) / (2 * cy) : 6.5;
}

/** Divider top heights at its two ends (start = front/left, end = back/right). */
export function dividerTops(hStart: number, hEnd: number, d: Derived): [number, number] {
  const dv = d.dividers;
  const min = d.floor + 0.4;
  const top = (h: number) => {
    if (dv.heightMode === 'fixed') return dv.heightValue;
    const base = h - dv.followOffset;
    return dv.heightMode === 'percent' ? (h * dv.heightValue) / 100 : base;
  };
  const clamp = (v: number) => Math.min(d.maxHeight, Math.max(min, v));
  return [clamp(top(hStart)), clamp(top(hEnd))];
}

/**
 * Wall heights where a divider meets the inner wall faces: [front, back] for an X divider at x = at,
 * [left, right] for a Y divider at y = at. Feed them to `dividerTops` for the divider's own top line.
 */
export function wallHeightsAtDivider(axis: 'x' | 'y', at: number, fp: Footprint, d: Derived): [number, number] {
  const inFp: Footprint = {
    ...fp,
    halfW: fp.halfW - d.wall,
    halfD: fp.halfD - d.wall,
    radius: Math.max(MIN_RADIUS, fp.radius - d.wall),
  };
  return axis === 'x'
    ? [heightAt(pAtX(at, inFp, false), d), heightAt(pAtX(at, inFp, true), d)]
    : [heightAt(pAtY(at, inFp, true), d), heightAt(pAtY(at, inFp, false), d)];
}

/**
 * All dividers fused into one solid, trimmed to the cavity (plus a small overlap into the walls),
 * or null when there are none.
 */
export function buildDividers(m: ManifoldToplevel, fp: Footprint, d: Derived): Manifold | null {
  const dv = d.dividers;
  const runs = dividerRuns(d);
  if (!runs.length) return null;

  const owned: Manifold[] = [];
  const track = <T extends Manifold>(x: T) => (owned.push(x), x);
  try {
    const zb = d.floor * 0.5;
    const t = dv.thickness;

    /**
     * A slab of thickness t covering [s0, s1] along the divider. Its top follows the line from `ha` to `hb`
     * between the inner wall faces (±inner) and stays level through the wall overlap, so it never rises above
     * the wall it joins. A partial run keeps the same top line as the full divider would have.
     */
    const slab = (s0: number, s1: number, inner: number, ha: number, hb: number): Manifold => {
      const [ta, tb] = dividerTops(ha, hb, d);
      const top = (s: number) => (s <= -inner ? ta : s >= inner ? tb : ta + ((s + inner) / (2 * inner)) * (tb - ta));
      const pts: [number, number][] = [
        [s0, zb],
        [s1, zb],
        [s1, top(s1)],
      ];
      if (s0 < inner && inner < s1) pts.push([inner, tb]);
      if (s0 < -inner && -inner < s1) pts.push([-inner, ta]);
      pts.push([s0, top(s0)]);
      const cs = m.CrossSection.ofPolygons([pts]);
      try {
        return track(m.Manifold.extrude(cs, t)); // local (s, z, thickness)
      } finally {
        cs.delete();
      }
    };

    const parts: Manifold[] = [];
    for (const r of runs) {
      // Ends that meet a wall run on into it (the cavity prism below trims them to a small overlap).
      const half = r.axis === 'x' ? fp.halfD : fp.halfW;
      const s0 = r.fromWall ? -half : r.from;
      const s1 = r.toWall ? half : r.to;
      // The divider meets the INNER wall face, so read the wall height where the inner outline is.
      const [hA, hB] = wallHeightsAtDivider(r.axis, r.at, fp, d);
      if (r.axis === 'x') {
        // rotateX(90): (s, z, t) → (s, -t, z); rotateZ(90): → (t, s, z). Thickness ends up along +X.
        const s = track(slab(s0, s1, d.innerD / 2, hA, hB).rotate([90, 0, 90]));
        parts.push(track(s.translate([r.at - t / 2, 0, 0])));
      } else {
        const s = track(slab(s0, s1, d.innerW / 2, hA, hB).rotate([90, 0, 0])); // thickness ends up along -Y
        parts.push(track(s.translate([0, r.at + t / 2, 0])));
      }
    }

    const all = track(m.Manifold.union(parts));
    const outline = ringPoints(fp, Math.max(0.05, d.wall - WALL_OVERLAP)).map((pt) => [pt.x, pt.y] as [number, number]);
    const cs = m.CrossSection.ofPolygons([outline]);
    const prism = track(m.Manifold.extrude(cs, d.maxHeight + 2));
    cs.delete();
    return m.Manifold.intersection(all, prism);
  } finally {
    for (const x of owned) x.delete();
  }
}
