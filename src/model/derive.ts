import { WALL_IDS, type BoxParams, type DividerSet, type RemovedPiece, type WallHeight, type WallId } from './schema';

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
  /** `recess` is the depth of the groove under a stacking-lip wall (0 for other rims). */
  rim: { style: BoxParams['rim']['style']; size: number; clearance: number; recess: number };
  maxHeight: number;
  minHeight: number;
  dividers: {
    /** Absolute centre positions, origin at the box centre. */
    xs: number[];
    ys: number[];
    /**
     * Built pieces: on.x[i][c] is piece c of X divider i (c = 0 at the front wall, one piece per gap between
     * the Y dividers); on.y[j][c] likewise for Y divider j (c = 0 at the left wall).
     */
    on: { x: boolean[][]; y: boolean[][] };
    thickness: number;
    heightMode: BoxParams['dividers']['heightMode'];
    heightValue: number;
    followOffset: number;
  };
  lid: DerivedLid;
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
  /** Snap latches on the front wall; xs are centre positions (mm from the middle). Null when off. */
  latch: null | { xs: number[]; width: number; armLength: number };
  /** Magnet pockets on the front wall; xs are centre positions. Null when off. */
  magnet: null | { xs: number[]; pocketR: number; boxDepth: number; lidDepth: number; wedge: number; wedgeH: number };
  /** Null when there is no hinge (mode ≠ hinged or it does not fit). */
  hinge: null | { len: number; knuckles: number; pinR: number; barrelR: number };
};

export const HINGE_GAP = 0.4;

function resolveLid(
  lid: BoxParams['lid'],
  d: { outerW: number; innerMin: number; rOuter: number; wall: number; floor: number; rimZ: number; flatWalls: boolean; rimStyle: string; lipSize: number; lipClearance: number },
  warn: (id: string, msg: string) => void,
): DerivedLid {
  const none: DerivedLid = { mode: 'none', thickness: lid.thickness, rimZ: d.rimZ, clearance: lid.clearance, ribH: 0, ribT: 0, lip: null, latch: null, magnet: null, hinge: null };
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
  const lip = d.rimStyle === 'lip' && d.lipSize > 0 ? { height: d.lipSize, clearance: d.lipClearance } : null;
  let ribH = lip ? 0 : Math.min(3, d.rimZ - d.floor - 1);
  if (!lip && (ribH < 1 || d.innerMin < 2 * (lid.clearance + ribT) + 2)) {
    warn('lid-no-rib', 'Too small for the lid’s locating rib — the lid will be a plain plate.');
    ribH = 0;
  }
  // The groove on the underside of a lid for a stacking lip must leave 0.8 mm of plate above it.
  let thickness = lid.thickness;
  const magnet = resolveMagnet(lid.magnet, d, warn);
  if (magnet && thickness < magnet.lidDepth + 0.8) {
    thickness = magnet.lidDepth + 0.8;
    warn('magnet-thick', `Lid thickness raised to ${thickness.toFixed(1)} mm to fit the magnet pockets.`);
  }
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
  const latch = resolveLatch(lid.latch, d, warn);
  return { mode, thickness, rimZ: d.rimZ, clearance: lid.clearance, ribH, ribT, lip, latch, magnet, hinge };
}

