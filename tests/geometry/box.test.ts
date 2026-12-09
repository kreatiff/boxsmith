import { beforeAll, describe, expect, it } from 'vitest';
import type { ManifoldToplevel } from 'manifold-3d/manifold.js';
import { buildBox } from '../../src/geometry/assemble';
import { getManifold } from '../../src/geometry/manifold';
import { DEFAULT_PARAMS, parseParams, type BoxParams } from '../../src/model/schema';
import { centreOnBed } from '../../src/export/threemf';
import { MIN_RADIUS } from '../../src/geometry/path';
import { derive, type Derived } from '../../src/model/derive';
import { heightAt } from '../../src/geometry/heights';
import { pAtX, pAtY } from '../../src/geometry/dividers';
import { DESIGN_PRESETS, heightPresets } from '../../src/model/presets';
import { encodeStl } from '../../src/export/stl';

let m: ManifoldToplevel;
beforeAll(async () => {
  m = await getManifold();
});

const flat = (h: number): BoxParams['walls'] => ({
  front: { mode: 'flat', height: h },
  right: { mode: 'flat', height: h },
  back: { mode: 'flat', height: h },
  left: { mode: 'flat', height: h },
});
const make = (over: Partial<BoxParams>): BoxParams => ({ ...DEFAULT_PARAMS, ...over });

describe('buildBox', () => {
  it('default box is a watertight cup with the requested outer size', () => {
    const r = buildBox(m, DEFAULT_PARAMS);
    expect(r.stats.genus).toBe(0);
    expect(r.stats.outer.w).toBeCloseTo(120, 3);
    expect(r.stats.outer.d).toBeCloseTo(80, 3);
    expect(r.stats.outer.h).toBeCloseTo(50, 3);
    expect(r.stats.volume).toBeGreaterThan(0);
  });

  it('volume matches the analytic value for a sharp-cornered box', () => {
    const p = make({ width: 100, depth: 60, wallThickness: 2, floorThickness: 2, cornerRadius: 0, bottomChamfer: 0, walls: flat(40) });
    const r = buildBox(m, p);
    const expected = 100 * 60 * 40 - 96 * 56 * 38;
    expect(r.stats.volume).toBeCloseTo(expected, 0);
  });

  it('volume is close to analytic for rounded corners', () => {
    const R = 10, t = 2, W = 100, D = 60, H = 40, F = 2;
    const area = (w: number, d: number, r: number) => w * d - (4 - Math.PI) * r * r;
    const expected = area(W, D, R) * H - area(W - 2 * t, D - 2 * t, R - t) * (H - F);
    const r = buildBox(m, make({ width: W, depth: D, wallThickness: t, floorThickness: F, cornerRadius: R, bottomChamfer: 0, walls: flat(H) }));
    expect(Math.abs(r.stats.volume - expected) / expected).toBeLessThan(0.005);
  });

  it('inner dimension mode adds the walls outside', () => {
    const r = buildBox(m, make({ dimensionMode: 'inner', width: 50, depth: 30, wallThickness: 2 }));
    expect(r.stats.outer.w).toBeCloseTo(54, 3);
    expect(r.stats.inner.w).toBeCloseTo(50, 3);
  });

  it('sloped walls (scoop front) stay watertight and reach the back height', () => {
    const r = buildBox(
      m,
      make({
        walls: {
          front: { mode: 'flat', height: 30 },
          right: { mode: 'auto' },
          back: { mode: 'flat', height: 90 },
          left: { mode: 'auto' },
        },
      }),
    );
    expect(r.stats.genus).toBe(0);
    expect(r.stats.outer.h).toBeCloseTo(90, 3);
  });

  it.each([
    ['sharp corners', { cornerRadius: 0 }],
    ['radius smaller than wall', { cornerRadius: 1, wallThickness: 3 }],
    ['radius equals wall', { cornerRadius: 3, wallThickness: 3 }],
    ['radius at half the side (stadium)', { width: 60, depth: 40, cornerRadius: 20 }],
    ['oversized radius gets clamped', { cornerRadius: 400 }],
    ['oversized wall gets clamped', { width: 20, depth: 20, wallThickness: 20 }],
    ['no chamfer', { bottomChamfer: 0 }],
    ['tiny box', { width: 5, depth: 5, wallThickness: 0.8, cornerRadius: 1, walls: flat(3) }],
  ] as const)('edge case: %s is manifold', (_name, over) => {
    const r = buildBox(m, make(over as Partial<BoxParams>));
    expect(r.stats.genus).toBe(0);
    expect(r.stats.volume).toBeGreaterThan(0);
  });

  it('random parameters within schema bounds always produce a watertight cup', () => {
    let seed = 1234;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const range = (a: number, b: number) => a + (b - a) * rnd();
    for (let i = 0; i < 100; i++) {
      const p = make({
        width: range(5, 300),
        depth: range(5, 300),
        wallThickness: range(0.4, 6),
        floorThickness: range(0.4, 5),
        cornerRadius: range(0, 60),
        bottomChamfer: range(0, 2),
        walls: {
          front: { mode: 'flat', height: range(1, 150) },
          right: rnd() < 0.5 ? { mode: 'auto' } : { mode: 'slope', start: range(1, 150), end: range(1, 150) },
          back: { mode: 'flat', height: range(1, 150) },
          left: { mode: 'auto' },
        },
        cornerTransition: (['linear', 'smooth', 'step'] as const)[Math.floor(rnd() * 3)],
      });
      const r = buildBox(m, p, rnd() < 0.5 ? 'preview' : 'full');
      expect(r.stats.genus, JSON.stringify(p)).toBe(0);
      expect(r.stats.volume, JSON.stringify(p)).toBeGreaterThan(0);
    }
  });
});

describe('wall heights (phase 2)', () => {
  const scoop = (over: Partial<BoxParams> = {}) =>
    make({
      walls: { front: { mode: 'flat', height: 40 }, right: { mode: 'auto' }, back: { mode: 'flat', height: 90 }, left: { mode: 'auto' } },
      ...over,
    });

  it.each(['linear', 'smooth', 'step'] as const)('reference box (front 40, back 90, sides auto) is manifold with %s corners', (t) => {
    const r = buildBox(m, scoop({ cornerTransition: t }));
    expect(r.stats.genus).toBe(0);
    expect(r.stats.outer.h).toBeCloseTo(90, 3);
  });

  it.each(['linear', 'smooth', 'step'] as const)('every preset is manifold with %s corners (rounded and sharp)', (t) => {
    for (const pr of heightPresets(80)) {
      for (const cornerRadius of [0, 8]) {
        const r = buildBox(m, make({ walls: pr.walls, cornerTransition: t, cornerRadius }));
        expect(r.stats.genus, `${pr.id}/${t}/r${cornerRadius}`).toBe(0);
      }
    }
  });

  it('corner transitions hit the expected heights', () => {
    const d = (cornerTransition: BoxParams['cornerTransition']) => ({
      wallEnds: [
        { start: 10, end: 10 },
        { start: 30, end: 30 },
        { start: 30, end: 30 },
        { start: 10, end: 10 },
      ] as Derived['wallEnds'],
      cornerTransition,
    });
    // corner after wall 0 spans p in [1, 2]
    expect(heightAt(1.5, d('linear'))).toBeCloseTo(20);
    expect(heightAt(1.25, d('linear'))).toBeCloseTo(15);
    expect(heightAt(1.25, d('smooth'))).toBeCloseTo(10 + 20 * (0.25 * 0.25 * (3 - 0.5)));
    expect(heightAt(1.25, d('step'))).toBe(10);
    expect(heightAt(1.75, d('step'))).toBe(30);
    expect(heightAt(1.5, d('step'))).toBeCloseTo(20);
    expect(heightAt(0.5, d('step'))).toBe(10);
    expect(heightAt(8.5, d('step'))).toBe(10); // wraps
  });

  it('slope walls interpolate along the wall', () => {
    const d = derive(make({ walls: { ...flat(20), front: { mode: 'slope', start: 20, end: 60 } } }));
    expect(heightAt(0.5, d)).toBeCloseTo(40);
  });

  it('adjacent auto walls fall back with a warning', () => {
    const d = derive(make({ walls: { front: { mode: 'flat', height: 30 }, right: { mode: 'auto' }, back: { mode: 'auto' }, left: { mode: 'flat', height: 50 } } }));
    expect(d.warnings.some((w) => w.id.startsWith('auto-'))).toBe(true);
  });
});

