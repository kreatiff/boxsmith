import type { Manifold, ManifoldToplevel } from 'manifold-3d/manifold.js';
import { HINGE_GAP, type Derived } from '../model/derive';
import { ringPoints, type Footprint } from './path';

/** Hinge axis in assembled (lid closed) coordinates. It runs along X. */
export type HingeInfo = { y: number; z: number; x0: number; x1: number; pinR: number; barrelR: number };

export type LidParts = {
  /** The lid in its closed position, on top of the box. */
  lid: Manifold;
  /** Hinge knuckles that belong to the box (null without a hinge). */
  boxHinge: Manifold | null;
  hinge: HingeInfo | null;
};

const OVERLAP = 0.05;
const PLATE_EDGE_GAP = 0.5;
const SEGMENTS = 24;

/**
 * Lid plate with a locating rib underneath, plus (optionally) a filament-pin hinge on the back (+Y) wall.
 *
 * Hinge layout, seen from the side (Y right, Z up), plate on the rim at z = h:
 *
 *            lid plate ───────────┐ ← lid knuckle web
 *   box wall │                     ◯ ← axis at z = h − R, behind the wall
 *            │ box knuckle block ──┘
 *
 * The axis sits below the plate underside, so the plate lifts clear of the rim as it opens,
 * and the lid prints upside-down on its top face with the knuckles pointing up.
 * Every returned solid is owned by the caller.
 */
export function buildLidParts(m: ManifoldToplevel, fp: Footprint, d: Derived): LidParts | null {
  const L = d.lid;
  if (L.mode === 'none') return null;

  const owned: Manifold[] = [];
  const track = <T extends Manifold>(x: T) => (owned.push(x), x);
  const h = L.rimZ;
  const t = L.thickness;

  const extrudeRing = (insetOuter: number, insetInner: number | null, height: number, z: number): Manifold => {
    const outline = (inset: number) => ringPoints(fp, inset).map((pt) => [pt.x, pt.y] as [number, number]);
    const outer = m.CrossSection.ofPolygons([outline(insetOuter)]);
    let cs = outer;
    if (insetInner !== null) {
      const inner = m.CrossSection.ofPolygons([outline(insetInner)]);
      cs = outer.subtract(inner);
      inner.delete();
      outer.delete();
    }
    const solid = m.Manifold.extrude(cs, height);
    cs.delete();
    const moved = solid.translate([0, 0, z]);
    solid.delete();
    return moved;
  };

  try {
    let plate = track(extrudeRing(0, null, t, h));
    if (L.lip) {
      // Groove on the underside that receives the box's stacking-lip tongue (same footprint as the box's own bottom groove).
      let groove = track(extrudeRing(d.wall / 2, d.wall, L.lip.height + 0.01, h - 0.01));
      if (L.hinge) {
        // The tongue is removed along the back wall of a hinged box (see `hingeTongueCutter`), so the groove stops there too.
        const keep = track(m.Manifold.cube([fp.halfW * 4, fp.halfD * 4, h * 4], true).translate([0, tongueEndY(fp, d) + 0.4 - fp.halfD * 2, 0]));
        groove = track(m.Manifold.intersection(groove, keep));
      }
      plate = track(m.Manifold.difference(plate, groove));
    }
    const parts: Manifold[] = [plate];
    if (L.ribH > 0) {
      const o = d.wall + L.clearance;
      let rib = track(extrudeRing(o, o + L.ribT, L.ribH + OVERLAP, h - L.ribH));
      if (L.hinge) {
        // The axis is behind the wall, so the rib's back swings toward the back wall as the lid starts to open.
        // Trim the back of the rib so it has lifted clear of the rim before it can touch the wall.
        const limit = fp.halfD - o - ribRelief(L.hinge.barrelR, L.ribH, d.wall, L.clearance);
        const keep = track(m.Manifold.cube([fp.halfW * 4, fp.halfD * 4, h * 4], true).translate([0, limit - fp.halfD * 2, 0]));
        rib = track(m.Manifold.intersection(rib, keep));
      }
      parts.push(rib);
    }

    let boxHinge: Manifold | null = null;
    let hinge: HingeInfo | null = null;
    const lidParts = [...parts];

    if (L.hinge) {
      const { len, knuckles: n, pinR, barrelR: R } = L.hinge;
      const y0 = fp.halfD + PLATE_EDGE_GAP + R;
      const z0 = h - R;
      const x0 = -len / 2;
      const seg = (len - (n - 1) * HINGE_GAP) / n;
      hinge = { y: y0, z: z0, x0, x1: x0 + len, pinR, barrelR: R };

      const cube = (xa: number, xb: number, ya: number, yb: number, za: number, zb: number) =>
        track(m.Manifold.cube([xb - xa, yb - ya, zb - za]).translate([xa, ya, za]));
      const barrel = (xa: number, xb: number) =>
        track(m.Manifold.cylinder(xb - xa, R, R, SEGMENTS).rotate([0, 90, 0]).translate([xa, y0, z0]));

      const boxSegs: Manifold[] = [];
      const lidSegs: Manifold[] = [];
      for (let i = 0; i < n; i++) {
        const xa = x0 + i * (seg + HINGE_GAP);
        const xb = xa + seg;
        if (i % 2 === 0) {
          // Lid knuckle: extends the plate backwards, then a web up from the barrel.
          lidSegs.push(
            cube(xa, xb, fp.halfD - PLATE_EDGE_GAP, y0 + R, h, h + t),
            cube(xa, xb, y0 - R, y0 + R, z0, h + t),
            barrel(xa, xb),
          );
        } else {
          // Box knuckle: a block anchored into the back wall, below the rim line.
          const zlo = Math.max(0.5, z0 - R - 4);
          boxSegs.push(cube(xa, xb, fp.halfD - 0.6, y0 + R, zlo, z0), barrel(xa, xb));
        }
      }

      // One continuous pin hole; the +X end stays closed for 0.8 mm so the pin cannot slide out.
      const holeLen = len + 1 - 0.8;
      const hole = track(
        m.Manifold.cylinder(holeLen, pinR, pinR, SEGMENTS).rotate([0, 90, 0]).translate([x0 - 1, y0, z0]),
      );

      const lidHinge = track(m.Manifold.union(lidSegs));
      const boxHingeRaw = track(m.Manifold.union(boxSegs));
      lidParts.push(track(m.Manifold.difference(lidHinge, hole)));
      boxHinge = m.Manifold.difference(boxHingeRaw, hole);
    }

    const lid = m.Manifold.union(lidParts);
    return { lid, boxHinge, hinge };
  } finally {
    for (const x of owned) x.delete();
  }
}

