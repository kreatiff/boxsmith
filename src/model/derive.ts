import { WALL_IDS, type BoxParams, type DividerSet, type WallHeight, type WallId } from './schema';

export type Warning = { id: string; message: string };

/** Start/end heights of one wall, in CCW perimeter order (see PLAN.md §3). */
export type WallEnds = { start: number; end: number };

export type Derived = {
  outerW: number;
  outerD: number;
  innerW: number;
  innerD: number;
  wall: number;
  floor: number;
  rOuter: number;
  chamfer: number;
  /** Indexed 0..3 = front, right, back, left (CCW from front-left). */
  wallEnds: [WallEnds, WallEnds, WallEnds, WallEnds];
  cornerTransition: BoxParams['cornerTransition'];
  rim: { style: BoxParams['rim']['style']; size: number; clearance: number };
  maxHeight: number;
  minHeight: number;
  dividers: {
    /** Absolute centre positions, origin at the box centre. */
    xs: number[];
    ys: number[];
    thickness: number;
    heightMode: BoxParams['dividers']['heightMode'];
    heightValue: number;
    followOffset: number;
  };
  warnings: Warning[];
};

/** Clamp rim parameters so the profile can never self-intersect; bead falls back to rounded when it would not overhang. */
function resolveRim(
  rim: BoxParams['rim'],
  wall: number,
  innerMin: number,
  usableHeight: number,
  floor: number,
  warn: (id: string, msg: string) => void,
): Derived['rim'] {
  const c = rim.clearance;
  if (rim.style === 'flat') return { style: 'flat', size: 0, clearance: c };
  if (rim.style === 'lip') {
    // The groove under the wall must stay below the floor top with 0.4 mm to spare, or the floor only touches the wall.
    const room = Math.min(floor - 0.4, usableHeight / 3);
    if (room < 0.2) {
      warn('lip-floor-thin', 'Stacking lip needs a floor of at least 0.8 mm — using a flat rim instead.');
      return { style: 'flat', size: 0, clearance: c };
    }
    const size = Math.min(rim.size, room);
    if (size < rim.size) warn('rim-clamped', `Stacking lip height clamped to ${size.toFixed(1)} mm (limited by the floor thickness).`);
    if (wall < 4 * c + 0.8) warn('lip-thin-wall', `Stacking lip needs a thicker wall (about ${(4 * c + 0.8).toFixed(1)} mm or more) to print a usable tongue.`);
    return { style: 'lip', size, clearance: Math.min(c, wall / 4 - 0.01) };
  }
  if (rim.style === 'bead') {
    const maxD = Math.max(wall, Math.min(usableHeight * 0.6, wall * 4, wall + innerMin / 2 - 1));
    const D = Math.min(rim.size, maxD);
    if (D < rim.size) warn('rim-clamped', `Bead diameter clamped to ${D.toFixed(1)} mm.`);
    if (D > wall * 2) warn('bead-overhang', 'Large bead: the underside overhangs a lot and may need supports.');
    if (D <= wall + 0.05) return { style: 'rounded', size: wall / 2, clearance: c };
    return { style: 'bead', size: D, clearance: c };
  }
  const max = Math.min(wall / 2, usableHeight / 2);
  const size = Math.min(rim.size, max);
  if (size < rim.size) warn('rim-clamped', `Rim ${rim.style} size clamped to ${size.toFixed(2)} mm (half the wall thickness).`);
  return { style: rim.style, size, clearance: c };
}

/** Resolve a divider set into sorted centre offsets (from the inner start edge), clamped inside the cavity. */
export function resolveDividerSet(
  set: DividerSet,
  inner: number,
  t: number,
  warn: (id: string, msg: string) => void,
  axis: string,
): number[] {
  const raw =
    set.mode === 'count'
      ? Array.from({ length: set.count }, (_, i) => (inner * (i + 1)) / (set.count + 1))
      : [...set.positions];
  // A divider may sink up to 0.2 mm into a wall (never sit exactly flush, or it would not fuse to it).
  const lo = t / 2 - 0.2;
  const hi = inner - t / 2 + 0.2;
  if (hi < lo || inner < t + 2) {
    if (raw.length) warn(`div-${axis}-room`, `No room for ${axis}-dividers at this size.`);
    return [];
  }
  const sorted = raw.map((v) => Math.min(hi, Math.max(lo, v))).sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length && v - out[out.length - 1] < t + 0.4) {
      warn(`div-${axis}-merge`, `Two ${axis}-dividers were too close together; one was dropped.`);
      continue;
    }
    out.push(v);
  }
  const edges = [0, ...out.flatMap((v) => [v - t / 2, v + t / 2]), inner];
  for (let i = 0; i < edges.length; i += 2) {
    if (edges[i + 1] - edges[i] < 2) {
      warn(`div-${axis}-narrow`, `A compartment along ${axis} is narrower than 2 mm.`);
      break;
    }
  }
  return out;
}

const NOZZLE = 0.4;
const MIN_INNER = 2;