describe('dividers (phase 3)', () => {
  const div = (over: Partial<BoxParams['dividers']> = {}): BoxParams['dividers'] => ({ ...DEFAULT_PARAMS.dividers, ...over });
  const sharp = { cornerRadius: 0, bottomChamfer: 0, wallThickness: 2, floorThickness: 2, width: 100, depth: 60 } as const;

  it('one X divider adds the analytic volume and stays one fused solid', () => {
    const base = buildBox(m, make({ ...sharp, walls: flat(40) }));
    const withD = buildBox(m, make({ ...sharp, walls: flat(40), dividers: div({ x: { mode: 'count', count: 1 }, thickness: 2, heightMode: 'fixed', heightValue: 30 }) }));
    // cavity depth 56, divider 2 thick, from floor top (2) to 30
    expect(withD.stats.volume - base.stats.volume).toBeCloseTo(56 * 2 * 28, 0);
    expect(withD.stats.genus).toBe(0);
  });

  it('follow mode on a scoop box tops the divider at the wall line', () => {
    const p = make({
      ...sharp,
      walls: { front: { mode: 'flat', height: 30 }, right: { mode: 'auto' }, back: { mode: 'flat', height: 90 }, left: { mode: 'auto' } },
      dividers: div({ x: { mode: 'count', count: 1 }, thickness: 2 }),
    });
    const d = derive(p);
    const r = buildBox(m, p);
    expect(r.stats.genus).toBe(0);
    // X divider at x=0 runs front(30)→back(90); a Y divider would sit at the mean of the sloped sides.
    const noDiv = buildBox(m, { ...p, dividers: DEFAULT_PARAMS.dividers });
    const avgTop = (30 + 90) / 2;
    expect(r.stats.volume - noDiv.stats.volume).toBeCloseTo(56 * 2 * (avgTop - d.floor), -1);
  });

  it('3×2 grid with follow heights in a sloped rounded box is manifold', () => {
    for (const t of ['linear', 'smooth', 'step'] as const) {
      const r = buildBox(
        m,
        make({
          walls: { front: { mode: 'flat', height: 30 }, right: { mode: 'auto' }, back: { mode: 'flat', height: 80 }, left: { mode: 'auto' } },
          cornerTransition: t,
          dividers: div({ x: { mode: 'count', count: 2 }, y: { mode: 'count', count: 1 } }),
        }),
      );
      expect(r.stats.genus, t).toBe(0);
    }
  });

  it.each(['follow', 'fixed', 'percent'] as const)('%s height mode with dividers near rounded corners is manifold', (heightMode) => {
    const r = buildBox(
      m,
      make({
        cornerRadius: 15,
        dividers: div({ heightMode, heightValue: 60, x: { mode: 'positions', positions: [3, 50, 109] }, y: { mode: 'positions', positions: [2, 40] } }),
      }),
    );
    expect(r.stats.genus).toBe(0);
  });

  it('dividers too close are merged with a warning; out-of-range ones clamp', () => {
    const d = derive(make({ dividers: div({ x: { mode: 'positions', positions: [50, 50.5, 5000] } }) }));
    expect(d.warnings.some((w) => w.id === 'div-X-merge')).toBe(true);
    expect(d.dividers.xs.length).toBe(2);
    expect(Math.max(...d.dividers.xs)).toBeLessThan(d.innerW / 2);
  });

  it('contact points land on the right walls', () => {
    const fp = { halfW: 50, halfD: 30, radius: 10, arcSegments: 8 };
    expect(pAtX(0, fp, false)).toBeCloseTo(0.5);
    expect(pAtX(0, fp, true)).toBeCloseTo(4.5);
    expect(pAtY(0, fp, false)).toBeCloseTo(2.5);
    expect(pAtY(0, fp, true)).toBeCloseTo(6.5);
    expect(pAtX(45, fp, false)).toBeGreaterThan(1);
    expect(pAtX(45, fp, false)).toBeLessThan(2);
    expect(pAtX(-45, fp, true)).toBeGreaterThan(5);
    expect(pAtX(-45, fp, true)).toBeLessThan(6);
    expect(pAtY(-25, fp, true)).toBeGreaterThan(7);
    expect(pAtY(25, fp, false)).toBeGreaterThan(3);
    expect(pAtY(25, fp, false)).toBeLessThan(4);
  });

  it('leaving out a piece removes exactly that stretch of divider', () => {
    const grid = div({ x: { mode: 'count', count: 1 }, y: { mode: 'count', count: 1 }, thickness: 2, heightMode: 'fixed', heightValue: 30 });
    const full = buildBox(m, make({ ...sharp, walls: flat(40), dividers: grid }));
    const part = buildBox(m, make({ ...sharp, walls: flat(40), dividers: { ...grid, removed: [['x', 0, 1]] } }));
    expect(part.stats.genus).toBe(0);
    // X divider at x = 0, back piece from the Y divider's back face (y = 1) to the back wall (y = 28); floor top at 2.
    expect(full.stats.volume - part.stats.volume).toBeCloseTo(27 * 2 * 28, 0);
    // Removing every piece is the same as having no divider on that axis.
    const gone = buildBox(m, make({ ...sharp, walls: flat(40), dividers: { ...grid, removed: [['x', 0, 0], ['x', 0, 1]] } }));
    const onlyY = buildBox(m, make({ ...sharp, walls: flat(40), dividers: { ...grid, x: { mode: 'count', count: 0 } } }));
    expect(gone.stats.volume).toBeCloseTo(onlyY.stats.volume, 1);
  });

  it('partial dividers keep the full divider’s top line in follow mode', () => {
    const p = make({
      ...sharp,
      walls: { front: { mode: 'flat', height: 30 }, right: { mode: 'auto' }, back: { mode: 'flat', height: 90 }, left: { mode: 'auto' } },
      dividers: div({ x: { mode: 'count', count: 1 }, y: { mode: 'count', count: 1 }, thickness: 2, removed: [['x', 0, 0]] }),
    });
    const r = buildBox(m, p);
    expect(r.stats.genus).toBe(0);
    const box = m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: r.positions, triVerts: r.indices }));
    const col = m.Manifold.cube([0.05, 0.05, 1000]).translate([-0.025, 14 - 0.025, -1]);
    const top = m.Manifold.intersection(box, col).boundingBox().max[2];
    // Top line runs from 30 (front inner face, y = −28) to 90 (back, y = 28); at y = 14 that is 75.
    expect(top).toBeCloseTo(75, 0);
    const front = m.Manifold.intersection(box, m.Manifold.cube([0.05, 0.05, 1000]).translate([-0.025, -14 - 0.025, -1]));
    expect(front.boundingBox().max[2]).toBeLessThan(10); // front piece removed: only floor there
  });

  it('L-joints, T-joints and free-standing ends stay one solid', () => {
    for (const removed of [
      [['x', 0, 1], ['y', 0, 0]], // L corner in the middle
      [['x', 0, 1]], // T into the Y divider
      [['x', 0, 1], ['y', 0, 0], ['y', 0, 1]], // X front piece stands alone, ends mid-box
      [['x', 0, 0], ['x', 1, 2], ['y', 0, 1], ['y', 1, 0], ['y', 1, 2]],
    ] as BoxParams['dividers']['removed'][]) {
      const r = buildBox(m, make({ dividers: div({ x: { mode: 'count', count: 2 }, y: { mode: 'count', count: 2 }, removed }) }));
      expect(r.stats.genus, JSON.stringify(removed)).toBe(0);
    }
  });

  it('random dividers on random boxes stay manifold', () => {
    let seed = 99;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const range = (a: number, b: number) => a + (b - a) * rnd();
    for (let i = 0; i < 60; i++) {
      const p = make({
        width: range(30, 200),
        depth: range(30, 200),
        wallThickness: range(0.8, 4),
        cornerRadius: range(0, 30),
        walls: { front: { mode: 'flat', height: range(10, 100) }, right: { mode: 'auto' }, back: { mode: 'flat', height: range(10, 100) }, left: { mode: 'auto' } },
        cornerTransition: (['linear', 'smooth', 'step'] as const)[Math.floor(rnd() * 3)],
        dividers: div({
          x: rnd() < 0.5 ? { mode: 'count', count: Math.floor(range(0, 4)) } : { mode: 'positions', positions: [range(0, 200), range(0, 200)] },
          y: { mode: 'count', count: Math.floor(range(0, 3)) },
          heightMode: (['follow', 'fixed', 'percent'] as const)[Math.floor(rnd() * 3)],
          heightValue: range(10, 100),
          thickness: range(0.6, 3),
          followOffset: range(0, 5),
          // Leave out random pieces (indices past the grid are ignored).
          removed: Array.from({ length: 16 }, (_, k) => [rnd() < 0.5 ? 'x' : 'y', k % 4, Math.floor(k / 4)] as const)
            .filter(() => rnd() < 0.35)
            .map(([a, i, c]) => [a, i, c] as ['x' | 'y', number, number]),
        }),
      });
      const r = buildBox(m, p, rnd() < 0.5 ? 'preview' : 'full');
      expect(r.stats.genus, JSON.stringify(p)).toBe(0);
    }
  });
});

