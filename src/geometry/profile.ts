/**
 * Wall cross-section, described as a closed loop of rings.
 * Each vertex is a ring at `inset` mm from the outer outline, at either an
 * absolute height (`bottom`: z = dz) or relative to the rim (`top`: z = h(p) + dz).
 */
export type ProfileVertex = { inset: number; z: 'bottom' | 'top'; dz: number };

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
