import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { DESIGN_PATH, centreOnBed, encodeThreeMfObjects, layoutCopiesOnBed, readThreeMfDesign } from '../../src/export/threemf';
import { DEFAULT_PARAMS, parseParams, type BoxParams } from '../../src/model/schema';
import { DESIGN_PRESETS } from '../../src/model/presets';

// One triangle is enough: these tests are about the package, not the mesh.
const tri = { name: 'Box', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) };

/** A design that exercises most sections: hinged lid with latches, a divider grid with a left-out piece, sloped walls. */
const design: BoxParams = parseParams({
  ...DEFAULT_PARAMS,
  width: 140,
  depth: 90,
  walls: {
    front: { mode: 'slope', start: 30, end: 45 },
    right: { mode: 'auto' },
    back: { mode: 'flat', height: 50 },
    left: { mode: 'auto' },
  },
  dividers: { ...DEFAULT_PARAMS.dividers, x: { mode: 'count', count: 2 }, y: { mode: 'positions', positions: [30] }, removed: [['x', 0, 1]] },
  lid: { ...DEFAULT_PARAMS.lid, mode: 'hinged', knuckles: 5, latch: { ...DEFAULT_PARAMS.lid.latch, mode: 'two' } },
});

describe('3MF design settings', () => {
  it('round-trips every setting', () => {
    const read = readThreeMfDesign(encodeThreeMfObjects([tri], { design }));
    expect(read).toEqual({ ok: true, params: design });
  });

  it('round-trips every preset', () => {
    for (const pr of DESIGN_PRESETS) {
      const p = parseParams({ ...DEFAULT_PARAMS, ...pr.params });
      expect(readThreeMfDesign(encodeThreeMfObjects([tri], { design: p })), pr.id).toEqual({ ok: true, params: p });
    }
  });

  it('stores the settings outside Metadata/ with a declared content type', () => {
    const files = unzipSync(encodeThreeMfObjects([tri], { design }));
    expect(Object.keys(files).sort()).toEqual([DESIGN_PATH, '3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels'].sort());
    expect(DESIGN_PATH.startsWith('Metadata/')).toBe(false);
    expect(strFromU8(files['[Content_Types].xml'])).toContain('<Default Extension="json" ContentType="application/json"/>');
    expect(JSON.parse(strFromU8(files[DESIGN_PATH]))).toMatchObject({ app: 'boxsmith', format: 1 });
  });

  it('a 3MF without settings, or with someone else’s, reads as no-design', () => {
    expect(readThreeMfDesign(encodeThreeMfObjects([tri]))).toEqual({ ok: false, reason: 'no-design' });
    const foreign = zipSync({ [DESIGN_PATH]: strToU8(JSON.stringify({ app: 'other', params: {} })) });
    expect(readThreeMfDesign(foreign)).toEqual({ ok: false, reason: 'no-design' });
    const broken = zipSync({ [DESIGN_PATH]: strToU8('{not json') });
    expect(readThreeMfDesign(broken)).toEqual({ ok: false, reason: 'no-design' });
  });

  it('bytes that are not a zip read as not-3mf', () => {
    expect(readThreeMfDesign(strToU8('solid box\nendsolid box\n'))).toEqual({ ok: false, reason: 'not-3mf' });
  });

  it('settings from an older version pick up defaults for newer fields', () => {
    const { lid: _lid, dividers: _dividers, ...old } = design;
    const pkg = zipSync({ [DESIGN_PATH]: strToU8(JSON.stringify({ app: 'boxsmith', format: 1, params: old })) });
    const read = readThreeMfDesign(pkg);
    expect(read.ok && read.params.lid).toEqual(DEFAULT_PARAMS.lid);
    expect(read.ok && read.params.width).toBe(140);
  });
});

describe('3MF multi-copy plate layout', () => {
  const boxObj = {
    name: 'Box',
    positions: new Float32Array([
      -20, -15, 0,
      20, -15, 0,
      20, 15, 0,
      -20, 15, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
  const lidObj = {
    name: 'Box lid',
    positions: new Float32Array([
      30, -15, 0,
      70, -15, 0,
      70, 15, 0,
      30, 15, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };

  it('matches centreOnBed when count is 1', () => {
    const bed = { x: 256, y: 256 };
    expect(layoutCopiesOnBed([boxObj], bed, 1)).toEqual([centreOnBed([boxObj], bed)]);
  });

  it('lays out multiple non-overlapping copies centred on the bed', () => {
    const bed = { x: 256, y: 256 };
    const gap = 6;
    const placements = layoutCopiesOnBed([boxObj], bed, 4, gap);
    expect(placements).toHaveLength(4);

    // Check pairwise non-overlap with >= gap clearance (unit is 40x30)
    for (let i = 0; i < placements.length; i++) {
      for (let j = i + 1; j < placements.length; j++) {
        const dx = Math.abs(placements[i].x - placements[j].x);
        const dy = Math.abs(placements[i].y - placements[j].y);
        expect(dx >= 40 + gap - 1e-6 || dy >= 30 + gap - 1e-6).toBe(true);
      }
    }

    // Also verify large count overflowing bed height keeps all 9 non-overlapping
    const nine = layoutCopiesOnBed([boxObj], { x: 100, y: 60 }, 9, gap);
    expect(nine).toHaveLength(9);
    for (let i = 0; i < nine.length; i++) {
      for (let j = i + 1; j < nine.length; j++) {
        const dx = Math.abs(nine[i].x - nine[j].x);
        const dy = Math.abs(nine[i].y - nine[j].y);
        expect(dx >= 40 + gap - 1e-6 || dy >= 30 + gap - 1e-6).toBe(true);
      }
    }
  });

  it('emits each mesh once in <resources> and instances each placement in <build>', () => {
    const placements = layoutCopiesOnBed([boxObj, lidObj], { x: 256, y: 256 }, 3);
    const bytes = encodeThreeMfObjects([boxObj, lidObj], { placements, design });
    const files = unzipSync(bytes);
    const xml = strFromU8(files['3D/3dmodel.model']);

    expect(xml.match(/<object id="/g)).toHaveLength(2);
    expect(xml.match(/<item objectid="1"/g)).toHaveLength(3);
    expect(xml.match(/<item objectid="2"/g)).toHaveLength(3);
    expect(readThreeMfDesign(bytes)).toEqual({ ok: true, params: design });
  });
});