describe('rim styles (phase 4)', () => {
  const rimOf = (style: BoxParams['rim']['style'], size = 1): BoxParams['rim'] => ({ style, size, clearance: 0.2 });

  it.each(['flat', 'rounded', 'chamfer', 'bead', 'lip'] as const)('%s rim is manifold on sloped, rounded and sharp boxes', (style) => {
    for (const cornerRadius of [0, 3, 12]) {
      for (const pr of heightPresets(60)) {
        for (const size of [0.4, 1, 3, 6]) {
          const r = buildBox(m, make({ cornerRadius, walls: pr.walls, rim: rimOf(style, size), dividers: { ...DEFAULT_PARAMS.dividers, x: { mode: 'count', count: 1 } } }));
          expect(r.stats.genus, `${style}/${pr.id}/r${cornerRadius}/s${size}`).toBe(0);
        }
      }
    }
  });

  it('rounded and chamfer rims keep outer dimensions and remove a little material', () => {
    const base = { cornerRadius: 0, bottomChamfer: 0, wallThickness: 2, walls: flat(40) } as const;
    const flatR = buildBox(m, make({ ...base, rim: rimOf('flat') }));
    for (const style of ['rounded', 'chamfer'] as const) {
      const r = buildBox(m, make({ ...base, rim: rimOf(style, 1) }));
      expect(r.stats.outer.h).toBeCloseTo(40, 3);
      expect(r.stats.outer.w).toBeCloseTo(120, 3);
      expect(r.stats.volume).toBeLessThan(flatR.stats.volume);
    }
    // chamfer removes 2 × (½·1·1) mm² of section along the perimeter
    const ch = buildBox(m, make({ ...base, rim: rimOf('chamfer', 1) }));
    expect(flatR.stats.volume - ch.stats.volume).toBeCloseTo(1 * (2 * (118 + 78)) * 1 - 0, -1);
  });

  it('bead overhangs both faces and reaches the wall height', () => {
    const r = buildBox(m, make({ cornerRadius: 4, wallThickness: 1.6, walls: flat(40), rim: rimOf('bead', 4) }));
    expect(r.stats.outer.h).toBeCloseTo(40, 3);
    expect(r.stats.outer.w).toBeCloseTo(120 + 2 * (2 - 0.8), 2);
  });

  it('oversized rim sizes are clamped with a warning', () => {
    const d = derive(make({ rim: rimOf('rounded', 20) }));
    expect(d.rim.size).toBeLessThanOrEqual(d.wall / 2 + 1e-9);
    expect(d.warnings.some((w) => w.id === 'rim-clamped')).toBe(true);
  });

  it('random rims on random boxes stay manifold', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const range = (a: number, b: number) => a + (b - a) * rnd();
    for (let i = 0; i < 80; i++) {
      const p = make({
        width: range(8, 200),
        depth: range(8, 200),
        wallThickness: range(0.4, 5),
        cornerRadius: range(0, 40),
        bottomChamfer: range(0, 2),
        walls: { front: { mode: 'flat', height: range(3, 100) }, right: { mode: 'auto' }, back: { mode: 'flat', height: range(3, 100) }, left: { mode: 'auto' } },
        cornerTransition: (['linear', 'smooth', 'step'] as const)[Math.floor(rnd() * 3)],
        rim: { style: (['flat', 'rounded', 'chamfer', 'bead', 'lip'] as const)[Math.floor(rnd() * 5)], size: range(0.2, 12), clearance: range(0, 0.6) },
        dividers: { ...DEFAULT_PARAMS.dividers, x: { mode: 'count', count: Math.floor(range(0, 3)) } },
      });
      const r = buildBox(m, p, rnd() < 0.5 ? 'preview' : 'full');
      expect(r.stats.genus, JSON.stringify(p)).toBe(0);
    }
  });
});

describe('derive', () => {
  it('auto walls slope between neighbours', () => {
    const d = derive(
      make({
        walls: { front: { mode: 'flat', height: 30 }, right: { mode: 'auto' }, back: { mode: 'flat', height: 90 }, left: { mode: 'auto' } },
      }),
    );
    expect(d.wallEnds[1]).toEqual({ start: 30, end: 90 });
    expect(d.wallEnds[3]).toEqual({ start: 90, end: 30 });
  });

  it('warns instead of throwing on oversized radius', () => {
    const d = derive(make({ cornerRadius: 400 }));
    expect(d.warnings.some((w) => w.id === 'radius-clamped')).toBe(true);
  });
});

describe('encodeStl', () => {
  it('writes a binary STL of the right length', () => {
    const r = buildBox(m, DEFAULT_PARAMS);
    const buf = encodeStl(r.positions, r.indices);
    const tris = r.indices.length / 3;
    expect(buf.byteLength).toBe(84 + 50 * tris);
    expect(new DataView(buf).getUint32(80, true)).toBe(tris);
  });
});

describe('3MF export and share URLs (phase 4)', () => {
  it('3MF package has the required parts and one triangle per index triple', async () => {
    const { unzipSync, strFromU8 } = await import('fflate');
    const { encodeThreeMf } = await import('../../src/export/threemf');
    const r = buildBox(m, DEFAULT_PARAMS);
    const files = unzipSync(encodeThreeMf(r.positions, r.indices, { title: 'T', place: { x: 128, y: 128 } }));
    expect(Object.keys(files).sort()).toEqual(['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels']);
    const xml = strFromU8(files['3D/3dmodel.model']);
    expect(xml).toContain('unit="millimeter"');
    expect((xml.match(/<vertex /g) ?? []).length).toBe(r.positions.length / 3);
    expect((xml.match(/<triangle /g) ?? []).length).toBe(r.indices.length / 3);
    expect(xml).toContain('transform="1 0 0 0 1 0 0 0 1 128 128 0"');
    expect(xml.trim().endsWith('</model>')).toBe(true);
  });

  it('share string round-trips params, and garbage decodes to null', async () => {
    const { encodeParams, decodeParams, paramsFromHash } = await import('../../src/model/urlState');
    const p = make({ width: 77, rim: { style: 'bead', size: 3, clearance: 0.2 }, dividers: { ...DEFAULT_PARAMS.dividers, x: { mode: 'positions', positions: [10, 20] } } });
    expect(decodeParams(encodeParams(p))).toEqual(p);
    expect(paramsFromHash(`#p=${encodeParams(p)}`)).toEqual(p);
    expect(decodeParams('%%%')).toBeNull();
    expect(paramsFromHash('#nothing')).toBeNull();
  });

  it('old saved params without newer sections get defaults', async () => {
    const { parseParams } = await import('../../src/model/schema');
    const old = { version: 1, width: 90 };
    const p = parseParams(old);
    expect(p.width).toBe(90);
    expect(p.rim.style).toBe('flat');
    expect(p.dividers.x).toEqual({ mode: 'count', count: 0 });
  });
});

