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
});

export type BoxParams = z.infer<typeof BoxParamsSchema>;

export const DEFAULT_PARAMS: BoxParams = BoxParamsSchema.parse({});

/** Parse untrusted input (URL, JSON file); falls back to defaults field-by-field where possible. */
export function parseParams(input: unknown): BoxParams {
  const res = BoxParamsSchema.safeParse(input);
  if (res.success) return res.data;
  return DEFAULT_PARAMS;
}