function resolveMagnet(
  mg: BoxParams['lid']['magnet'],
  d: { outerW: number; innerMin: number; rOuter: number; wall: number; floor: number; rimZ: number },
  warn: (id: string, msg: string) => void,
): DerivedLid['magnet'] {
  if (mg.mode === 'none') return null;
  const pocketR = mg.diameter / 2 + mg.clearance;
  const wedge = 2 * pocketR + 3.2; // how far the wedge reaches in from the wall, and its width
  const boxDepth = mg.thickness + 0.1;
  const lidDepth = mg.thickness + 0.1;
  const wedgeH = boxDepth + 0.8; // wedge height at the wall, below the rim
  if (d.rimZ - d.floor < wedgeH + wedge + 1) {
    warn('magnet-short', 'The box is too short for magnet pockets under the lid — no magnets.');
    return null;
  }
  if (d.innerMin < wedge + 10) {
    warn('magnet-small', 'The box is too narrow for magnet pockets — no magnets.');
    return null;
  }
  const straight = d.outerW - 2 * d.rOuter;
  const room = straight / 2 - 1 - wedge / 2;
  if (room < 0) {
    warn('magnet-small', 'The front wall is too short for magnet pockets — widen the box or reduce the corner radius.');
    return null;
  }
  let xs = [0];
  if (mg.mode === 'two') {
    const off = Math.min(mg.offset, room);
    if (off < wedge / 2 + 1) warn('magnet-small', 'Not enough room for two magnets on the front wall — using one in the middle.');
    else xs = [-off, off];
  }
  return { xs, pocketR, boxDepth, lidDepth, wedge, wedgeH };
}

/** Snap-latch geometry constants (mm). The geometry module uses the same numbers. */
export const LATCH = {
  /** Ridge height on the box wall. */
  ridge: 1.0,
  /** Gap between the arm and the ridge. */
  gap: 0.4,
  /** Arm thickness (three 0.4 mm perimeters). */
  arm: 1.2,
  /** How far the hook reaches past the ridge tip. */
  engage: 0.6,
  /** Slack between the hook and the ridge underside, so the lid rests on the rim, not the latch. */
  slack: 0.15,
  /** Release tab at the bottom of the arm. */
  tab: 3,
};

