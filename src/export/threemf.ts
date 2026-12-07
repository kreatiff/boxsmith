import { zipSync, strToU8 } from 'fflate';

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

export type ThreeMfOptions = {
  title?: string;
  /** Where to put the object's bottom-centre on the build plate (mm). Defaults to the origin. */
  place?: { x: number; y: number };
};

export type ThreeMfObject = { name: string; positions: Float32Array; indices: Uint32Array };

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const num = (n: number) => String(Math.round(n * 1e5) / 1e5);

/** Encode one or more indexed triangle meshes as a 3MF package (millimetres), one build item per mesh. */
export function encodeThreeMfObjects(objects: ThreeMfObject[], opts: ThreeMfOptions = {}): Uint8Array {
  const p = opts.place ?? { x: 0, y: 0 };
  const title = opts.title ?? 'Box';
  const out: string[] = [];
  out.push(
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
    `<metadata name="Title">${esc(title)}</metadata>\n`,
    '<metadata name="Application">box-designer</metadata>\n',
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
  objects.forEach((_, k) => out.push(`<item objectid="${k + 1}" transform="1 0 0 0 1 0 0 0 1 ${num(p.x)} ${num(p.y)} 0"/>\n`));
  out.push('</build>\n</model>\n');

  return zipSync(
    {
      '[Content_Types].xml': strToU8(CONTENT_TYPES),
      '_rels/.rels': strToU8(RELS),
      '3D/3dmodel.model': strToU8(out.join('')),
    },
    { level: 6 },
  );
}

/** Encode a single indexed triangle mesh as a 3MF package (millimetres). */
export function encodeThreeMf(positions: Float32Array, indices: Uint32Array, opts: ThreeMfOptions = {}): Uint8Array {
  return encodeThreeMfObjects([{ name: opts.title ?? 'Box', positions, indices }], opts);
}

/** Where to put the origin so the combined footprint of all objects sits in the middle of the bed. */
export function centreOnBed(objects: { positions: Float32Array }[], bed: { x: number; y: number }): { x: number; y: number } {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const o of objects) {
    for (let i = 0; i < o.positions.length; i += 3) {
      x0 = Math.min(x0, o.positions[i]); x1 = Math.max(x1, o.positions[i]);
      y0 = Math.min(y0, o.positions[i + 1]); y1 = Math.max(y1, o.positions[i + 1]);
    }
  }
  if (!Number.isFinite(x0)) return { x: bed.x / 2, y: bed.y / 2 };
  return { x: bed.x / 2 - (x0 + x1) / 2, y: bed.y / 2 - (y0 + y1) / 2 };
}
