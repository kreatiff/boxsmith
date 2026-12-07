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
  lid: DerivedLid;
  /** Thumb notches on the front wall: centre x (mm from the middle), scoop width and depth. */
  notches: { wall: 0; x: number; width: number; depth: number }[];
  warnings: Warning[];
};

export type DerivedLid = {
  mode: 'none' | 'friction' | 'hinged';
  thickness: number;
  /** Height of the wall line the lid sits on. */
  rimZ: number;
  clearance: number;
  ribH: number;
  ribT: number;
  /** Set when the box has a stacking lip: the lid gets a matching groove instead of a rib. */
  lip: null | { height: number; clearance: number };
  /** Null when there is no hinge (mode ≠ hinged or it does not fit). */
  hinge: null | { len: number; knuckles: number; pinR: number; barrelR: number };
};

export const HINGE_GAP = 0.4;

function resolveLid(
  lid: BoxParams['lid'],
  d: { outerW: number; innerMin: number; rOuter: number; wall: number; floor: number; rimZ: number; flatWalls: boolean; rimStyle: string; lipSize: number; lipClearance: number },
  warn: (id: string, msg: string) => void,
): DerivedLid {
  const none: DerivedLid = { mode: 'none', thickness: lid.thickness, rimZ: d.rimZ, clearance: lid.clearance, ribH: 0, ribT: 0, lip: null, hinge: null };
  if (lid.mode === 'none') return none;
  if (!d.flatWalls) {
    warn('lid-unsupported', 'A lid needs all four walls at the same height.');
    return none;
  }
  if (d.rimStyle === 'bead') {
    warn('lid-unsupported', `A lid is not supported with a ${d.rimStyle} rim — use flat, rounded or chamfer.`);
    return none;
  }
  const ribT = 1.2;
  const lip = d.rimStyle === 'lip' ? { height: d.lipSize, clearance: d.lipClearance } : null;
  let ribH = lip ? 0 : Math.min(3, d.rimZ - d.floor - 1);
  if (!lip && (ribH < 1 || d.innerMin < 2 * (lid.clearance + ribT) + 2)) {
    warn('lid-no-rib', 'Too small for the lid’s locating rib — the lid will be a plain plate.');
    ribH = 0;
  }
  // The groove on the underside of a lid for a stacking lip must leave 0.8 mm of plate above it.
  let thickness = lid.thickness;
  if (lip && thickness < lip.height + 0.8) {
    thickness = lip.height + 0.8;
    warn('lid-thick', `Lid thickness raised to ${thickness.toFixed(1)} mm to fit the stacking-lip groove.`);
  }
  let hinge: DerivedLid['hinge'] = null;
  let mode = lid.mode;
  if (lid.mode === 'hinged') {
    const pinR = (lid.pinDiameter + lid.pinClearance) / 2;
    const barrelR = pinR + 1.6;
    const straight = d.outerW - 2 * d.rOuter; // straight part of the back wall
    const len = Math.min(0.6 * d.outerW, straight - 2);
    let n = lid.knuckles % 2 === 0 ? lid.knuckles - 1 : lid.knuckles;
    const seg = (k: number) => (len - (k - 1) * HINGE_GAP) / k;
    while (n > 3 && seg(n) < 5) n -= 2;
    if (seg(n) < 4) {
      warn('hinge-short', `The straight part of the back wall is too short for a hinge (needs about ${(3 * 4 + 2 * HINGE_GAP + 2 + 2 * d.rOuter).toFixed(0)} mm of width) — using a friction lid.`);
      mode = 'friction';
    } else {
      hinge = { len, knuckles: n, pinR, barrelR };
      const need = len - 1;
      warn('hinge-pin', `Hinge pin: cut about ${need.toFixed(0)} mm of ${lid.pinDiameter} mm filament. Push it in from the left; the right end is closed.`);
    }
  }
  return { mode, thickness, rimZ: d.rimZ, clearance: lid.clearance, ribH, ribT, lip, hinge };
}

function resolveNotches(
  notch: BoxParams['notch'],
  d: { outerW: number; rOuter: number; floor: number; minHeight: number },
  warn: (id: string, msg: string) => void,
): Derived['notches'] {
  if (notch.mode === 'none') return [];
  const straight = d.outerW - 2 * d.rOuter; // straight part of the front wall
  const two = notch.mode === 'two';
  // Two notches must not overlap each other (1.5 mm of wall between), nor run into the corner arcs.
  const maxWidth = two ? Math.min(straight - 2, 2 * notch.offset - 1.5) : straight - 2;
  const width = Math.min(notch.width, maxWidth);
  const depth = Math.min(notch.depth, width / 2, d.minHeight - d.floor - 1);
  if (width < 6 || depth < 1.5) {
    warn('notch-small', 'No room for thumb notches on the front wall — widen the box, reduce the corner radius, or raise the walls.');
    return [];
  }
  let xs = [0];
  if (two) {
    const off = Math.min(notch.offset, straight / 2 - 1 - width / 2);
    if (off < width / 2 + 0.75) {
      warn('notch-small', 'Not enough room for two thumb notches on the front wall.');
      return [];
    }
    xs = [-off, off];
  }
  if (width < notch.width || depth < notch.depth) warn('notch-clamped', `Thumb notch clamped to ${width.toFixed(0)} × ${depth.toFixed(1)} mm to fit.`);
  return xs.map((x) => ({ wall: 0, x, width, depth }));
}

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

  const lid = resolveLid(
    p.lid,
    {
      outerW,
      innerMin: Math.min(outerW, outerD) - 2 * wall,
      rOuter,
      wall,
      floor,
      rimZ: maxHeight,
      flatWalls: maxHeight - minHeight < 0.01,
      rimStyle: rim.style,
      lipSize: rim.size,
      lipClearance: rim.clearance,
    },
    warn,
  );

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
    lid,
    notches: resolveNotches(p.notch, { outerW, rOuter, floor, minHeight }, warn),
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
