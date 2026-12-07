import { ringPoints, type Footprint, type RingPoint } from './path';
import type { ProfileVertex } from './profile';

export type RawMesh = { positions: Float32Array; indices: Uint32Array };

/**
 * Sweep a wall cross-section around the perimeter.
 *
 * Every profile vertex becomes a ring of 3D points; neighbouring rings are
 * stitched into a triangle strip, and the last ring connects back to the first.
 * The result is one closed, watertight solid (a ring/torus shape) with shared vertices.
 */
export function sweepShell(fp: Footprint, profile: ProfileVertex[], height: (p: number) => number): RawMesh {
  const ringCache = new Map<number, RingPoint[]>();
  const ringsXY = profile.map((v) => {
    let r = ringCache.get(v.inset);
    if (!r) {
      r = ringPoints(fp, v.inset);
      ringCache.set(v.inset, r);
    }
    return r;
  });

  const positions: number[] = [];
  const ringStart: number[] = [];
  profile.forEach((v, i) => {
    ringStart.push(positions.length / 3);
    for (const pt of ringsXY[i]) {
      const z = v.z === 'bottom' ? v.dz : height(pt.p) + v.dz;
      positions.push(pt.x, pt.y, z);
    }
  });

  const indices: number[] = [];
  const n = profile.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    zipRings(ringsXY[i], ringStart[i], ringsXY[j], ringStart[j], indices);
  }

  const pos = new Float32Array(positions);
  const idx = new Uint32Array(indices);
  if (signedVolume(pos, idx) < 0) flipWinding(idx);
  return { positions: pos, indices: idx };
}

/**
 * Stitch two closed rings into a triangle strip by walking both in order of
 * their perimeter parameter. Works when the rings have different point counts
 * (e.g. a sharp inner corner against a rounded outer corner).
 */
function zipRings(a: RingPoint[], aOff: number, b: RingPoint[], bOff: number, out: number[]) {
  const na = a.length;
  const nb = b.length;
  const pa = (i: number) => a[i % na].p + 8 * Math.floor(i / na);
  const pb = (j: number) => b[j % nb].p + 8 * Math.floor(j / nb);
  const ia = (i: number) => aOff + (i % na);
  const ib = (j: number) => bOff + (j % nb);

  let i = 0;
  let j = 0;
  while (i < na || j < nb) {
    const advanceA = j >= nb || (i < na && pa(i + 1) <= pb(j + 1));
    if (advanceA) {
      out.push(ia(i), ia(i + 1), ib(j));
      i++;
    } else {
      out.push(ia(i), ib(j + 1), ib(j));
      j++;
    }
  }
}

export function signedVolume(pos: Float32Array, idx: Uint32Array): number {
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3;
    const b = idx[t + 1] * 3;
    const c = idx[t + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

function flipWinding(idx: Uint32Array) {
  for (let t = 0; t < idx.length; t += 3) {
    const tmp = idx[t + 1];
    idx[t + 1] = idx[t + 2];
    idx[t + 2] = tmp;
  }
}
