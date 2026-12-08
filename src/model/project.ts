import { z } from 'zod';
import { parseParams, type BoxParams } from './schema';

/** Format 1 = a single box (`{ app, format: 1, params }` in 3MF design.json). Format 2 = a project. */
export const PROJECT_FORMAT = 2;
export const MAX_BOXES = 50;

export const newBoxId = () => crypto.randomUUID().slice(0, 8);

export const ProjectBoxSchema = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/).catch(() => newBoxId()),
  name: z.string().trim().min(1).max(80).catch('Box'),
  /** How many to print. */
  quantity: z.number().int().min(1).max(99).catch(1),
  /** Box design; bad fields fall back to defaults one by one (see parseParams). */
  params: z.unknown().transform((v) => parseParams(v)),
});

export const ProjectSchema = z.object({
  app: z.literal('boxsmith').catch('boxsmith'),
  format: z.literal(PROJECT_FORMAT).catch(PROJECT_FORMAT),
  name: z.string().trim().min(1).max(120).catch('Untitled project'),
  boxes: z.array(ProjectBoxSchema).min(1).max(MAX_BOXES),
});

export type Project = z.infer<typeof ProjectSchema>;
export type ProjectBox = Project['boxes'][number];

export function projectFromParams(params: BoxParams, name = 'Untitled project'): Project {
  return { app: 'boxsmith', format: PROJECT_FORMAT, name, boxes: [{ id: newBoxId(), name: 'Box 1', quantity: 1, params }] };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Parse untrusted input (autosave, file, link, database row). Accepts a project, a format-1 design.json or bare
 * box params. Entries in `boxes` that are not objects are dropped; bad fields are repaired. Null = nothing usable.
 */
export function parseProject(input: unknown): Project | null {
  if (!isObject(input)) return null;
  if (input.format === 1 && 'params' in input) return projectFromParams(parseParams(input.params));
  if (!('boxes' in input)) return projectFromParams(parseParams(input));
  const boxes = (Array.isArray(input.boxes) ? input.boxes : []).slice(0, MAX_BOXES).flatMap((b) => {
    const r = ProjectBoxSchema.safeParse(b);
    return r.success ? [r.data] : [];
  });
  if (!boxes.length) return null;
  const project = ProjectSchema.parse({ ...input, boxes });
  const seen = new Set<string>();
  for (const b of project.boxes) {
    while (seen.has(b.id)) b.id = newBoxId();
    seen.add(b.id);
  }
  return project;
}