describe('stacking lip', () => {
  const stackBase = { width: 80, depth: 60, wallThickness: 2.4, floorThickness: 2, cornerRadius: 6, walls: flat(30) } as const;
  const lip = (clearance: number): BoxParams['rim'] => ({ style: 'lip', size: 1.5, clearance });

  const toManifold = (p: BoxParams) => {
    const r = buildBox(m, p);
    return m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: r.positions, triVerts: r.indices }));
  };

  it('is watertight and rises by the lip height above the wall line', () => {
    const r = buildBox(m, make({ ...stackBase, rim: lip(0.2) }));
    expect(r.stats.genus).toBe(0);
    expect(r.stats.outer.h).toBeCloseTo(30 + 1.5, 3);
  });

  it('a second identical box sits on the first with no interference', () => {
    const p = make({ ...stackBase, rim: lip(0.2) });
    const lower = toManifold(p);
    const upper = toManifold(p).translate([0, 0, 30]);
    const overlap = m.Manifold.intersection(lower, upper);
    expect(overlap.volume()).toBeLessThan(0.5);
    // The upper box really rests on the lower one: it overlaps if lowered by the lip height.
    const sunk = toManifold(p).translate([0, 0, 28.5]);
    expect(m.Manifold.intersection(lower, sunk).volume()).toBeGreaterThan(5);
    // Upper box is pinned sideways: shifting it 1 mm hits the tongue.
    const shifted = toManifold(p).translate([1, 0, 30]);
    expect(m.Manifold.intersection(lower, shifted).volume()).toBeGreaterThan(0.5);
  });

  it('clamps the lip to the floor thickness and warns about thin walls', () => {
    const d = derive(make({ ...stackBase, floorThickness: 1.5, wallThickness: 1.6, rim: { style: 'lip', size: 3, clearance: 0.3 } }));
    expect(d.rim.size).toBeLessThanOrEqual(1.1 + 1e-9);
    expect(d.warnings.some((w) => w.id === 'lip-thin-wall')).toBe(true);
    const thin = derive(make({ ...stackBase, floorThickness: 0.6, rim: lip(0.2) }));
    expect(thin.rim.style).toBe('flat');
  });

  describe('separate recess depth', () => {
    const rim = (size: number, recess?: number): BoxParams['rim'] => ({ style: 'lip', size, clearance: 0.2, recess });

    it('a recess equal to the lip builds the same box as leaving it unset', () => {
      const linked = buildBox(m, make({ ...stackBase, rim: rim(1.5) }));
      const same = buildBox(m, make({ ...stackBase, rim: rim(1.5, 1.5) }));
      expect(same.stats.volume).toBeCloseTo(linked.stats.volume, 6);
      expect(same.dims.lip).toEqual({ height: 1.5, recess: 1.5 });
    });

    it('a deeper recess: boxes still sit wall on wall, and the lip has room to spare', () => {
      const p = make({ ...stackBase, rim: rim(1, 1.5) });
      const r = buildBox(m, p);
      expect(r.stats.genus).toBe(0);
      expect(r.stats.outer.h).toBeCloseTo(30 + 1, 3);
      expect(r.warnings.map((w) => w.id)).not.toContain('lip-gap');
      const lower = toManifold(p);
      expect(m.Manifold.intersection(lower, toManifold(p).translate([0, 0, 30])).volume()).toBeLessThan(0.5);
      // Lowering it 0.3 mm runs the outer half of the walls into each other: it rests on the wall, not the lip.
      expect(m.Manifold.intersection(lower, toManifold(p).translate([0, 0, 29.7])).volume()).toBeGreaterThan(5);
      // Still pinned sideways by the lip.
      expect(m.Manifold.intersection(lower, toManifold(p).translate([1, 0, 30])).volume()).toBeGreaterThan(0.5);
    });

    it('a shallower recess: the upper box rests on the lip, leaving a gap, with a warning', () => {
      const p = make({ ...stackBase, rim: rim(1.5, 1) });
      const r = buildBox(m, p);
      expect(r.stats.genus).toBe(0);
      expect(r.warnings.map((w) => w.id)).toContain('lip-gap');
      const lower = toManifold(p);
      // Wall on wall would push the 1.5 mm lip into a 1 mm recess.
      expect(m.Manifold.intersection(lower, toManifold(p).translate([0, 0, 30])).volume()).toBeGreaterThan(5);
      // 0.5 mm higher it sits on the lip without interference.
      expect(m.Manifold.intersection(lower, toManifold(p).translate([0, 0, 30.5])).volume()).toBeLessThan(0.5);
    });

    it('with its own recess, only the recess is limited by the floor', () => {
      const d = derive(make({ ...stackBase, floorThickness: 1.5, rim: rim(3, 3) }));
      expect(d.rim.size).toBe(3);
      expect(d.rim.recess).toBeCloseTo(1.1, 9);
      const ids = d.warnings.map((w) => w.id);
      expect(ids).toContain('recess-clamped');
      expect(ids).toContain('lip-gap');
      expect(ids).not.toContain('rim-clamped');
    });

    it('a lid takes the lip height, not the recess depth', () => {
      const d = derive(make({ ...stackBase, rim: rim(2.5, 1.2), lid: { ...DEFAULT_PARAMS.lid, mode: 'friction', thickness: 2 } }));
      expect(d.lid.lip).toMatchObject({ height: 2.5 });
      expect(d.lid.thickness).toBeCloseTo(2.5 + 0.8, 9);
      const r = buildBox(m, make({ ...stackBase, rim: rim(2.5, 1.2), lid: { ...DEFAULT_PARAMS.lid, mode: 'friction', thickness: 2 } }));
      expect(r.stats.closedHeight).toBeCloseTo(30 + 2.5 + 0.8, 3);
    });
  });

  describe('recess only (lip disabled)', () => {
    const recessOnly = (recess = 1.5, clearance = 0.2): BoxParams['rim'] => ({ style: 'lip', size: 0, clearance, recess });
    const toM = (pos: Float32Array, idx: Uint32Array) => m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: pos, triVerts: idx }));
    const closedLid = (r: ReturnType<typeof buildBox>) => toM(r.lid!.positions, r.lid!.indices).rotate([180, 0, 0]).translate([-r.lid!.tx, r.lid!.ty, r.lid!.tz]);

    it('builds a flat-topped box with a bottom recess and stacks cleanly onto a lip box', () => {
      const lowerParams = make({ ...stackBase, rim: lip(0.2) });
      const upperParams = make({ ...stackBase, rim: recessOnly(1.5) });
      const r = buildBox(m, upperParams);
      expect(r.stats.genus).toBe(0);
      expect(r.stats.outer.h).toBeCloseTo(30, 3);
      expect(r.dims.lip).toEqual({ height: 0, recess: 1.5 });

      const lower = toManifold(lowerParams);
      const upper = toManifold(upperParams);
      expect(m.Manifold.intersection(lower, upper.translate([0, 0, 30])).volume()).toBeLessThan(0.5);
      // Lowering it 0.3 mm collides wall-on-wall; shifting 1 mm sideways hits the lower box's lip tongue.
      expect(m.Manifold.intersection(lower, upper.translate([0, 0, 29.7])).volume()).toBeGreaterThan(5);
      expect(m.Manifold.intersection(lower, upper.translate([1, 0, 30])).volume()).toBeGreaterThan(0.5);
    });

    it('omits top-lip warnings while still clamping recess, floor, and bottom chamfer', () => {
      const thinWall = derive(make({ ...stackBase, wallThickness: 1.6, floorThickness: 2, rim: recessOnly(1.5, 0.3) }));
      const thinIds = thinWall.warnings.map((w) => w.id);
      expect(thinIds).not.toContain('lip-gap');
      expect(thinIds).not.toContain('lip-thin-wall');
      expect(thinWall.rim).toMatchObject({ style: 'lip', size: 0, recess: 1.5 });

      const clamped = derive(make({ ...stackBase, floorThickness: 1.5, rim: recessOnly(3) }));
      expect(clamped.rim.recess).toBeCloseTo(1.1, 9);
      expect(clamped.warnings.map((w) => w.id)).toContain('recess-clamped');
      expect(clamped.warnings.map((w) => w.id)).not.toContain('lip-gap');

      const thinFloor = derive(make({ ...stackBase, floorThickness: 0.6, rim: recessOnly(1.5) }));
      expect(thinFloor.rim.style).toBe('flat');
      expect(thinFloor.warnings.map((w) => w.id)).toContain('lip-floor-thin');

      const chamfered = derive(make({ ...stackBase, bottomChamfer: 1.5, rim: recessOnly(1.5) }));
      expect(chamfered.chamfer).toBeLessThan(chamfered.wall / 2);
    });

    it('treats size 0 with unset recess as a plain flat rim', () => {
      const p = make({ ...stackBase, floorThickness: 0.6, rim: { style: 'lip', size: 0, clearance: 0.2 } });
      const d = derive(p);
      expect(d.rim).toEqual({ style: 'flat', size: 0, clearance: 0.2, recess: 0 });
      expect(d.warnings.map((w) => w.id)).not.toContain('lip-floor-thin');
      const r = buildBox(m, p);
      expect(r.stats.genus).toBe(0);
      expect(r.dims.lip).toBeNull();
    });

    it('supports friction and hinged lids using a locating rib instead of a lip groove', () => {
      const frictionParams = make({ ...stackBase, rim: recessOnly(1.5), lid: { ...DEFAULT_PARAMS.lid, mode: 'friction', thickness: 1.2 } });
      const d = derive(frictionParams);
      expect(d.lid.lip).toBeNull();
      expect(d.lid.ribH).toBeGreaterThan(0);
      expect(d.warnings.map((w) => w.id)).not.toContain('lid-thick');

      const fr = buildBox(m, frictionParams);
      const frBox = toM(fr.positions, fr.indices);
      const frLid = closedLid(fr);
      expect(frLid.decompose().length).toBe(1);
      expect(m.Manifold.intersection(frBox, frLid).volume()).toBeLessThan(0.5);
      expect(m.Manifold.intersection(frBox, frLid.translate([1, 0, 0])).volume()).toBeGreaterThan(0.3);

      const hingedParams = make({ ...stackBase, rim: recessOnly(1.5), lid: { ...DEFAULT_PARAMS.lid, mode: 'hinged', thickness: 1.2 } });
      const hr = buildBox(m, hingedParams);
      expect(hr.lid!.hinge).not.toBeNull();
      const h = hr.lid!.hinge!;
      const hBox = toM(hr.positions, hr.indices);
      const hLid = closedLid(hr);
      expect(hBox.decompose().length).toBe(1);
      expect(hLid.decompose().length).toBe(1);
      expect(m.Manifold.intersection(hBox, hLid).volume()).toBeLessThan(0.5);
      for (const deg of [5, 45, 90, 170]) {
        const open = hLid.translate([0, -h.y, -h.z]).rotate([-deg, 0, 0]).translate([0, h.y, h.z]);
        expect(m.Manifold.intersection(hBox, open).volume(), `${deg}°`).toBeLessThan(0.5);
      }
    });
  });
});