export function derive(p: BoxParams): Derived {
  const warnings: Warning[] = [];
  const warn = (id: string, message: string) => warnings.push({ id, message });

  let wall = p.wallThickness;
  let outerW = p.dimensionMode === 'outer' ? p.width : p.width + 2 * wall;
  let outerD = p.dimensionMode === 'outer' ? p.depth : p.depth + 2 * wall;

  const maxWall = Math.min(outerW, outerD) / 2 - MIN_INNER / 2;
  if (wall > maxWall) {
    wall = Math.max(0.4, maxWall);
    warn('wall-clamped', `Wall thickness clamped to ${wall.toFixed(2)} mm to leave room inside.`);
    if (p.dimensionMode === 'inner') {
      outerW = p.width + 2 * wall;
      outerD = p.depth + 2 * wall;
    }
  }
  if (wall < 2 * NOZZLE) {
    warn('wall-thin', `Wall is thinner than two ${NOZZLE} mm nozzle lines — it may print weak.`);
  }

  const maxR = Math.min(outerW, outerD) / 2 - 0.01;
  let rOuter = p.cornerRadius;
  if (rOuter > maxR) {
    rOuter = Math.max(0, maxR);
    warn('radius-clamped', `Corner radius clamped to ${rOuter.toFixed(1)} mm (half the shortest side).`);
  }

  const resolved = resolveWallEnds(p.walls, warn);

  let floor = p.floorThickness;
  const rawMin = Math.min(...resolved.flatMap((w) => [w.start, w.end]));
  const minAllowedHeight = floor + 0.4;
  const wallEnds = resolved.map((w) => ({
    start: Math.max(w.start, minAllowedHeight),
    end: Math.max(w.end, minAllowedHeight),
  })) as Derived['wallEnds'];
  if (rawMin < minAllowedHeight) {
    warn('height-clamped', `Wall heights below the floor (${floor} mm) were raised to ${minAllowedHeight.toFixed(1)} mm.`);
  }

  const bed = p.printer;
  const fitsFlat = (outerW <= bed.bedX && outerD <= bed.bedY) || (outerW <= bed.bedY && outerD <= bed.bedX);
  if (!fitsFlat) warn('bed-size', `Footprint ${outerW.toFixed(0)} × ${outerD.toFixed(0)} mm is larger than the ${bed.bedX} × ${bed.bedY} mm bed.`);

  const heights = wallEnds.flatMap((w) => [w.start, w.end]);
  const maxHeight = Math.max(...heights);
  const minHeight = Math.min(...heights);

  let chamfer = p.bottomChamfer;
  const maxChamfer = Math.max(0, Math.min(wall - 0.2, minHeight / 2));
  if (chamfer > maxChamfer) {
    chamfer = maxChamfer;
    if (p.bottomChamfer > 0) warn('chamfer-clamped', `Bottom chamfer clamped to ${chamfer.toFixed(2)} mm.`);
  }

  if (Math.max(...wallEnds.flatMap((w) => [w.start, w.end])) > bed.bedZ) {
    warn('bed-height', `Tallest wall is above the ${bed.bedZ} mm printer height.`);
  }
  if (floor > minHeight - 0.4) floor = Math.max(0.4, minHeight - 0.4);

  const rim = resolveRim(p.rim, wall, Math.min(outerW, outerD) - 2 * wall, minHeight - chamfer, floor, warn);

  const innerW = outerW - 2 * wall;
  const innerD = outerD - 2 * wall;
  const dv = p.dividers;
  const dt = dv.thickness;
  const xs = resolveDividerSet(dv.x, innerW, dt, warn, 'X').map((v) => v - innerW / 2);
  const ys = resolveDividerSet(dv.y, innerD, dt, warn, 'Y').map((v) => v - innerD / 2);

  return {
    outerW,
    outerD,
    innerW,
    innerD,
    dividers: { xs, ys, thickness: dt, heightMode: dv.heightMode, heightValue: dv.heightValue, followOffset: dv.followOffset },
    wall,
    floor,
    rOuter,
    chamfer,
    wallEnds,
    cornerTransition: p.cornerTransition,
    rim,
    maxHeight,
    minHeight,
    warnings,
  };
}

/**
 * Resolve flat / slope / auto walls into explicit start/end heights.
 * `auto` walls slope from the previous wall's end to the next wall's start.
 */
export function resolveWallEnds(
  walls: Record<WallId, WallHeight>,
  warn: (id: string, msg: string) => void = () => {},
): WallEnds[] {
  const list = WALL_IDS.map((id) => walls[id]);
  const explicit = list.map((w): WallEnds | null =>
    w.mode === 'flat' ? { start: w.height, end: w.height } : w.mode === 'slope' ? { start: w.start, end: w.end } : null,
  );
  const defined = explicit.filter((e): e is WallEnds => e !== null);
  const fallback = defined.length
    ? defined.reduce((s, e) => s + e.start + e.end, 0) / (defined.length * 2)
    : 50;
  if (!defined.length) warn('auto-all', 'All walls are set to Auto — using 50 mm.');

  return explicit.map((e, i) => {
    if (e) return e;
    const prev = explicit[(i + 3) % 4];
    const next = explicit[(i + 1) % 4];
    if (!prev || !next) {
      warn(`auto-${WALL_IDS[i]}`, `The ${WALL_IDS[i]} wall is Auto next to another Auto wall — using ${fallback.toFixed(0)} mm there.`);
    }
    return { start: prev ? prev.end : fallback, end: next ? next.start : fallback };
  });
}
