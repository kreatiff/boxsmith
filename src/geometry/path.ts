/**
 * Rounded-rectangle perimeter rings.
 *
 * Every ring is the box outline inset by `inset` mm. Points carry a shared
 * perimeter parameter `p ∈ [0, 8)`:
 *   p ∈ [2k, 2k+1)   → straight wall k (0 front, 1 right, 2 back, 3 left), u = p - 2k
 *   p ∈ [2k+1, 2k+2) → corner arc after wall k, u = p - 2k - 1
 * Because `p` is independent of the inset, rings at different insets line up
 * and can be stitched together, and heights defined on `p` match across rings.
 * Walk direction is counter-clockwise seen from +Z, starting at the front-left tangent point.
 */

export type RingPoint = { p: number; x: number; y: number };

export type Footprint = {
  /** Outer half-width (X) and half-depth (Y). */
  halfW: number;
  halfD: number;
  /** Outer vertical corner radius. */
  radius: number;
  /** Number of segments per 90° corner (same for every ring so heights sample consistently). */
  arcSegments: number;
};

const EPS = 1e-7;

/** Smallest corner radius used for any ring, mm. Sharp corners become a 0.05 mm arc. */
export const MIN_RADIUS = 0.05;

/** Pick an arc segment count for a corner radius at a target max chord length. */
export function arcSegmentsFor(radius: number, maxSegLen: number): number {
  if (radius <= 0) return 1;
  const arcLen = (Math.PI / 2) * radius;
  return Math.min(48, Math.max(4, Math.ceil(arcLen / maxSegLen)));
}

export function ringPoints(fp: Footprint, inset: number): RingPoint[] {
  const hw = fp.halfW - inset;
  const hd = fp.halfD - inset;
  // Never fully collapse a corner: a tiny arc keeps points at p = 2k+1 and 2k+2, so each wall
  // still samples its own end heights even when the corner is (nearly) sharp.
  const r = Math.max(MIN_RADIUS, fp.radius - inset);
  const cx = hw - r;
  const cy = hd - r;

  // Corner centres and start angles, CCW: front-right, back-right, back-left, front-left.
  const corners = [
    { x: cx, y: -cy, a0: -Math.PI / 2 },
    { x: cx, y: cy, a0: 0 },
    { x: -cx, y: cy, a0: Math.PI / 2 },
    { x: -cx, y: -cy, a0: Math.PI },
  ];
  // Start point of each straight wall.
  const lineStarts = [
    { x: -cx, y: -hd },
    { x: hw, y: -cy },
    { x: cx, y: hd },
    { x: -hw, y: cy },
  ];

  // Tiny arcs get few segments so edges never shrink to nothing.
  const n = Math.max(2, Math.min(fp.arcSegments, Math.ceil((r * Math.PI) / 2 / 0.05)));
  const pts: RingPoint[] = [];
  for (let k = 0; k < 4; k++) {
    pts.push({ p: 2 * k, ...lineStarts[k] });
    const c = corners[k];
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const a = c.a0 + u * (Math.PI / 2);
      pts.push({ p: 2 * k + 1 + u, x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
    }
  }
  return dedupe(pts);
}

/** Drop consecutive coincident points (e.g. zero-length straight walls when radius = half the side). */
function dedupe(pts: RingPoint[]): RingPoint[] {
  const out: RingPoint[] = [];
  for (const pt of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - pt.x) < EPS && Math.abs(last.y - pt.y) < EPS) continue;
    out.push(pt);
  }
  while (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS) out.pop();
    else break;
  }
  return out;
}
