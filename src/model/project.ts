import { z } from 'zod';
import { DEFAULT_PARAMS, parseParams, type BoxParams } from './schema';

/**
 * Format 1 = a single box (`{ app, format: 1, params }` in 3MF design.json). Format 2 = a project.
 * Bump this whenever fields are added: parseProject refuses newer formats so an old client never
 * loads (and autosaves) a stripped copy of a newer document.
 */
export const PROJECT_FORMAT = 2;
export const MAX_BOXES = 50;
export const PROJECT_NAME_MAX = 120;
export const BOX_NAME_MAX = 80;
export const MAX_QUANTITY = 99;

/** 8 lowercase hex chars. Avoids crypto.randomUUID, which is missing outside secure contexts (http over LAN). */
export const newBoxId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(4)), (n) => n.toString(16).padStart(2, '0')).join('');

/**
 * Make a name safe to store in Postgres jsonb, then trim and cut it to `max` UTF-16 units. Control characters and
 * lone surrogates (half an emoji) are removed wherever they are, and a cut through an emoji drops that half too.
 */
export function cutName(s: string, max: number): string {
  return s
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .trim()
    .slice(0, max)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd();
}

/** Trim, cut to `max` (not replace), and fall back only when nothing is left or the value is not a string. */
const nameField = (max: number, fallback: string) =>
  z
    .string()
    .transform((s) => cutName(s, max))
    .pipe(z.string().min(1))
    .catch(fallback);

export const ProjectBoxSchema = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/).catch(() => newBoxId()),
  name: nameField(BOX_NAME_MAX, 'Box'),
  /** How many to print. */
  quantity: z.number().int().min(1).max(MAX_QUANTITY).catch(1),
  /** Box design; bad fields fall back to defaults one by one (see parseParams). Optional: missing = defaults. */
  params: z.unknown().optional().transform((v) => parseParams(v)),
});

/**
 * Shape of a project. Untrusted input must go through parseProject: it drops junk boxes and makes ids
 * unique, which this schema alone does neither.
 */
export const ProjectSchema = z.object({
  app: z.literal('boxsmith').catch('boxsmith'),
  format: z.literal(PROJECT_FORMAT).catch(PROJECT_FORMAT),
  name: nameField(PROJECT_NAME_MAX, 'Untitled project'),
  boxes: z.array(ProjectBoxSchema).min(1).max(MAX_BOXES),
});

const ProjectHeaderSchema = ProjectSchema.omit({ boxes: true });

export type Project = z.infer<typeof ProjectSchema>;
export type ProjectBox = Project['boxes'][number];

export function projectFromParams(params: BoxParams, name = 'Untitled project'): Project {
  return { app: 'boxsmith', format: PROJECT_FORMAT, name, boxes: [{ id: newBoxId(), name: 'Box 1', quantity: 1, params }] };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** True for a document written by a newer Boxsmith (a format this version does not know). */
export const isNewerFormat = (input: unknown): boolean =>
  isObject(input) && typeof input.format === 'number' && input.format > PROJECT_FORMAT;

/**
 * Parse untrusted input (autosave, file, link, database row). Accepts a project, a format-1 design.json or bare
 * box params. Entries in `boxes` that are not objects are dropped; bad fields are repaired. Null = nothing usable
 * (including documents from a newer format, and input so malformed that parsing throws).
 */
export function parseProject(input: unknown): Project | null {
  try {
    if (!isObject(input)) return null;
    // Newer documents may carry fields we would strip; refuse rather than let an autosave downgrade them.
    if (isNewerFormat(input)) return null;
    if (input.format === 1 && Object.hasOwn(input, 'params')) return projectFromParams(parseParams(input.params));
    if (!Object.hasOwn(input, 'boxes')) return projectFromParams(parseParams(input));
    const boxes = (Array.isArray(input.boxes) ? input.boxes : []).slice(0, MAX_BOXES).flatMap((b) => {
      const r = ProjectBoxSchema.safeParse(b);
      return r.success ? [r.data] : [];
    });
    if (!boxes.length) return null;
    const seen = new Set<string>();
    for (const b of boxes) {
      while (seen.has(b.id)) b.id = newBoxId();
      seen.add(b.id);
    }
    const project: Project = { ...ProjectHeaderSchema.parse(input), boxes };
    return project;
  } catch {
    return null;
  }
}

/**
 * True for a project nobody has worked on yet: one box named "Box 1" with the default design, in a project with the
 * default name. The printer does not count; it is a setting, not work.
 */
export function isBlankProject(p: Project): boolean {
  if (p.name !== 'Untitled project' || p.boxes.length !== 1) return false;
  const [box] = p.boxes;
  // parseParams writes fields in schema order, so equal designs give equal JSON.
  const design = (params: BoxParams) => JSON.stringify(parseParams({ ...params, printer: DEFAULT_PARAMS.printer }));
  return box.name === 'Box 1' && box.quantity === 1 && design(box.params) === design(DEFAULT_PARAMS);
}