function resolveLatch(
  latch: BoxParams['lid']['latch'],
  d: { outerW: number; rOuter: number; floor: number; rimZ: number },
  warn: (id: string, msg: string) => void,
): DerivedLid['latch'] {
  if (latch.mode === 'none') return null;
  const armLength = Math.min(latch.armLength, d.rimZ - d.floor - 3);
  if (armLength < 5) {
    warn('latch-short', 'The box is too short for a snap latch (needs about 8 mm of wall below the rim) — no latch.');
    return null;
  }
  if (armLength < latch.armLength) warn('latch-clamped', `Latch arm shortened to ${armLength.toFixed(0)} mm to fit the wall.`);
  const straight = d.outerW - 2 * d.rOuter; // straight part of the front wall
  const two = latch.mode === 'two';
  // Arms and their release tabs must stay on the straight wall and clear of each other.
  const span = latch.width + 2 * 0.8; // ridge is a little wider than the arm
  let width = Math.min(latch.width, straight - 2 - 1.6);
  let off = 0;
  if (two) {
    off = Math.min(latch.offset, straight / 2 - 1 - span / 2);
    if (off < span / 2 + 1) {
      warn('latch-small', 'Not enough room for two latches on the front wall — using one in the middle.');
      off = 0;
    }
  }
  if (width < 5) {
    warn('latch-small', 'The front wall is too short for a latch — widen the box or reduce the corner radius.');
    return null;
  }
  const xs = two && off > 0 ? [-off, off] : [0];
  if (width < latch.width) warn('latch-clamped', `Latch width reduced to ${width.toFixed(0)} mm to fit.`);
  // Strain at the root of the arm when the hook rides over the ridge (cantilever, small deflection).
  const deflection = LATCH.ridge + LATCH.engage + 0.1;
  const L = armLength + LATCH.arm; // arm plus hook
  const strain = (1.5 * deflection * LATCH.arm) / (L * L);
  if (strain > 0.025) warn('latch-stiff', `The latch arm is short, so it flexes a lot (${(strain * 100).toFixed(1)} % strain) — lengthen it or expect it to wear out.`);
  return { xs, width, armLength };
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
  if (rim.style === 'flat') return { style: 'flat', size: 0, clearance: c, recess: 0 };
  if (rim.style === 'lip') {
    const linked = rim.recess === undefined;
    if (linked && rim.size === 0) return { style: 'flat', size: 0, clearance: c, recess: 0 };
    // The groove under the wall must stay below the floor top with 0.4 mm to spare, or the floor only touches the wall.
    const room = Math.min(floor - 0.4, usableHeight / 3);
    if (room < 0.2) {
      warn('lip-floor-thin', 'Stacking lip needs a floor of at least 0.8 mm — using a flat rim instead.');
      return { style: 'flat', size: 0, clearance: c, recess: 0 };
    }
    // Without its own recess depth, the recess matches the lip and the floor limits both.
    const size = Math.min(rim.size, linked ? room : usableHeight / 3);
    if (size < rim.size) {
      warn('rim-clamped', `Stacking lip height clamped to ${size.toFixed(1)} mm (limited by the ${linked ? 'floor thickness' : 'wall height'}).`);
    }
    const recess = linked ? size : Math.min(rim.recess!, room);
    if (!linked && recess < rim.recess!) warn('recess-clamped', `Recess depth clamped to ${recess.toFixed(1)} mm (limited by the floor thickness).`);
    if (size > 0 && recess < size - 0.01) {
      const gap = (size - recess).toFixed(1);
      warn('lip-gap', `The recess is ${gap} mm shallower than the lip, so stacked boxes rest on the lip with a ${gap} mm gap between them.`);
    }
    if (size > 0 && wall < 4 * c + 0.8) warn('lip-thin-wall', `Stacking lip needs a thicker wall (about ${(4 * c + 0.8).toFixed(1)} mm or more) to print a usable tongue.`);
    return { style: 'lip', size, clearance: Math.min(c, wall / 4 - 0.01), recess };
  }
  if (rim.style === 'bead') {
    const maxD = Math.max(wall, Math.min(usableHeight * 0.6, wall * 4, wall + innerMin / 2 - 1));
    const D = Math.min(rim.size, maxD);
    if (D < rim.size) warn('rim-clamped', `Bead diameter clamped to ${D.toFixed(1)} mm.`);
    if (D > wall * 2) warn('bead-overhang', 'Large bead: the underside overhangs a lot and may need supports.');
    if (D <= wall + 0.05) return { style: 'rounded', size: wall / 2, clearance: c, recess: 0 };
    return { style: 'bead', size: D, clearance: c, recess: 0 };
  }
  if (rim.size <= 0) return { style: 'flat', size: 0, clearance: c, recess: 0 };
  const max = Math.min(wall / 2, usableHeight / 2);
  const size = Math.min(rim.size, max);
  if (size < rim.size) warn('rim-clamped', `Rim ${rim.style} size clamped to ${size.toFixed(2)} mm (half the wall thickness).`);
  return { style: rim.style, size, clearance: c, recess: 0 };
}

/** A resolved divider: centre offset from the inner start edge, and its index among the stored dividers (sorted). */
export type ResolvedDivider = { pos: number; rank: number };

const storedCount = (set: DividerSet) => (set.mode === 'count' ? set.count : set.positions.length);

/** Resolve a divider set into sorted centre offsets (from the inner start edge), clamped inside the cavity. */
export function resolveDividerSet(
  set: DividerSet,
  inner: number,
  t: number,
  warn: (id: string, msg: string) => void,
  axis: string,
): ResolvedDivider[] {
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
  const out: ResolvedDivider[] = [];
  sorted.forEach((v, rank) => {
    if (out.length && v - out[out.length - 1].pos < t + 0.4) {
      warn(`div-${axis}-merge`, `Two ${axis}-dividers were too close together; one was dropped.`);
      return;
    }
    out.push({ pos: v, rank });
  });
  const edges = [0, ...out.flatMap(({ pos: v }) => [v - t / 2, v + t / 2]), inner];
  for (let i = 0; i < edges.length; i += 2) {
    if (edges[i + 1] - edges[i] < 2) {
      warn(`div-${axis}-narrow`, `A compartment along ${axis} is narrower than 2 mm.`);
      break;
    }
  }
  return out;
}

