import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { parseParams, type BoxParams } from '../model/schema';

/**
 * Where a Boxsmith 3MF keeps the design settings, so Open can rebuild the box. Slicers ignore parts they do not
 * know; it stays out of Metadata/, where Bambu Studio and its forks look for their own project settings.
 */
export const DESIGN_PATH = 'Boxsmith/design.json';

const contentTypes = (withDesign: boolean) => `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
${withDesign ? '<Default Extension="json" ContentType="application/json"/>\n' : ''}</Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

export type ThreeMfOptions = {
  title?: string;
  /** Where to put the object's bottom-centre on the build plate (mm). Defaults to the origin. */
  place?: { x: number; y: number };
  /** Multiple build-plate placements (mm); emits one `<item>` per object at each placement. Overrides `place`. */
  placements?: { x: number; y: number }[];
  /** Design settings to store in the package so the file can be opened again in Boxsmith. */
  design?: BoxParams;
};

export type ThreeMfObject = { name: string; positions: Float32Array; indices: Uint32Array };

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const num = (n: number) => String(Math.round(n * 1e5) / 1e5);

/** Encode one or more indexed triangle meshes as a 3MF package (millimetres), one build item per mesh per placement. */
export function encodeThreeMfObjects(objects: ThreeMfObject[], opts: ThreeMfOptions = {}): Uint8Array {
  const placements = opts.placements?.length ? opts.placements : [opts.place ?? { x: 0, y: 0 }];
  const title = opts.title ?? 'Box';
  const out: string[] = [];
  out.push(
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
    `<metadata name="Title">${esc(title)}</metadata>\n`,
    '<metadata name="Application">boxsmith</metadata>\n',
    '<resources>\n',
  );
  objects.forEach((o, k) => {
    const verts: string[] = [];
    for (let i = 0; i < o.positions.length; i += 3) {
      verts.push(`<vertex x="${num(o.positions[i])}" y="${num(o.positions[i + 1])}" z="${num(o.positions[i + 2])}"/>`);
    }
    const tris: string[] = [];
    for (let i = 0; i < o.indices.length; i += 3) {
      tris.push(`<triangle v1="${o.indices[i]}" v2="${o.indices[i + 1]}" v3="${o.indices[i + 2]}"/>`);
    }
    out.push(
      `<object id="${k + 1}" type="model" name="${esc(o.name)}">\n<mesh>\n<vertices>\n`,
      verts.join('\n'),
      '\n</vertices>\n<triangles>\n',
      tris.join('\n'),
      '\n</triangles>\n</mesh>\n</object>\n',
    );
  });
  out.push('</resources>\n<build>\n');
  for (const pos of placements) {
    objects.forEach((_, k) =>
      out.push(`<item objectid="${k + 1}" transform="1 0 0 0 1 0 0 0 1 ${num(pos.x)} ${num(pos.y)} 0"/>\n`),
    );
  }
  out.push('</build>\n</model>\n');

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(contentTypes(!!opts.design)),
    '_rels/.rels': strToU8(RELS),
    '3D/3dmodel.model': strToU8(out.join('')),
  };
  if (opts.design) files[DESIGN_PATH] = strToU8(JSON.stringify({ app: 'boxsmith', format: 1, params: opts.design }, null, 2));
  return zipSync(files, { level: 6 });
}

export type DesignRead =
  | { ok: true; params: BoxParams }
  /** `not-3mf`: not a zip at all; `no-design`: a 3MF without Boxsmith settings (another app, or re-saved by a slicer). */
  | { ok: false; reason: 'not-3mf' | 'no-design' };

/** Read the design settings back out of a 3MF written by `encodeThreeMfObjects` with `design`. */
export function readThreeMfDesign(data: Uint8Array): DesignRead {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, { filter: (f) => f.name.toLowerCase() === DESIGN_PATH.toLowerCase() });
  } catch {
    return { ok: false, reason: 'not-3mf' };
  }
  const raw = Object.values(files)[0];
  if (!raw) return { ok: false, reason: 'no-design' };
  try {
    const doc = JSON.parse(strFromU8(raw)) as { app?: unknown; params?: unknown };
    if (doc?.app !== 'boxsmith' || typeof doc.params !== 'object' || doc.params === null) return { ok: false, reason: 'no-design' };
    return { ok: true, params: parseParams(doc.params) };
  } catch {
    return { ok: false, reason: 'no-design' };
  }
}

/** Encode a single indexed triangle mesh as a 3MF package (millimetres). */
export function encodeThreeMf(positions: Float32Array, indices: Uint32Array, opts: ThreeMfOptions = {}): Uint8Array {
  return encodeThreeMfObjects([{ name: opts.title ?? 'Box', positions, indices }], opts);
}

/** Where to put the origin so the combined footprint of all objects sits in the middle of the bed. */
export function centreOnBed(objects: { positions: Float32Array }[], bed: { x: number; y: number }): { x: number; y: number } {
  return layoutCopiesOnBed(objects, bed, 1)[0];
}

/**
 * Lay out `count` non-overlapping copies of the combined objects on the build plate, centred as a grid on `bed`.
 * For `count === 1`, returns the exact same single placement as `centreOnBed`.
 */
export function layoutCopiesOnBed(
  objects: { positions: Float32Array }[],
  bed: { x: number; y: number },
  count: number,
  gap = 6,
): { x: number; y: number }[] {
  const n = Math.max(1, Math.round(Number.isFinite(count) ? count : 1));
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const o of objects) {
    for (let i = 0; i < o.positions.length; i += 3) {
      x0 = Math.min(x0, o.positions[i]);
      x1 = Math.max(x1, o.positions[i]);
      y0 = Math.min(y0, o.positions[i + 1]);
      y1 = Math.max(y1, o.positions[i + 1]);
    }
  }
  if (!Number.isFinite(x0)) {
    return Array.from({ length: n }, () => ({ x: bed.x / 2, y: bed.y / 2 }));
  }

  const unitW = x1 - x0;
  const unitD = y1 - y0;
  const stepX = unitW + gap;
  const stepY = unitD + gap;
  const fitCols = Math.max(1, Math.floor((bed.x + gap) / Math.max(1, stepX)));

  let cols: number;
  if (n <= fitCols) {
    cols = n;
  } else if (Math.ceil(n / fitCols) * stepY - gap <= bed.y) {
    cols = fitCols;
  } else {
    cols = Math.max(fitCols, Math.min(n, Math.ceil(Math.sqrt((n * Math.max(1, stepY)) / Math.max(1, stepX)))));
  }

  const rows = Math.ceil(n / cols);
  const totalW = cols * unitW + (cols - 1) * gap;
  const totalD = rows * unitD + (rows - 1) * gap;
  const originX = bed.x / 2 - totalW / 2 - x0;
  const originY = bed.y / 2 - totalD / 2 - y0;

  return Array.from({ length: n }, (_, i) => ({
    x: originX + (i % cols) * stepX,
    y: originY + Math.floor(i / cols) * stepY,
  }));
}
