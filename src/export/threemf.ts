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

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/** Encode an indexed triangle mesh as a 3MF package (millimetres). */
export function encodeThreeMf(positions: Float32Array, indices: Uint32Array, opts: ThreeMfOptions = {}): Uint8Array {
  const parts: string[] = [];
  parts.push(
    `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n`,
    `<metadata name="Title">${esc(opts.title ?? 'Box')}</metadata>\n<metadata name="Application">box-designer</metadata>\n`,
    `<resources>\n<object id="1" type="model" name="${esc(opts.title ?? 'Box')}">\n<mesh>\n<vertices>\n`,
  );
  const f = (n: number) => String(Math.round(n * 1e5) / 1e5);
  const verts: string[] = [];
  for (let i = 0; i < positions.length; i += 3) verts.push(`<vertex x="${f(positions[i])}" y="${f(positions[i + 1])}" z="${f(positions[i + 2])}"/>`);
  parts.push(verts.join('\n'), '\n</vertices>\n<triangles>\n');
  const tris: string[] = [];
  for (let i = 0; i < indices.length; i += 3) tris.push(`<triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}"/>`);
  parts.push(tris.join('\n'), '\n</triangles>\n</mesh>\n</object>\n</resources>\n');
  const p = opts.place ?? { x: 0, y: 0 };
  parts.push(`<build>\n<item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${f(p.x)} ${f(p.y)} 0"/>\n</build>\n</model>\n`);

  return zipSync(
    {
      '[Content_Types].xml': strToU8(CONTENT_TYPES),
      '_rels/.rels': strToU8(RELS),
      '3D/3dmodel.model': strToU8(parts.join('')),
    },
    { level: 6 },
  );
}