/**
 * Which pieces of each divider are built. A divider's pieces are the stretches between the dividers crossing it
 * (piece 0 starts at the front / left wall). Stored pieces refer to the stored dividers; when two stored dividers
 * collapse into one, a resolved piece is built unless every stored piece it covers was left out.
 */
function resolvePieces(
  removed: RemovedPiece[],
  axis: 'x' | 'y',
  own: ResolvedDivider[],
  cross: ResolvedDivider[],
  crossStored: number,
): boolean[][] {
  const off = new Set(removed.filter(([a]) => a === axis).map(([, i, c]) => `${i}:${c}`));
  return own.map(({ rank }) =>
    Array.from({ length: cross.length + 1 }, (_, c) => {
      const from = c === 0 ? 0 : cross[c - 1].rank + 1;
      const to = c === cross.length ? crossStored : cross[c].rank;
      for (let k = from; k <= to; k++) if (!off.has(`${rank}:${k}`)) return true;
      return false;
    }),
  );
}

/** One continuous built stretch of a divider. */
export type DividerRun = {
  axis: 'x' | 'y';
  /** Index of the divider among the resolved dividers on its axis. */
  index: number;
  /** Centre line: x for an X divider, y for a Y divider (origin at the box centre). */
  at: number;
  /** Extent along the divider (y for X dividers, x for Y). An end that meets a wall sits on the inner wall face. */
  from: number;
  to: number;
  fromWall: boolean;
  toWall: boolean;
};

/**
 * The built stretches of every divider. Neighbouring kept pieces join into one run; an end at a crossing reaches
 * across the crossing divider's thickness, so T- and L-joints are solid.
 */
export function dividerRuns(d: Pick<Derived, 'dividers' | 'innerW' | 'innerD'>): DividerRun[] {
  const dv = d.dividers;
  const t = dv.thickness;
  const out: DividerRun[] = [];
  for (const axis of ['x', 'y'] as const) {
    const own = axis === 'x' ? dv.xs : dv.ys;
    const cross = axis === 'x' ? dv.ys : dv.xs;
    const half = (axis === 'x' ? d.innerD : d.innerW) / 2;
    own.forEach((at, index) => {
      const pieces = dv.on[axis][index];
      let start = -1;
      for (let c = 0; c <= pieces.length; c++) {
        if (c < pieces.length && pieces[c]) {
          if (start < 0) start = c;
          continue;
        }
        if (start < 0) continue;
        const last = c - 1;
        out.push({
          axis,
          index,
          at,
          from: start === 0 ? -half : cross[start - 1] - t / 2,
          to: last === cross.length ? half : cross[last] + t / 2,
          fromWall: start === 0,
          toWall: last === cross.length,
        });
        start = -1;
      }
    });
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
  // A stacking lip has a groove under the inner half of the wall; the chamfer must stay clear of it.
  const hasRecess = p.rim.style === 'lip' && (p.rim.size > 0 || p.rim.recess !== undefined);
  const maxChamfer = Math.max(0, Math.min(wall - 0.2, minHeight / 2, hasRecess ? wall / 2 - 0.2 : Infinity));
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
  const xr = resolveDividerSet(dv.x, innerW, dt, warn, 'X');
  const yr = resolveDividerSet(dv.y, innerD, dt, warn, 'Y');
  const xs = xr.map((v) => v.pos - innerW / 2);
  const ys = yr.map((v) => v.pos - innerD / 2);
  const on = {
    x: resolvePieces(dv.removed, 'x', xr, yr, storedCount(dv.y)),
    y: resolvePieces(dv.removed, 'y', yr, xr, storedCount(dv.x)),
  };

  return {
    outerW,
    outerD,
    innerW,
    innerD,
    dividers: { xs, ys, on, thickness: dt, heightMode: dv.heightMode, heightValue: dv.heightValue, followOffset: dv.followOffset },
    wall,
    floor,
    rOuter,
    chamfer,
    wallEnds,
    cornerTransition: p.cornerTransition,
    rim,
    lid,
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
