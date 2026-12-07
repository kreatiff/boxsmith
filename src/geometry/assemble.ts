import type { ManifoldToplevel, Manifold } from 'manifold-3d/manifold.js';
import { derive, type Derived, type Warning } from '../model/derive';
import type { BoxParams } from '../model/schema';
import { buildDividers } from './dividers';
import { heightAt } from './heights';
import { arcSegmentsFor, ringPoints, type Footprint } from './path';
import { wallProfile } from './profile';
import { sweepShell } from './shell';

export type Quality = 'preview' | 'full';

export type BuildStats = {
  outer: { w: number; d: number; h: number };
  inner: { w: number; d: number };
  /** mm³ */
  volume: number;
  triangles: number;
  genus: number;
};

export type BuildResult = {
  positions: Float32Array;
  indices: Uint32Array;
  stats: BuildStats;
  warnings: Warning[];
};

/** How far the floor reaches into the walls so the union fuses cleanly (never butt faces together). */
const FLOOR_OVERLAP = 0.05;

export function buildBox(m: ManifoldToplevel, params: BoxParams, quality: Quality = 'full'): BuildResult {
  const d = derive(params);
  const fp: Footprint = {
    halfW: d.outerW / 2,
    halfD: d.outerD / 2,
    radius: d.rOuter,
    arcSegments: arcSegmentsFor(d.rOuter, quality === 'full' ? 0.6 : 2),
  };

  const owned: Manifold[] = [];
  const track = <T extends Manifold>(x: T) => (owned.push(x), x);
  try {
    const shell = track(buildShell(m, fp, d, quality));
    const floor = track(buildFloor(m, fp, d));
    const dividers = buildDividers(m, fp, d);
    const body = track(m.Manifold.union(shell, floor));
    const box = dividers ? track(m.Manifold.union(body, track(dividers))) : body;

    const status = box.status();
    if (status !== 'NoError') throw new Error(`Geometry kernel error: ${status}`);

    const mesh = box.getMesh();
    const bb = box.boundingBox();
    return {
      positions: mesh.vertProperties.slice(),
      indices: mesh.triVerts.slice(),
      stats: {
        outer: { w: bb.max[0] - bb.min[0], d: bb.max[1] - bb.min[1], h: bb.max[2] - bb.min[2] },
        inner: { w: d.innerW, d: d.innerD },
        volume: box.volume(),
        triangles: mesh.triVerts.length / 3,
        genus: box.genus(),
      },
      warnings: d.warnings,
    };
  } finally {
    for (const x of owned) x.delete();
  }
}

function buildShell(m: ManifoldToplevel, fp: Footprint, d: Derived, quality: Quality): Manifold {
  const profile = wallProfile(d.wall, d.chamfer, d.rim, quality === 'full' ? 8 : 3);
  const raw = sweepShell(fp, profile, (p) => heightAt(p, d));
  const shell = m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: raw.positions, triVerts: raw.indices }));
  const status = shell.status();
  if (status !== 'NoError') {
    shell.delete();
    throw new Error(`Wall shell is not watertight (${status})`);
  }
  return shell;
}

function buildFloor(m: ManifoldToplevel, fp: Footprint, d: Derived): Manifold {
  const outline = ringPoints(fp, d.wall - FLOOR_OVERLAP).map((pt) => [pt.x, pt.y] as [number, number]);
  const cs = m.CrossSection.ofPolygons([outline]);
  try {
    return m.Manifold.extrude(cs, d.floor);
  } finally {
    cs.delete();
  }
}
