import { beforeAll, describe, expect, it } from 'vitest';
import type { ManifoldToplevel } from 'manifold-3d/manifold.js';
import { buildBox } from '../../src/geometry/assemble';
import { getManifold } from '../../src/geometry/manifold';
import { DEFAULT_PARAMS, type BoxParams } from '../../src/model/schema';
import { derive, type Derived } from '../../src/model/derive';
import { heightAt } from '../../src/geometry/heights';
import { pAtX, pAtY } from '../../src/geometry/dividers';
import { heightPresets } from '../../src/model/presets';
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
        }),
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
