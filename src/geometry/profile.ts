/**
 * Wall cross-section, described as a closed loop of rings.
 * Each vertex is a ring at `inset` mm from the outer outline, at either an
 * absolute height (`bottom`: z = dz) or relative to the rim (`top`: z = h(p) + dz).
 */
export type ProfileVertex = { inset: number; z: 'bottom' | 'top'; dz: number };

/** `size` is the lip height for a stacking lip; `recess` the depth of the groove underneath (defaults to the lip height). */
export type RimSpec = { style: 'flat' | 'rounded' | 'chamfer' | 'bead' | 'lip'; size: number; clearance?: number; recess?: number };

/** Wall cross-section for any rim style. `arcSteps` is the number of segments per quarter turn. */
export function wallProfile(wall: number, chamfer: number, rim: RimSpec, arcSteps = 6): ProfileVertex[] {
  const base: ProfileVertex[] = [];
  if (chamfer > 0) {
    base.push({ inset: chamfer, z: 'bottom', dz: 0 });
    base.push({ inset: 0, z: 'bottom', dz: chamfer });
  } else {
    base.push({ inset: 0, z: 'bottom', dz: 0 });
  }
  const top: ProfileVertex[] = [];
  const t = (inset: number, dz: number) => top.push({ inset, z: 'top', dz });
  const r = rim.size;
  if (rim.style === 'flat') {
    t(0, 0);
    t(wall, 0);
  } else if (rim.style === 'chamfer') {
    t(0, -r);
    t(r, 0);
    t(wall - r, 0);
    t(wall, -r);
  } else if (rim.style === 'rounded') {
    for (let i = 0; i <= arcSteps; i++) {
      const a = Math.PI - (i / arcSteps) * (Math.PI / 2);
      t(r + r * Math.cos(a), -r + r * Math.sin(a));
    }
    for (let i = 0; i <= arcSteps; i++) {
      const a = Math.PI / 2 - (i / arcSteps) * (Math.PI / 2);
      t(wall - r + r * Math.cos(a), -r + r * Math.sin(a));
    }
  } else if (rim.style === 'bead') {
    // Bead: a circle of diameter `size` centred on the wall, overhanging both faces.
    const R = rim.size / 2;
    const alpha = Math.acos(Math.min(1, wall / (2 * R)));
    const a0 = Math.PI + alpha;
    const a1 = -alpha;
    const n = Math.max(8, Math.ceil(((a0 - a1) / (Math.PI / 2)) * arcSteps));
    for (let i = 0; i <= n; i++) {
      const a = a0 + (a1 - a0) * (i / n);
      t(wall / 2 + R * Math.cos(a), -R + R * Math.sin(a));
    }
  } else if (rim.style === 'lip') {
    // Tongue on the inner half of the wall top (when L > 0); groove on the underside of the inner half for the box below's tongue.
    const L = rim.size;
    const G = rim.recess ?? L;
    const c = rim.clearance ?? 0.2;
    if (L > 0) {
      t(0, 0);
      t(wall / 2 + c, 0);
      t(wall / 2 + c, L);
      t(wall - c, L);
      t(wall - c, 0);
      t(wall, 0);
    } else {
      t(0, 0);
      t(wall, 0);
    }
    const tail: ProfileVertex[] =
      G > 0
        ? [
            { inset: wall, z: 'bottom', dz: G },
            { inset: wall / 2, z: 'bottom', dz: G },
            { inset: wall / 2, z: 'bottom', dz: 0 },
          ]
        : [{ inset: wall, z: 'bottom', dz: 0 }];
    return dedupe([...base, ...top, ...tail]);
  }
  const tail: ProfileVertex[] = [{ inset: wall, z: 'bottom', dz: 0 }];
  return dedupe([...base, ...top, ...tail]);
}

function dedupe(v: ProfileVertex[]): ProfileVertex[] {
  const same = (a: ProfileVertex, b: ProfileVertex) => a.z === b.z && Math.abs(a.inset - b.inset) < 1e-6 && Math.abs(a.dz - b.dz) < 1e-6;
  const out: ProfileVertex[] = [];
  for (const x of v) if (!out.length || !same(out[out.length - 1], x)) out.push(x);
  while (out.length > 1 && same(out[0], out[out.length - 1])) out.pop();
  return out;
}

export function flatRimProfile(wall: number, chamfer: number): ProfileVertex[] {
  const out: ProfileVertex[] = [];
  if (chamfer > 0) {
    out.push({ inset: chamfer, z: 'bottom', dz: 0 });
    out.push({ inset: 0, z: 'bottom', dz: chamfer });
  } else {
    out.push({ inset: 0, z: 'bottom', dz: 0 });
  }
  out.push({ inset: 0, z: 'top', dz: 0 });
  out.push({ inset: wall, z: 'top', dz: 0 });
  out.push({ inset: wall, z: 'bottom', dz: 0 });
  return out;
}
