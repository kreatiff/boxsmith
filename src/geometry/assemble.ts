import type { ManifoldToplevel, Manifold } from 'manifold-3d/manifold.js';
import { derive, type Derived, type Warning } from '../model/derive';
import type { BoxParams } from '../model/schema';
import { buildDividers } from './dividers';
import { heightAt } from './heights';
import { buildLidParts, hingeTongueCutter, layoutLid } from './lid';
import { measure, type Measurements } from './measure';
import { arcSegmentsFor, ringPoints, type Footprint } from './path';
import { wallProfile } from './profile';
import { sweepShell } from './shell';

export type Quality = 'preview' | 'full';

export type BuildStats = {
  outer: { w: number; d: number; h: number };
  inner: { w: number; d: number };
  /** mm³ */
  volume: number;
  /** mm³ of the separate lid part (0 without a lid). */
  lidVolume: number;
  /** Height of the lid part itself, plate plus rib or knuckles (0 without a lid). */
  lidHeight: number;
  /** Overall height with the lid closed (the box height without a lid). */
  closedHeight: number;
  triangles: number;
  genus: number;
};

export type LidResult = {
  /** Print layout: top face down, placed beside the box. */
  positions: Float32Array;
  indices: Uint32Array;
  /** Map a print-layout point back to the closed pose: (x, −(y − ty)…) — see `layoutLid`. */
  tx: number;
  ty: number;
  tz: number;
  /** Hinge axis in the closed pose, or null. */
  hinge: { y: number; z: number } | null;
  /** Bounding box in the print layout. */
  bounds: { min: [number, number, number]; max: [number, number, number] };
  volume: number;
  triangles: number;
};

export type BuildResult = {
  positions: Float32Array;
  indices: Uint32Array;
  lid: LidResult | null;
  stats: BuildStats;
  /** Numbers for the detailed dimension overlay. */
  dims: Measurements;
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
    const lidParts = buildLidParts(m, fp, d);
    if (lidParts) {
      track(lidParts.lid);
      if (lidParts.boxHinge) track(lidParts.boxHinge);
      if (lidParts.boxLatch) track(lidParts.boxLatch);
      if (lidParts.boxMagnet) track(lidParts.boxMagnet);
    }
    const base = track(m.Manifold.union(shell, floor));
    const withDividers = dividers ? track(m.Manifold.union(base, track(dividers))) : base;
    // Hinged lid on a stacking-lip box: remove the back-wall tongue so the lid can swing; then add the hinge knuckles.
    const tongueCut = hingeTongueCutter(m, fp, d);
    let carved = withDividers;
    if (tongueCut) {
      track(tongueCut);
      carved = track(m.Manifold.difference(withDividers, tongueCut));
    }
    const extras = [lidParts?.boxHinge, lidParts?.boxLatch, lidParts?.boxMagnet].filter((x): x is Manifold => !!x);
    const box = extras.length ? track(m.Manifold.union([carved, ...extras])) : carved;

    const status = box.status();
    if (status !== 'NoError') throw new Error(`Geometry kernel error: ${status}`);

    const mesh = box.getMesh();
    const bb = box.boundingBox();

    const warnings = [...d.warnings];
    const bed = { x: params.printer.bedX, y: params.printer.bedY };
    const fits = (w: number, h: number) => (w <= bed.x && h <= bed.y) || (w <= bed.y && h <= bed.x);
    const has = (id: string) => warnings.some((x) => x.id === id);
    // The real mesh can be bigger than the nominal footprint (hinge knuckles, latch tabs, bead overhang).
    const bw = bb.max[0] - bb.min[0];
    const bd = bb.max[1] - bb.min[1];
    if (!has('bed-size') && !fits(bw, bd)) {
      warnings.push({ id: 'bed-size', message: `Footprint ${bw.toFixed(0)} × ${bd.toFixed(0)} mm (with hinge, latches and rim) is larger than the ${bed.x} × ${bed.y} mm bed.` });
    }
    if (!has('bed-height') && bb.max[2] > params.printer.bedZ) {
      warnings.push({ id: 'bed-height', message: `Tallest point is above the ${params.printer.bedZ} mm printer height.` });
    }

    let lid: LidResult | null = null;
    if (lidParts) {
      const placed = layoutLid(lidParts.lid, d, bb, bed);
      track(placed.solid);
      const lm = placed.solid.getMesh();
      if (placed.solid.status() !== 'NoError') throw new Error(`Lid geometry error: ${placed.solid.status()}`);
      const lb = placed.solid.boundingBox();
      const cw = Math.max(bb.max[0], lb.max[0]) - Math.min(bb.min[0], lb.min[0]);
      const cd = Math.max(bb.max[1], lb.max[1]) - Math.min(bb.min[1], lb.min[1]);
      if (fits(bw, bd) && !fits(cw, cd)) {
        warnings.push({ id: 'lid-bed', message: `Box and lid together take ${cw.toFixed(0)} × ${cd.toFixed(0)} mm in the print layout — more than the bed. Print them one at a time (export the STLs separately).` });
      }
      lid = {
        positions: lm.vertProperties.slice(),
        indices: lm.triVerts.slice(),
        tx: placed.tx,
        ty: placed.ty,
        tz: placed.tz,
        hinge: lidParts.hinge ? { y: lidParts.hinge.y, z: lidParts.hinge.z } : null,
        bounds: { min: [lb.min[0], lb.min[1], lb.min[2]], max: [lb.max[0], lb.max[1], lb.max[2]] },
        volume: placed.solid.volume(),
        triangles: lm.triVerts.length / 3,
      };
    }
    return {
      positions: mesh.vertProperties.slice(),
      indices: mesh.triVerts.slice(),
      lid,
      stats: {
        outer: { w: bb.max[0] - bb.min[0], d: bb.max[1] - bb.min[1], h: bb.max[2] - bb.min[2] },
        inner: { w: d.innerW, d: d.innerD },
        volume: box.volume(),
        lidVolume: lid ? lid.volume : 0,
        lidHeight: lid ? lid.bounds.max[2] - lid.bounds.min[2] : 0,
        // Closed pose maps print-layout z to tz − z (see layoutLid), so the lid's lowest print point is its top.
        closedHeight: Math.max(bb.max[2], lid ? lid.tz - lid.bounds.min[2] : -Infinity) - bb.min[2],
        triangles: mesh.triVerts.length / 3,
        genus: box.genus(),
      },
      dims: measure(d, fp),
      warnings,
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
