import { z } from 'zod';

/** Bump when the shape of BoxParams changes; used for URL/JSON migrations. */
export const SCHEMA_VERSION = 1;

export const WallHeightSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('flat'), height: z.number().min(1).max(500) }),
  z.object({
    mode: z.literal('slope'),
    start: z.number().min(1).max(500),
    end: z.number().min(1).max(500),
  }),
  z.object({ mode: z.literal('auto') }),
]);
export type WallHeight = z.infer<typeof WallHeightSchema>;

export const WALL_IDS = ['front', 'right', 'back', 'left'] as const;
export type WallId = (typeof WALL_IDS)[number];

export const DividerSetSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('count'), count: z.number().int().min(0).max(20) }),
  z.object({ mode: z.literal('positions'), positions: z.array(z.number().min(0).max(1000)).max(20) }),
]);
export type DividerSet = z.infer<typeof DividerSetSchema>;

/**
 * One left-out piece of a divider: [axis, divider, piece]. The dividers crossing a divider cut it into pieces,
 * counted from the front wall (X dividers) or the left wall (Y dividers); `divider` counts from the left / front.
 * Leaving a piece out merges the two compartments either side of it, like colspan / rowspan in a table.
 */
export const RemovedPieceSchema = z.tuple([z.enum(['x', 'y']), z.number().int().min(0).max(19), z.number().int().min(0).max(20)]);
export type RemovedPiece = z.infer<typeof RemovedPieceSchema>;

export const DividersSchema = z.object({
  /** Dividers running front↔back, positioned along X (mm from the inner left wall in `positions` mode). */
  x: DividerSetSchema.default({ mode: 'count', count: 0 }),
  /** Dividers running left↔right, positioned along Y (mm from the inner front wall in `positions` mode). */
  y: DividerSetSchema.default({ mode: 'count', count: 0 }),
  thickness: z.number().min(0.4).max(10).default(1.2),
  heightMode: z.enum(['follow', 'fixed', 'percent']).default('follow'),
  /** mm for `fixed`, % of the following height for `percent`. */
  heightValue: z.number().min(1).max(500).default(30),
  /** mm below the wall line when following. */
  followOffset: z.number().min(0).max(100).default(0),
  /** Divider pieces that are left out (see RemovedPieceSchema). Empty = a full grid. Malformed entries are skipped. */
  removed: z
    .preprocess((v) => (Array.isArray(v) ? v.filter((e) => RemovedPieceSchema.safeParse(e).success) : v), z.array(RemovedPieceSchema).max(840))
    .default([]),
});
export type Dividers = z.infer<typeof DividersSchema>;

export const RimSchema = z.object({
  style: z.enum(['flat', 'rounded', 'chamfer', 'bead', 'lip']).default('flat'),
  /** Rounding radius / bevel size, bead diameter, or stacking lip height (0 disables the top lip for a recess-only box), in mm. */
  size: z.number().min(0).max(20).default(1),
  /** Stacking lip only: gap between tongue and groove, mm. */
  clearance: z.number().min(0).max(1).default(0.2),
  /**
   * Stacking lip only: depth of the recess under the walls that takes the lip of the box below, mm.
   * Unset means "same as the lip height" (both are then limited by the floor, as before this setting existed).
   */
  recess: z.number().min(0.2).max(20).optional(),
});
export type Rim = z.infer<typeof RimSchema>;

export const LatchSchema = z.object({
  /** Snap latches on the front wall (opposite the hinge): none, one centred, or two spread out. */
  mode: z.enum(['none', 'one', 'two']).default('none'),
  /** Width of each latch arm along the wall, mm. */
  width: z.number().min(5).max(40).default(12),
  /** Two latches only: distance of each from the middle of the front wall, mm. */
  offset: z.number().min(5).max(300).default(30),
  /** Length of the flexing arm below the lid, mm. Longer is springier and gentler on the plastic. */
  armLength: z.number().min(5).max(30).default(10),
});
export type Latch = z.infer<typeof LatchSchema>;

export const MagnetSchema = z.object({
  /** Magnet pockets on the front wall: a pocket in the lid plate and a matching one in a wedge inside the box. */
  mode: z.enum(['none', 'one', 'two']).default('none'),
  /** Magnet diameter, mm (6 mm discs are common). */
  diameter: z.number().min(3).max(15).default(6),
  /** Magnet thickness, mm. */
  thickness: z.number().min(1).max(6).default(2),
  /** Extra width of the pocket so the magnet fits, mm. */
  clearance: z.number().min(0).max(0.5).default(0.1),
  /** Two magnets only: distance of each from the middle of the front wall, mm. */
  offset: z.number().min(5).max(300).default(30),
});
export type Magnet = z.infer<typeof MagnetSchema>;

