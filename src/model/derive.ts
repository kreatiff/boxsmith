import { WALL_IDS, type BoxParams, type WallHeight, type WallId } from './schema';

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
  maxHeight: number;
  minHeight: number;
  warnings: Warning[];
};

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

  const heights = wallEnds.flatMap((w) => [w.start, w.end]);
  const maxHeight = Math.max(...heights);
  const minHeight = Math.min(...heights);

  let chamfer = p.bottomChamfer;
  const maxChamfer = Math.max(0, Math.min(wall - 0.2, minHeight / 2));
  if (chamfer > maxChamfer) {
    chamfer = maxChamfer;
    if (p.bottomChamfer > 0) warn('chamfer-clamped', `Bottom chamfer clamped to ${chamfer.toFixed(2)} mm.`);
  }

  if (floor > minHeight - 0.4) floor = Math.max(0.4, minHeight - 0.4);

  return {
    outerW,
    outerD,
    innerW: outerW - 2 * wall,
    innerD: outerD - 2 * wall,
    wall,
    floor,
    rOuter,
    chamfer,
    wallEnds,
    cornerTransition: p.cornerTransition,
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