describe('design presets', () => {
  it('every design preset parses and builds a watertight box within the bed', async () => {
    const { DESIGN_PRESETS } = await import('../../src/model/presets');
    const { parseParams } = await import('../../src/model/schema');
    for (const pr of DESIGN_PRESETS) {
      const p = parseParams({ ...DEFAULT_PARAMS, ...pr.params });
      const r = buildBox(m, p);
      // Hinge knuckles have pin holes through them, so a hinged box is not a topological cup; it must still be one piece.
      if (p.lid.mode === 'hinged') {
        const mf = m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: r.positions, triVerts: r.indices }));
        expect(mf.decompose().length, pr.id).toBe(1);
        expect(r.lid, pr.id).not.toBeNull();
      } else {
        expect(r.stats.genus, pr.id).toBe(0);
      }
      expect(r.warnings.filter((w) => w.id.startsWith('bed-')), pr.id).toEqual([]);
    }
  });

  it('warns when the box exceeds the printer bed', () => {
    const d = derive(make({ width: 300, depth: 300, printer: { bedX: 220, bedY: 220, bedZ: 250 } }));
    expect(d.warnings.some((w) => w.id === 'bed-size')).toBe(true);
  });
});

describe('lids and hinges', () => {
  const base = { width: 100, depth: 70, wallThickness: 2.4, floorThickness: 2, cornerRadius: 6, walls: flat(40) } as const;
  const hinged = (over: Partial<BoxParams['lid']> = {}): BoxParams['lid'] => ({ ...DEFAULT_PARAMS.lid, mode: 'hinged', ...over });
  const toM = (pos: Float32Array, idx: Uint32Array) => m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: pos, triVerts: idx }));

  /** The lid mesh mapped back to its closed pose on the box. */
  const closedLid = (r: ReturnType<typeof buildBox>) => {
    const lid = r.lid!;
    return toM(lid.positions, lid.indices).rotate([180, 0, 0]).translate([0, lid.ty, lid.tz]);
  };

  it('no lid by default', () => {
    expect(buildBox(m, make({ ...base })).lid).toBeNull();
  });

  it('friction lid: one solid, sits on the rim and its rib clears the cavity', () => {
    const p = make({ ...base, lid: { ...DEFAULT_PARAMS.lid, mode: 'friction' } });
    const r = buildBox(m, p);
    const box = toM(r.positions, r.indices);
    const lid = closedLid(r);
    expect(lid.decompose().length).toBe(1);
    expect(m.Manifold.intersection(box, lid).volume()).toBeLessThan(0.5);
    // Lowering it 1 mm must collide with the rim: it really rests on the wall tops.
    expect(m.Manifold.intersection(box, lid.translate([0, 0, -1])).volume()).toBeGreaterThan(20);
    // Shifting 1 mm sideways must hit the rib (the rib locates the lid).
    expect(m.Manifold.intersection(box, lid.translate([1, 0, 0])).volume()).toBeGreaterThan(0.3);
    expect(r.lid!.hinge).toBeNull();
  });

  it('hinged lid: box and lid are each one solid and do not interfere', () => {
    const r = buildBox(m, make({ ...base, lid: hinged() }));
    expect(r.lid!.hinge).not.toBeNull();
    const box = toM(r.positions, r.indices);
    const lid = closedLid(r);
    expect(box.decompose().length).toBe(1);
    expect(lid.decompose().length).toBe(1);
    expect(m.Manifold.intersection(box, lid).volume()).toBeLessThan(0.5);
  });

  it('the pin hole lines up through every knuckle (a straight filament fits)', () => {
    const r = buildBox(m, make({ ...base, lid: hinged() }));
    const h = r.lid!.hinge!;
    const box = toM(r.positions, r.indices);
    const lid = closedLid(r);
    // 1.75 mm filament, stopping short of the closed end.
    const len = 100 * 0.6 - 2;
    const pin = m.Manifold.cylinder(len, 1.75 / 2, 1.75 / 2, 32).rotate([0, 90, 0]).translate([-30, h.y, h.z]);
    expect(m.Manifold.intersection(pin, box).volume()).toBeLessThan(0.01);
    expect(m.Manifold.intersection(pin, lid).volume()).toBeLessThan(0.01);
    // …but a fatter 3 mm rod must collide, so the test is not vacuous.
    const fat = m.Manifold.cylinder(len, 1.5, 1.5, 32).rotate([0, 90, 0]).translate([-30, h.y, h.z]);
    expect(m.Manifold.intersection(fat, box).volume() + m.Manifold.intersection(fat, lid).volume()).toBeGreaterThan(1);
  });

  it('the lid swings open to 170° without hitting the box', () => {
    const r = buildBox(m, make({ ...base, lid: hinged() }));
    const h = r.lid!.hinge!;
    const box = toM(r.positions, r.indices);
    const lid = closedLid(r);
    for (const deg of [10, 30, 60, 90, 120, 150, 170]) {
      // Rotating about the +X axis by −deg lifts the front of the lid.
      const open = lid.translate([0, -h.y, -h.z]).rotate([-deg, 0, 0]).translate([0, h.y, h.z]);
      expect(m.Manifold.intersection(box, open).volume(), `${deg}°`).toBeLessThan(0.5);
    }
  });

  it('3MF holds the box and the lid as two objects with two build items', async () => {
    const { unzipSync, strFromU8 } = await import('fflate');
    const { encodeThreeMfObjects } = await import('../../src/export/threemf');
    const r = buildBox(m, make({ ...base, lid: hinged() }));
    const files = unzipSync(encodeThreeMfObjects([
      { name: 'box', positions: r.positions, indices: r.indices },
      { name: 'lid', positions: r.lid!.positions, indices: r.lid!.indices },
    ]));
    const xml = strFromU8(files['3D/3dmodel.model']);
    expect((xml.match(/<object /g) ?? []).length).toBe(2);
    expect((xml.match(/<item /g) ?? []).length).toBe(2);
    expect((xml.match(/<triangle /g) ?? []).length).toBe((r.indices.length + r.lid!.indices.length) / 3);
  });

  it('lid is laid out upside down beside the box', () => {
    const r = buildBox(m, make({ ...base, lid: hinged() }));
    const pos = r.lid!.positions;
    let minZ = Infinity;
    let minY = Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      minZ = Math.min(minZ, pos[i + 2]);
      minY = Math.min(minY, pos[i + 1]);
    }
    expect(minZ).toBeCloseTo(0, 3);
    expect(minY).toBeGreaterThan(r.stats.outer.d / 2 + 5);
  });

  it.each([
    ['uneven walls', { walls: { front: { mode: 'flat', height: 30 }, right: { mode: 'auto' }, back: { mode: 'flat', height: 60 }, left: { mode: 'auto' } } }],
    ['bead rim', { rim: { style: 'bead', size: 4, clearance: 0.2 } }],
  ] as const)('lid is refused with a warning for %s', (_n, over) => {
    const r = buildBox(m, make({ ...base, ...(over as Partial<BoxParams>), lid: hinged() }));
    expect(r.lid).toBeNull();
    expect(r.warnings.some((w) => w.id === 'lid-unsupported')).toBe(true);
  });

  it('falls back to a friction lid when the back wall is too short for a hinge', () => {
    const r = buildBox(m, make({ ...base, width: 30, depth: 30, cornerRadius: 12, lid: hinged() }));
    expect(r.lid).not.toBeNull();
    expect(r.lid!.hinge).toBeNull();
    expect(r.warnings.some((w) => w.id === 'hinge-short')).toBe(true);
  });

  it('random lids on random boxes build without kernel errors', () => {
    let seed = 5;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const range = (a: number, b: number) => a + (b - a) * rnd();
    for (let i = 0; i < 60; i++) {
      const p = make({
        width: range(20, 200),
        depth: range(20, 200),
        wallThickness: range(1.2, 4),
        floorThickness: range(0.8, 4),
        cornerRadius: range(0, 30),
        walls: flat(range(8, 90)),
        rim: { style: (['flat', 'rounded', 'chamfer', 'lip'] as const)[Math.floor(rnd() * 4)], size: range(0.2, 1.5), clearance: 0.2 },
        lid: { ...DEFAULT_PARAMS.lid, mode: rnd() < 0.5 ? 'friction' : 'hinged', thickness: range(1, 4), knuckles: [3, 4, 5, 7][Math.floor(rnd() * 4)] },
      });
      const r = buildBox(m, p, rnd() < 0.5 ? 'preview' : 'full');
      expect(r.lid, JSON.stringify(p)).not.toBeNull();
      expect(r.lid!.volume).toBeGreaterThan(0);
    }
  });
});

