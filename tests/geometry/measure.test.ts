import { beforeAll, describe, expect, it } from 'vitest';
import type { ManifoldToplevel } from 'manifold-3d/manifold.js';
import { buildBox } from '../../src/geometry/assemble';
import { getManifold } from '../../src/geometry/manifold';
import { gapsAlong } from '../../src/geometry/measure';
import { DEFAULT_PARAMS, type BoxParams } from '../../src/model/schema';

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
const base = { width: 100, depth: 70, wallThickness: 2, floorThickness: 2, cornerRadius: 4, walls: flat(40) } as const;
const make = (over: Partial<BoxParams> = {}): BoxParams => ({ ...DEFAULT_PARAMS, ...base, ...over });
const dividers = (over: Partial<BoxParams['dividers']>): BoxParams['dividers'] => ({ ...DEFAULT_PARAMS.dividers, ...over });

describe('gapsAlong', () => {
  it('splits the inner width at the divider faces', () => {
    const g = gapsAlong(100, [-20, 30], 2);
    expect(g).toEqual([
      { from: -50, to: -21 },
      { from: -19, to: 29 },
      { from: 31, to: 50 },
    ]);
  });

  it('drops the sliver left by a divider sunk into the wall', () => {
    expect(gapsAlong(100, [-49.2], 2)).toEqual([{ from: -48.2, to: 50 }]);
  });
});

describe('measurements', () => {
  it('plain box: one gap per axis, flat walls, no dividers, no lid', () => {
    const r = buildBox(m, make());
    expect(r.dims.inner).toEqual({ w: 96, d: 66 });
    expect(r.dims.gaps.x).toEqual([{ from: -48, to: 48 }]);
    expect(r.dims.walls.map((w) => [w.id, w.start, w.end])).toEqual([
      ['front', 40, 40],
      ['right', 40, 40],
      ['back', 40, 40],
      ['left', 40, 40],
    ]);
    expect(r.dims.dividers).toBeNull();
    expect(r.stats.lidHeight).toBe(0);
    expect(r.stats.closedHeight).toBeCloseTo(r.stats.outer.h, 6);
  });

  it('two X dividers give three compartments that add up with the dividers to the inner width', () => {
    const r = buildBox(m, make({ dividers: dividers({ x: { mode: 'count', count: 2 }, thickness: 1.2 }) }));
    const widths = r.dims.gaps.x.map((g) => g.to - g.from);
    // Count mode spaces the divider centres evenly, so the end compartments are half a divider wider.
    expect(widths.map((w) => +w.toFixed(6))).toEqual([31.4, 30.8, 31.4]);
    expect(widths.reduce((a, b) => a + b) + 2 * 1.2).toBeCloseTo(96, 6);
    expect(r.dims.gaps.y).toEqual([{ from: -33, to: 33 }]);
  });

  it('divider height: fixed is one value, follow on a sloped box is a range', () => {
    const fixed = buildBox(m, make({ dividers: dividers({ x: { mode: 'count', count: 1 }, heightMode: 'fixed', heightValue: 25 }) }));
    expect(fixed.dims.dividers).toMatchObject({ min: 25, max: 25 });

    const scoop: BoxParams['walls'] = {
      front: { mode: 'flat', height: 20 },
      right: { mode: 'auto' },
      back: { mode: 'flat', height: 50 },
      left: { mode: 'auto' },
    };
    const follow = buildBox(m, make({ walls: scoop, dividers: dividers({ x: { mode: 'count', count: 1 } }) }));
    const dv = follow.dims.dividers!;
    expect(dv.min).toBeLessThan(dv.max);
    expect(dv.min).toBeGreaterThanOrEqual(20 - 1e-6);
    expect(dv.max).toBeLessThanOrEqual(50 + 1e-6);
    // The label point sits on the divider: inside the box, on its top line.
    expect(dv.at[2]).toBeGreaterThanOrEqual(dv.min - 1e-6);
    expect(dv.at[2]).toBeLessThanOrEqual(dv.max + 1e-6);
  });

  it('friction lid: lid height covers plate and rib, closed height adds the plate to the box', () => {
    const r = buildBox(m, make({ lid: { ...DEFAULT_PARAMS.lid, mode: 'friction', thickness: 2 } }));
    expect(r.stats.lidHeight).toBeGreaterThan(2);
    expect(r.stats.lidHeight).toBeLessThan(2 + 3 + 0.01); // rib is at most 3 mm
    expect(r.stats.closedHeight).toBeCloseTo(40 + 2, 3);
  });
});