/** Tongue and groove stop at the inner face of the back wall when the lid is hinged. */
export function tongueEndY(fp: Footprint, d: Derived): number {
  return fp.halfD - d.wall;
}

/** Removes the stacking-lip tongue along the back wall of a hinged box, so the lid can swing without it. Caller owns it. */
export function hingeTongueCutter(m: ManifoldToplevel, fp: Footprint, d: Derived): Manifold | null {
  const L = d.lid;
  if (!L.hinge || !L.lip) return null;
  const y0 = tongueEndY(fp, d);
  const hgt = L.lip.height + 2;
  return m.Manifold.cube([fp.halfW * 4, fp.halfD, hgt]).translate([-fp.halfW * 2, y0, L.rimZ]);
}

/**
 * How far (mm) to pull the rib's back face away from the back wall so the lid can open about an axis
 * that sits `R` below the plate underside and `PLATE_EDGE_GAP + R` behind the wall. Found by sweeping the angle.
 */
export function ribRelief(R: number, ribH: number, wall: number, clearance: number): number {
  const g = PLATE_EDGE_GAP + R; // axis to outer wall face
  const faceRel = g + wall; // axis to inner wall face (in −y)
  const zBottom = R - ribH; // rib bottom relative to the axis (z)
  for (let relief = 0; relief < 12; relief += 0.25) {
    const a = faceRel + clearance + relief; // axis to rib back face
    let ok = true;
    for (let deg = 0; deg <= 90 && ok; deg += 1) {
      const th = (deg * Math.PI) / 180;
      for (const z of [zBottom, R]) {
        const y = -a * Math.cos(th) + z * Math.sin(th);
        const zz = a * Math.sin(th) + z * Math.cos(th);
        if (zz < R + 0.05 && y > -faceRel - 0.1) ok = false; // inside the wall while still below the rim
      }
    }
    if (ok) return relief + 0.25;
  }
  return 12;
}

/** The lid as it is exported: flipped onto its top face (rib and knuckles up), next to the box. */
export function layoutLid(lid: Manifold, d: Derived, boxMaxY: number) {
  const flipped = lid.rotate([180, 0, 0]);
  const dropped = flipped.translate([0, 0, d.lid.rimZ + d.lid.thickness]);
  flipped.delete();
  const bb = dropped.boundingBox();
  const ty = boxMaxY + 10 - bb.min[1];
  const placed = dropped.translate([0, ty, 0]);
  dropped.delete();
  return { solid: placed, ty, tz: d.lid.rimZ + d.lid.thickness };
}