describe('lid latches', () => {
  const base = { width: 100, depth: 70, wallThickness: 2, floorThickness: 2, cornerRadius: 6, walls: flat(40), rim: { style: 'rounded', size: 0.8, clearance: 0.2 } } as const;
  const latched = (mode: 'one' | 'two', over: Partial<BoxParams['lid']['latch']> = {}, lidMode: 'friction' | 'hinged' = 'hinged'): BoxParams['lid'] => ({
    ...DEFAULT_PARAMS.lid,
    mode: lidMode,
    latch: { ...DEFAULT_PARAMS.lid.latch, mode, ...over },
  });
  const toM = (pos: Float32Array, idx: Uint32Array) => m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: pos, triVerts: idx }));
  const closed = (r: ReturnType<typeof buildBox>) => toM(r.lid!.positions, r.lid!.indices).rotate([180, 0, 0]).translate([0, r.lid!.ty, r.lid!.tz]);

  it('adds a ridge to the box and an arm to the lid, without interference', () => {
    const plain = buildBox(m, make({ ...base, lid: { ...DEFAULT_PARAMS.lid, mode: 'hinged' } }));
    const r = buildBox(m, make({ ...base, lid: latched('one') }));
    expect(r.stats.volume).toBeGreaterThan(plain.stats.volume);
    expect(r.lid!.volume).toBeGreaterThan(plain.lid!.volume);
    const box = toM(r.positions, r.indices);
    expect(m.Manifold.intersection(box, closed(r)).volume()).toBeLessThan(0.5);
    expect(closed(r).decompose().length).toBe(1);
  });

  it('the hook sits under the ridge: lifting the closed lid straight up collides', () => {
    const r = buildBox(m, make({ ...base, lid: latched('one') }));
    const box = toM(r.positions, r.indices);
    const lid = closed(r);
    expect(m.Manifold.intersection(box, lid.translate([0, 0, 0.5])).volume()).toBeGreaterThan(0.2);
    // Without the latch a straight lift is free.
    const plain = buildBox(m, make({ ...base, lid: { ...DEFAULT_PARAMS.lid, mode: 'friction' } }));
    expect(m.Manifold.intersection(toM(plain.positions, plain.indices), closed(plain).translate([0, 0, 0.5])).volume()).toBeLessThan(0.5);
  });

  it('two latches sit symmetrically either side of the middle', () => {
    const r = buildBox(m, make({ ...base, lid: latched('two', { offset: 25 }) }));
    const box = toM(r.positions, r.indices);
    const lid = closed(r);
    const lifted = lid.translate([0, 0, 0.5]);
    const probe = (x: number) =>
      m.Manifold.intersection(m.Manifold.intersection(box, lifted), m.Manifold.cube([8, 200, 200], true).translate([x, 0, 20])).volume();
    expect(probe(25)).toBeGreaterThan(0.05);
    expect(probe(-25)).toBeGreaterThan(0.05);
    expect(probe(0)).toBeLessThan(0.01);
  });

  it('works on friction lids and on stackable boxes', () => {
    const f = buildBox(m, make({ ...base, lid: latched('one', {}, 'friction') }));
    expect(f.lid).not.toBeNull();
    expect(f.warnings.filter((w) => w.id.startsWith('latch')).length).toBe(0);
    const s = buildBox(m, make({ ...base, rim: { style: 'lip', size: 1.5, clearance: 0.2 }, lid: latched('two') }));
    expect(s.lid).not.toBeNull();
    expect(toM(s.positions, s.indices).decompose().length).toBe(1);
  });

  it('is dropped with a warning when the box is too short or too narrow', () => {
    const short = buildBox(m, make({ ...base, walls: flat(8), lid: latched('one') }));
    expect(short.warnings.some((w) => w.id === 'latch-short')).toBe(true);
    const narrow = buildBox(m, make({ ...base, width: 20, cornerRadius: 8, lid: latched('one') }));
    expect(narrow.warnings.some((w) => w.id.startsWith('latch'))).toBe(true);
  });

  it('random latched lids build without kernel errors', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const range = (a: number, b: number) => a + (b - a) * rnd();
    for (let i = 0; i < 40; i++) {
      const p = make({
        width: range(30, 200), depth: range(30, 160), wallThickness: range(1.2, 3), floorThickness: range(1, 3),
        cornerRadius: range(0, 20), walls: flat(range(12, 80)),
        rim: { style: (['flat', 'rounded', 'chamfer', 'lip'] as const)[Math.floor(rnd() * 4)], size: range(0.3, 1.5), clearance: 0.2 },
        lid: latched(rnd() < 0.5 ? 'one' : 'two', { width: range(6, 30), offset: range(10, 80), armLength: range(5, 25) }, rnd() < 0.5 ? 'friction' : 'hinged'),
      });
      const r = buildBox(m, p, 'full');
      expect(r.lid, JSON.stringify(p)).not.toBeNull();
    }
  });
});

