import type { Manifold, ManifoldToplevel } from 'manifold-3d/manifold.js';
import { HINGE_GAP, LATCH, dividerRuns, type Derived } from '../model/derive';
import { dividerTops } from './dividers';
import { ringPoints, type Footprint } from './path';

/** Hinge axis in assembled (lid closed) coordinates. It runs along X. */
export type HingeInfo = { y: number; z: number; x0: number; x1: number; pinR: number; barrelR: number };

export type LidParts = {
  /** The lid in its closed position, on top of the box. */
  lid: Manifold;
  /** Hinge knuckles that belong to the box (null without a hinge). */
  boxHinge: Manifold | null;
  /** Latch ridges on the box's front wall (null without latches). */
  boxLatch: Manifold | null;
  /** Wedges with magnet pockets on the inside of the box's front wall (null without magnets). */
  boxMagnet: Manifold | null;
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
  // Extrude a (y, z) polygon along X between xa and xb.
  const prism = (pts: [number, number][], xa: number, xb: number) => {
    let area = 0;
    pts.forEach((q, i) => {
      const n = pts[(i + 1) % pts.length];
      area += q[0] * n[1] - n[0] * q[1];
    });
    const cs = m.CrossSection.ofPolygons([area < 0 ? [...pts].reverse() : pts]);
    const e = m.Manifold.extrude(cs, xb - xa);
    cs.delete();
    const r = e.rotate([90, 0, 90]);
    e.delete();
    const out = r.translate([xa, 0, 0]);
    r.delete();
    return track(out);
  };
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
      const runs = dividerRuns(d);
      if (runs.length && dividerTops(h, h, d)[0] > h - L.ribH - 0.01) {
        // Dividers reach the rim: slot the rib wherever a divider (or a kept piece of one) passes under the lid.
        const g = d.dividers.thickness / 2 + L.clearance + 0.1;
        const zc = h - L.ribH - 1;
        const slots = runs.map((r) => {
          const far = 2 * (r.axis === 'x' ? fp.halfD : fp.halfW);
          const a = r.fromWall ? -far : r.from - g;
          const b = r.toWall ? far : r.to + g;
          return track(
            r.axis === 'x'
              ? m.Manifold.cube([2 * g, b - a, L.ribH + 2]).translate([r.at - g, a, zc])
              : m.Manifold.cube([b - a, 2 * g, L.ribH + 2]).translate([a, r.at - g, zc]),
          );
        });
        rib = track(m.Manifold.difference(rib, track(m.Manifold.union(slots))));
      }
      if (L.magnet) {
        // Keep the rib clear of the magnet wedges inside the front wall.
        const mg = L.magnet;
        const y0 = -fp.halfD + d.wall;
        for (const cx of mg.xs) {
          const cut = prism([[y0 - 1, h - 20], [y0 + mg.wedge + 1.5, h - 20], [y0 + mg.wedge + 1.5, h + 1], [y0 - 1, h + 1]], cx - mg.wedge / 2 - 1, cx + mg.wedge / 2 + 1);
          rib = track(m.Manifold.difference(rib, cut));
        }
      }
      parts.push(rib);
    }

    const lidPocketCuts: Manifold[] = [];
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
          // Block anchored in the back wall; its underside runs at 45° from under the barrel to the wall so it prints without support.
          const yw = fp.halfD - 0.6;
          const zp = Math.max(0.5, z0 - R); // bottom of the barrel
          const zq = zp - (y0 - yw);
          const under: [number, number][] =
            zq >= 0.5 ? [[yw, zq]] : [[y0 - (zp - 0.5), 0.5], [yw, 0.5]];
          boxSegs.push(prism([[yw, z0], [y0 + R, z0], [y0, zp], ...under], xa, xb), barrel(xa, xb));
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

    let boxMagnet: Manifold | null = null;
    if (L.magnet) {
      const mg = L.magnet;
      const y0 = -fp.halfD + d.wall; // inner face of the front wall
      const wedges: Manifold[] = [];
      for (const cx of mg.xs) {
        const xa = cx - mg.wedge / 2;
        const xb = cx + mg.wedge / 2;
        // Wedge under the rim, 45° underneath so it prints without support; the pocket opens upward.
        let wedge = prism(
          [[y0 - 0.3, h], [y0 + mg.wedge, h], [y0 + mg.wedge, h - mg.wedgeH], [y0 - 0.3, h - mg.wedgeH - mg.wedge]],
          xa,
          xb,
        );
        const cy = y0 + mg.wedge / 2;
        const pocket = track(m.Manifold.cylinder(mg.boxDepth + 1, mg.pocketR, mg.pocketR, SEGMENTS).translate([cx, cy, h - mg.boxDepth]));
        wedge = track(m.Manifold.difference(wedge, pocket));
        wedges.push(wedge);
        // Matching pocket in the underside of the lid plate.
        const lidPocket = track(m.Manifold.cylinder(mg.lidDepth + 1, mg.pocketR, mg.pocketR, SEGMENTS).translate([cx, cy, h - 1]));
        lidPocketCuts.push(lidPocket);
      }
      boxMagnet = m.Manifold.union(wedges);
    }

    let boxLatch: Manifold | null = null;
    if (L.latch) {
      const { xs, width, armLength } = L.latch;
      const yo = -fp.halfD; // outer face of the front wall
      const aIn = yo - LATCH.ridge - LATCH.gap; // arm inner face
      const aOut = aIn - LATCH.arm;
      const zb = h - armLength; // arm bottom
      const hookH = 1.6;
      const zr = zb + hookH + LATCH.slack; // underside of the ridge
      const tip = yo - LATCH.ridge + LATCH.engage;
      const ridges: Manifold[] = [];
      for (const cx of xs) {
        const xa = cx - width / 2;
        const xb = cx + width / 2;
        // Lid side: bridge from the plate edge, arm hanging past the wall, hook and release tab.
        lidParts.push(
          prism([[aOut, h], [yo + 0.5, h], [yo + 0.5, h + t], [aOut, h + t]], xa, xb),
          prism([[aOut, zb], [aIn, zb], [aIn, h + 0.05], [aOut, h + 0.05]], xa, xb),
          prism([[aIn - 0.1, zb], [aIn, zb], [tip, zb + hookH], [aIn - 0.1, zb + hookH]], xa, xb),
          prism([[aOut - LATCH.tab, zb], [aOut + 0.05, zb], [aOut + 0.05, zb + 1.2], [aOut - LATCH.tab, zb + 1.2]], xa, xb),
        );
        // Box side: a wedge on the outer face of the wall, flat underneath, ramped on top.
        ridges.push(prism([[yo + 0.3, zr], [yo - LATCH.ridge, zr], [yo + 0.3, zr + 2 * LATCH.ridge]], xa - 0.8, xb + 0.8));
      }
      boxLatch = m.Manifold.union(ridges);
    }

    let lid = m.Manifold.union(lidParts);
    if (lidPocketCuts.length) {
      const cutAll = track(m.Manifold.union(lidPocketCuts));
      const cut = m.Manifold.difference(lid, cutAll);
      lid.delete();
      lid = cut;
    }
    return { lid, boxHinge, boxLatch, boxMagnet, hinge };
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