export const LidSchema = z.object({
  mode: z.enum(['none', 'friction', 'hinged']).default('none'),
  /** Lid plate thickness, mm. */
  thickness: z.number().min(1).max(6).default(2),
  /** Gap between the lid's inner rib and the cavity wall, mm. */
  clearance: z.number().min(0).max(1).default(0.2),
  /** Filament used as the hinge pin, mm. */
  pinDiameter: z.number().min(1).max(4).default(1.75),
  /** Extra room in the pin hole, mm (total, on the diameter). */
  pinClearance: z.number().min(0).max(0.8).default(0.25),
  /** Hinge segments along the back wall (odd; lid ends, box middle). */
  knuckles: z.number().int().min(3).max(7).default(3),
  latch: LatchSchema.default(LatchSchema.parse({})),
  magnet: MagnetSchema.default(MagnetSchema.parse({})),
});
export type Lid = z.infer<typeof LidSchema>;

export const PrinterSchema = z.object({
  bedX: z.number().min(20).max(2000).default(256),
  bedY: z.number().min(20).max(2000).default(256),
  bedZ: z.number().min(20).max(2000).default(256),
});
export type Printer = z.infer<typeof PrinterSchema>;

export const BoxParamsSchema = z.object({
  version: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
  dimensionMode: z.enum(['outer', 'inner']).default('outer'),
  width: z.number().min(5).max(1000).default(120),
  depth: z.number().min(5).max(1000).default(80),
  wallThickness: z.number().min(0.4).max(20).default(1.6),
  floorThickness: z.number().min(0.4).max(20).default(1.2),
  cornerRadius: z.number().min(0).max(500).default(8),
  bottomChamfer: z.number().min(0).max(10).default(0.4),
  walls: z
    .object({
      front: WallHeightSchema,
      right: WallHeightSchema,
      back: WallHeightSchema,
      left: WallHeightSchema,
    })
    .default({
      front: { mode: 'flat', height: 50 },
      right: { mode: 'flat', height: 50 },
      back: { mode: 'flat', height: 50 },
      left: { mode: 'flat', height: 50 },
    }),
  cornerTransition: z.enum(['linear', 'smooth', 'step']).default('smooth'),
  rim: RimSchema.default(RimSchema.parse({})),
  lid: LidSchema.default(LidSchema.parse({})),
  printer: PrinterSchema.default(PrinterSchema.parse({})),
  dividers: DividersSchema.default(DividersSchema.parse({})),
});

export type BoxParams = z.infer<typeof BoxParamsSchema>;

export const DEFAULT_PARAMS: BoxParams = BoxParamsSchema.parse({});

/** Remove the value at `path` (or the nearest missing-required ancestor). Returns false when nothing can be removed. */
function dropPath(root: unknown, path: PropertyKey[]): boolean {
  let cur = root as Record<PropertyKey, unknown> | unknown[] | null;
  for (let i = 0; i < path.length - 1; i++) {
    cur = (cur as Record<PropertyKey, unknown>)?.[path[i]] as typeof cur;
    if (cur === null || typeof cur !== 'object') return false;
  }
  const key = path[path.length - 1];
  if (Array.isArray(cur)) {
    if (typeof key === 'number' && key < cur.length) {
      cur.splice(key, 1);
      return true;
    }
    return false;
  }
  if (cur && key in cur) {
    delete (cur as Record<PropertyKey, unknown>)[key];
    return true;
  }
  return path.length > 1 ? dropPath(root, path.slice(0, -1)) : false;
}

/**
 * Parse untrusted input (URL, JSON file). A bad field is dropped and falls back to its default,
 * so one wrong value never wipes the rest of the design. Non-objects give the defaults.
 */
export function parseParams(input: unknown): BoxParams {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return DEFAULT_PARAMS;
  const work = structuredClone(input);
  for (let i = 0; i < 80; i++) {
    const res = BoxParamsSchema.safeParse(work);
    if (res.success) return res.data;
    const path = res.error.issues[0]?.path ?? [];
    if (!path.length || !dropPath(work, path)) return DEFAULT_PARAMS;
  }
  return DEFAULT_PARAMS;
}
