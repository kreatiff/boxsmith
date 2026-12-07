import type { Manifold, ManifoldToplevel } from 'manifold-3d/manifold.js';
import type { Derived } from '../model/derive';
import { heightAt } from './heights';
import type { Footprint } from './path';

const SEGMENTS = 48;

/**
 * Cutters for the thumb notches in the front wall: a circular scoop (chord = width, sagitta = depth)
 * whose axis runs through the wall, so the opening is rounded at the bottom and wider above the wall top.
 * Returns null when there are none. The caller owns the result.
 */
export function buildNotchCutters(m: ManifoldToplevel, fp: Footprint, d: Derived): Manifold | null {
  if (!d.notches.length) return null;
  const owned: Manifold[] = [];
  const track = <T extends Manifold>(x: T) => (owned.push(x), x);
  try {
    const cutters: Manifold[] = [];
    for (const n of d.notches) {
      // Radius of the circle with chord `width` and depth `depth` below the wall top.
      const R = (n.width * n.width) / 4 / (2 * n.depth) + n.depth / 2;
      const hWall = heightAt(0.5, d); // front wall centre
      const zc = hWall + R - n.depth;
      const len = d.wall + 1.1; // out through the wall, ending just inside the inner face
      // cylinder along +Z → rotate X 90° → along −Y, spanning y ∈ [−len, 0]
      const cyl = track(m.Manifold.cylinder(len, R, R, SEGMENTS).rotate([90, 0, 0]));
      cutters.push(track(cyl.translate([n.x, -fp.halfD + d.wall + 0.1, zc])));
    }
    return m.Manifold.union(cutters);
  } finally {
    for (const x of owned) x.delete();
  }
}