describe('lid magnets', () => {
  const base = { width: 100, depth: 70, wallThickness: 2, floorThickness: 2, cornerRadius: 6, walls: flat(40), rim: { style: 'rounded', size: 0.8, clearance: 0.2 } } as const;
  const mag = (mode: 'one' | 'two', over: Partial<BoxParams['lid']['magnet']> = {}, lidMode: 'friction' | 'hinged' = 'hinged'): BoxParams['lid'] => ({
    ...DEFAULT_PARAMS.lid,
    mode: lidMode,
    magnet: { ...DEFAULT_PARAMS.lid.magnet, mode, ...over },
  });
  const toM = (pos: Float32Array, idx: Uint32Array) => m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: pos, triVerts: idx }));
  const closed = (r: ReturnType<typeof buildBox>) => toM(r.lid!.positions, r.lid!.indices).rotate([180, 0, 0]).translate([0, r.lid!.ty, r.lid!.tz]);
  const disc = (x: number, y: number, z: number, h: number) => m.Manifold.cylinder(h, 3, 3, 48).translate([x, y, z]);

  it('adds a wedge with a pocket to the box and a pocket to the lid; they line up', () => {
    const plain = buildBox(m, make({ ...base, lid: { ...DEFAULT_PARAMS.lid, mode: 'hinged' } }));
    const r = buildBox(m, make({ ...base, lid: mag('one') }));
    const box = toM(r.positions, r.indices);
    expect(r.stats.volume).toBeGreaterThan(plain.stats.volume);
    const lid = closed(r);
    const h = 40;
    const y = -35 + 2 + (6.2 + 3.2) / 2;
    // A 6 x 2 mm magnet fits in each pocket without touching any material…
    expect(m.Manifold.intersection(box, disc(0, y, h - 2, 2)).volume()).toBeLessThan(0.01);
    expect(m.Manifold.intersection(lid, disc(0, y, h, 2)).volume()).toBeLessThan(0.01);
    // …and each pocket is surrounded by material, so the test is not vacuous.
    expect(m.Manifold.intersection(box, m.Manifold.cylinder(2, 5, 5, 48).translate([0, y, h - 2])).volume()).toBeGreaterThan(5);
    expect(m.Manifold.intersection(lid, m.Manifold.cylinder(2, 5, 5, 48).translate([0, y, h])).volume()).toBeGreaterThan(5);
    expect(box.decompose().length).toBe(1);
    expect(m.Manifold.intersection(box, lid).volume()).toBeLessThan(0.5);
  });

  it('raises the lid thickness to fit the pockets', () => {
    const r = buildBox(m, make({ ...base, lid: mag('one', {}, 'friction') }));
    expect(r.warnings.some((w) => w.id === 'magnet-thick')).toBe(true);
  });

  it('two magnets sit either side of the middle', () => {
    const r = buildBox(m, make({ ...base, lid: mag('two', { offset: 25 }) }));
    const box = toM(r.positions, r.indices);
    const y = -35 + 2 + (6.2 + 3.2) / 2;
    expect(m.Manifold.intersection(box, disc(25, y, 38, 2)).volume()).toBeLessThan(0.01);
    expect(m.Manifold.intersection(box, disc(-25, y, 38, 2)).volume()).toBeLessThan(0.01);
    expect(m.Manifold.intersection(box, m.Manifold.cylinder(2, 4, 4, 32).translate([0, y, 38])).volume()).toBeLessThan(0.01); // nothing in the middle pocket spot? wedge absent
  });

  it('lid swings open with magnets present and works alongside latches', () => {
    const p = make({ ...base, lid: { ...mag('two'), latch: { ...DEFAULT_PARAMS.lid.latch, mode: 'one' } } });
    const r = buildBox(m, p);
    const h = r.lid!.hinge!;
    const box = toM(r.positions, r.indices);
    const lid = closed(r);
    for (const deg of [10, 30, 90, 150]) {
      const open = lid.translate([0, -h.y, -h.z]).rotate([-deg, 0, 0]).translate([0, h.y, h.z]);
      expect(m.Manifold.intersection(box, open).volume(), `${deg}°`).toBeLessThan(0.5);
    }
  });

  it('is dropped with a warning when the box is too short or too narrow', () => {
    expect(buildBox(m, make({ ...base, walls: flat(12), lid: mag('one') })).warnings.some((w) => w.id === 'magnet-short')).toBe(true);
    expect(buildBox(m, make({ ...base, width: 20, cornerRadius: 8, lid: mag('one') })).warnings.some((w) => w.id.startsWith('magnet'))).toBe(true);
  });

  it('random magnet lids build without kernel errors', () => {
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const range = (a: number, b: number) => a + (b - a) * rnd();
    for (let i = 0; i < 40; i++) {
      const p = make({
        width: range(30, 200), depth: range(30, 160), wallThickness: range(1.2, 3), floorThickness: range(1, 3),
        cornerRadius: range(0, 20), walls: flat(range(12, 80)),
        rim: { style: (['flat', 'rounded', 'chamfer', 'lip'] as const)[Math.floor(rnd() * 4)], size: range(0.3, 1.5), clearance: 0.2 },
        lid: mag(rnd() < 0.5 ? 'one' : 'two', { diameter: range(4, 12), thickness: range(1, 4), offset: range(10, 80) }, rnd() < 0.5 ? 'friction' : 'hinged'),
      });
      expect(buildBox(m, p, 'full').lid, JSON.stringify(p)).not.toBeNull();
    }
  });
});

describe('lids on stacking-lip boxes', () => {
  const base = { width: 100, depth: 70, wallThickness: 2.4, floorThickness: 2, cornerRadius: 6, walls: flat(30), rim: { style: 'lip', size: 1.5, clearance: 0.2 } } as const;
  const toM = (pos: Float32Array, idx: Uint32Array) => m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: pos, triVerts: idx }));
  const closedLid = (r: ReturnType<typeof buildBox>) => toM(r.lid!.positions, r.lid!.indices).rotate([180, 0, 0]).translate([0, r.lid!.ty, r.lid!.tz]);

  it('friction lid: sits on the shoulder, tongue enters the groove, sideways shift is blocked', () => {
    const r = buildBox(m, make({ ...base, lid: { ...DEFAULT_PARAMS.lid, mode: 'friction' } }));
    expect(r.lid).not.toBeNull();
    expect(r.warnings.some((w) => w.id === 'lid-unsupported')).toBe(false);
    const box = toM(r.positions, r.indices);
    const lid = closedLid(r);
    expect(lid.decompose().length).toBe(1);
    expect(m.Manifold.intersection(box, lid).volume()).toBeLessThan(0.5);
    expect(m.Manifold.intersection(box, lid.translate([0, 0, -1])).volume()).toBeGreaterThan(5);
    expect(m.Manifold.intersection(box, lid.translate([1, 0, 0])).volume()).toBeGreaterThan(0.3);
  });

  it('thin lids are thickened to leave plate above the groove, with a warning', () => {
    const d = derive(make({ ...base, lid: { ...DEFAULT_PARAMS.lid, mode: 'friction', thickness: 1 } }));
    expect(d.lid.thickness).toBeGreaterThanOrEqual(1.5 + 0.8 - 1e-9);
    expect(d.warnings.some((w) => w.id === 'lid-thick')).toBe(true);
  });

  it('hinged lid: no interference closed, and it swings open to 170° clear of the tongue', () => {
    const r = buildBox(m, make({ ...base, lid: { ...DEFAULT_PARAMS.lid, mode: 'hinged' } }));
    expect(r.lid!.hinge).not.toBeNull();
    const h = r.lid!.hinge!;
    const box = toM(r.positions, r.indices);
    const lid = closedLid(r);
    expect(box.decompose().length).toBe(1);
    expect(lid.decompose().length).toBe(1);
    expect(m.Manifold.intersection(box, lid).volume()).toBeLessThan(0.5);
    for (const deg of [3, 6, 10, 20, 45, 90, 135, 170]) {
      const open = lid.translate([0, -h.y, -h.z]).rotate([-deg, 0, 0]).translate([0, h.y, h.z]);
      expect(m.Manifold.intersection(box, open).volume(), `${deg}°`).toBeLessThan(0.5);
    }
  });
});