/**
 * The lid as it is exported: flipped onto its top face (rib and knuckles up), next to the box.
 * It goes behind the box (+Y); when that does not fit the bed but beside it (+X) does, it goes beside.
 */
export function layoutLid(
  lid: Manifold,
  d: Derived,
  box: { min: ArrayLike<number>; max: ArrayLike<number> },
  bed?: { x: number; y: number },
) {
  const gap = 10;
  const flipped = lid.rotate([180, 0, 0]);
  const dropped = flipped.translate([0, 0, d.lid.rimZ + d.lid.thickness]);
  flipped.delete();
  const bb = dropped.boundingBox();
  const boxW = box.max[0] - box.min[0];
  const boxD = box.max[1] - box.min[1];
  const lw = bb.max[0] - bb.min[0];
  const ld = bb.max[1] - bb.min[1];
  const fitsBehind = !bed || (Math.max(boxW, lw) <= bed.x && boxD + gap + ld <= bed.y);
  const fitsBeside = !!bed && boxW + gap + lw <= bed.x && Math.max(boxD, ld) <= bed.y;
  const beside = !fitsBehind && fitsBeside;
  const tx = beside ? box.max[0] + gap - bb.min[0] : 0;
  const ty = beside ? 0 : box.max[1] + gap - bb.min[1];
  const placed = dropped.translate([tx, ty, 0]);
  dropped.delete();
  return { solid: placed, tx, ty, tz: d.lid.rimZ + d.lid.thickness };
}