// ---------------------------------------------------------------------------------------------
// Regression tests from the code review
// ---------------------------------------------------------------------------------------------
describe('review fixes', () => {
  const toM = (pos: Float32Array, idx: Uint32Array) => m.Manifold.ofMesh(new m.Mesh({ numProp: 3, vertProperties: pos, triVerts: idx }));
  const closedLid = (r: ReturnType<typeof buildBox>) => toM(r.lid!.positions, r.lid!.indices).rotate([180, 0, 0]).translate([-r.lid!.tx, r.lid!.ty, r.lid!.tz]);
  /** Highest point of the solid inside a thin vertical column at (x, y). */
  const topAt = (solid: ReturnType<typeof toM>, x: number, y: number) => {
    const col = m.Manifold.cube([0.05, 0.05, 1000]).translate([x - 0.025, y - 0.025, -1]);
    const hit = m.Manifold.intersection(solid, col);
    return hit.isEmpty() ? NaN : hit.boundingBox().max[2];
  };
  const lidBase = { width: 100, depth: 70, wallThickness: 2.4, floorThickness: 2, cornerRadius: 6, walls: flat(40) } as const;
  const fl = (height: number) => ({ mode: 'flat' as const, height });

  it('lids clear follow-height dividers (rib is slotted)', () => {
    const partial: BoxParams['dividers']['removed'] = [['x', 0, 1], ['y', 0, 0], ['x', 1, 0]];
    for (const mode of ['friction', 'hinged'] as const) {
      for (const removed of [[], partial]) {
        const p = make({
          ...lidBase,
          lid: { ...DEFAULT_PARAMS.lid, mode },
          dividers: { ...DEFAULT_PARAMS.dividers, x: { mode: 'count', count: 2 }, y: { mode: 'count', count: 1 }, removed },
        });
        const r = buildBox(m, p);
        const lid = closedLid(r);
        const label = `${mode} ${JSON.stringify(removed)}`;
        expect(lid.decompose().length, label).toBe(1);
        expect(m.Manifold.intersection(toM(r.positions, r.indices), lid).volume(), label).toBeLessThan(0.5);
      }
    }
  });

  it('keeps each wall at its own height with sharp or tiny corners', () => {
    for (const r of [0, 1, 1.5]) {
      const p = make({ width: 100, depth: 60, wallThickness: 2, cornerRadius: r, bottomChamfer: 0, rim: { style: 'flat', size: 1, clearance: 0.2 }, walls: { front: fl(30), right: fl(60), back: fl(60), left: fl(60) } });
      const res = buildBox(m, p);
      expect(res.stats.genus, `r=${r}`).toBe(0);
      const box = toM(res.positions, res.indices);
      expect(topAt(box, 0, -29.7), `front outer r=${r}`).toBeCloseTo(30, 1);
      expect(topAt(box, 0, -28.3), `front inner r=${r}`).toBeCloseTo(30, 1);
      expect(topAt(box, 49, 0), `right r=${r}`).toBeCloseTo(60, 1);
      expect(MIN_RADIUS).toBeGreaterThan(0);
    }
  });

  it('a big bottom chamfer cannot cut into the stacking-lip groove', () => {
    const p = make({ ...lidBase, bottomChamfer: 1.5, rim: { style: 'lip', size: 1.5, clearance: 0.2 } });
    const d = derive(p);
    expect(d.chamfer).toBeLessThan(d.wall / 2);
    const r = buildBox(m, p);
    const box = toM(r.positions, r.indices);
    expect(m.Manifold.intersection(box, box.translate([0, 0, 40])).volume()).toBeGreaterThanOrEqual(-1e-6);
    expect(m.Manifold.intersection(box, box.translate([0, 0, 40])).volume()).toBeLessThan(0.01);
  });

  it('divider height at a rounded corner is read on the inner wall face', () => {
    const p = make({
      width: 100, depth: 60, wallThickness: 4, cornerRadius: 20, bottomChamfer: 0, cornerTransition: 'linear',
      walls: { front: fl(20), right: fl(60), back: fl(60), left: fl(60) },
      dividers: { ...DEFAULT_PARAMS.dividers, x: { mode: 'positions', positions: [90] } },
    });
    const d = derive(p);
    const x = d.dividers.xs[0];
    const cx = 50 - 20, rin = 16;
    const pInner = 1 + (Math.PI / 2 - Math.acos(Math.min(1, (x - cx) / rin))) / (Math.PI / 2);
    const front = heightAt(pInner, d);
    const r = buildBox(m, p);
    const top = topAt(toM(r.positions, r.indices), x, 0);
    expect(top).toBeCloseTo((front + 60) / 2, 0);
  });

  it('hinge knuckles on the box have a 45° underside instead of a flat shelf', () => {
    const p = make({ ...lidBase, lid: { ...DEFAULT_PARAMS.lid, mode: 'hinged' } });
    const r = buildBox(m, p);
    const box = toM(r.positions, r.indices);
    const wall = 35; // outer back face (depth 70 / 2)
    // The middle knuckle belongs to the box (segments alternate lid, box, lid). Find where its underside sits at three distances from the wall.
    const bottoms = [0.8, 1.8, 2.8].map((o) => {
      const col = m.Manifold.cube([0.05, 0.05, 1000]).translate([-0.025, wall + o - 0.025, -1]);
      return m.Manifold.intersection(box, col).boundingBox().min[2];
    });
    // A 45° underside rises by about 1 mm per mm outward; a flat shelf would not rise at all.
    expect(bottoms[1] - bottoms[0]).toBeGreaterThan(0.85);
    expect(bottoms[1] - bottoms[0]).toBeLessThan(1.15);
    expect(bottoms[2] - bottoms[1]).toBeGreaterThan(0.85);
    expect(bottoms[2] - bottoms[1]).toBeLessThan(1.15);
  });

  it('puts the lid beside the box when behind it would not fit the bed, and warns when nothing fits', () => {
    const lid = { ...DEFAULT_PARAMS.lid, mode: 'friction' as const };
    const mid = buildBox(m, make({ width: 150, depth: 100, walls: flat(40), lid })); // 100+10+100 > 256, 150+10+150 > 256 too
    expect(mid.lid!.tx).toBe(0);
    expect(mid.warnings.some((w) => w.id === 'lid-bed')).toBe(false); // 150 wide, 210 deep fits behind
    const wide = buildBox(m, make({ width: 200, depth: 130, walls: flat(40), lid }));
    expect(wide.lid!.tx).toBe(0);
    expect(wide.warnings.some((w) => w.id === 'lid-bed')).toBe(true);
    const side = buildBox(m, make({ width: 100, depth: 150, walls: flat(40), lid, printer: { ...DEFAULT_PARAMS.printer, bedX: 300, bedY: 160 } }));
    expect(side.lid!.tx).toBeGreaterThan(0);
    expect(side.warnings.some((w) => w.id === 'lid-bed')).toBe(false);
    // mapping back to the closed pose still lands on the rim
    const closed = closedLid(side);
    expect(m.Manifold.intersection(toM(side.positions, side.indices), closed).volume()).toBeLessThan(0.5);
  });

  it('3MF placement centres the box and lid together on the bed', () => {
    const a = { positions: new Float32Array([0, 0, 0, 10, 20, 5]) };
    const b = { positions: new Float32Array([0, 30, 0, 10, 50, 5]) };
    const c = centreOnBed([a, b], { x: 200, y: 200 });
    expect(c.x).toBeCloseTo(95, 5);
    expect(c.y).toBeCloseTo(75, 5);
  });

  it('reports a box that is bigger than the bed once hinge and latches are counted', () => {
    const p = make({ width: 100, depth: 70, walls: flat(40), lid: { ...DEFAULT_PARAMS.lid, mode: 'hinged' }, printer: { ...DEFAULT_PARAMS.printer, bedX: 100, bedY: 74 } });
    expect(derive(p).warnings.some((w) => w.id === 'bed-size')).toBe(false);
    expect(buildBox(m, p).warnings.some((w) => w.id === 'bed-size')).toBe(true);
  });

  it('stats include the lid volume', () => {
    const r = buildBox(m, make({ ...lidBase, lid: { ...DEFAULT_PARAMS.lid, mode: 'friction' } }));
    expect(r.stats.lidVolume).toBeCloseTo(r.lid!.volume, 3);
    expect(r.stats.lidVolume).toBeGreaterThan(1000);
    expect(buildBox(m, make({ ...lidBase })).stats.lidVolume).toBe(0);
  });

  it('parseParams drops only the bad fields', () => {
    const p = parseParams({ width: 77, depth: 'wide', wallThickness: 99999, walls: { front: { mode: 'flat', height: 33 }, right: { mode: 'nope' } }, rim: { style: 'rounded', size: 1.5 } });
    expect(p.width).toBe(77);
    expect(p.depth).toBe(DEFAULT_PARAMS.depth);
    expect(p.wallThickness).toBe(DEFAULT_PARAMS.wallThickness);
    expect(p.rim.style).toBe('rounded');
    expect(p.rim.size).toBe(1.5);
    expect(parseParams(null)).toEqual(DEFAULT_PARAMS);
    expect(parseParams([1, 2])).toEqual(DEFAULT_PARAMS);
    expect(parseParams({ dividers: { x: { mode: 'positions', positions: [10, 'x', 30] } }, width: 80 }).width).toBe(80);
    const recess = parseParams({ rim: { style: 'lip', size: 0, recess: 1.5 } });
    expect(recess.rim).toMatchObject({ style: 'lip', size: 0, recess: 1.5 });
  });

  it('every design preset is free of warnings that are not about the design itself', () => {
    for (const pr of DESIGN_PRESETS) {
      const ids = derive({ ...DEFAULT_PARAMS, ...pr.params } as BoxParams).warnings.map((w) => w.id).filter((id) => id !== 'hinge-pin');
      expect(ids, pr.id).toEqual([]);
    }
  });
});
