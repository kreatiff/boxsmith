import { describe, expect, it } from 'vitest';
import { compartmentSpan, deleteDivider, insertDivider, pruneRemoved, removedOf, togglePiece, type Layout } from '../../src/model/dividerLayout';
import { DEFAULT_PARAMS, parseParams, type BoxParams } from '../../src/model/schema';
import { derive, dividerRuns } from '../../src/model/derive';

/** 2 X dividers × 1 Y divider: a 3 × 2 grid, everything built. */
const grid = (): Layout => ({
  pos: { x: [30, 60], y: [40] },
  on: { x: [[true, true], [true, true]], y: [[true, true, true]] },
});

describe('divider layout edits', () => {
  it('toggling a piece round-trips through the stored form', () => {
    const l = togglePiece(grid(), 'y', 0, 1);
    expect(l.on.y[0]).toEqual([true, false, true]);
    expect(removedOf(l.on)).toEqual([['y', 0, 1]]);
    expect(togglePiece(l, 'y', 0, 1).on).toEqual(grid().on);
  });

  it('inserting a divider splits the crossing piece and both halves keep its state', () => {
    const l = insertDivider(togglePiece(grid(), 'y', 0, 1), 'x', 45);
    expect(l.pos.x).toEqual([30, 45, 60]);
    expect(l.on.x[1]).toEqual([true, true]);
    expect(l.on.y[0]).toEqual([true, false, false, true]);
  });

  it('a partial insert builds only the given span', () => {
    const l = insertDivider(grid(), 'x', 10, [1, 1]);
    expect(l.pos.x).toEqual([10, 30, 60]);
    expect(l.on.x[0]).toEqual([false, true]);
  });

  it('deleting a divider joins the crossing pieces either side (built if either was)', () => {
    let l = togglePiece(grid(), 'y', 0, 1); // [T, F, T]
    l = deleteDivider(l, 'x', 0);
    expect(l.pos.x).toEqual([60]);
    expect(l.on.x).toEqual([[true, true]]);
    expect(l.on.y[0]).toEqual([true, true]);
    l = togglePiece(togglePiece(grid(), 'y', 0, 1), 'y', 0, 2); // [T, F, F]
    expect(deleteDivider(l, 'x', 1).on.y[0]).toEqual([true, false]);
  });

  it('a new divider in a merged compartment spans the whole compartment', () => {
    // Merge the back row's left two cells and the left column's two cells: an L-shaped compartment.
    let l = togglePiece(grid(), 'x', 0, 1); // X0 back piece gone: back-left + back-middle merge
    l = togglePiece(l, 'y', 0, 0); // Y0 left piece gone: front-left joins too
    // A Y divider at y = 20 in the front-left cell: the front-left cell spans X lanes 0 only.
    expect(compartmentSpan(l, 'y', 20, 10)).toEqual([0, 0]);
    // An X divider at x = 15 through the left column runs front to back (Y0's left piece is gone).
    expect(compartmentSpan(l, 'x', 15, 10)).toEqual([0, 1]);
    // An X divider at x = 45 in the back row stops at Y0 (its middle piece is built).
    expect(compartmentSpan(l, 'x', 45, 50)).toEqual([1, 1]);
    // With no crossing dividers the span is the whole length.
    expect(compartmentSpan({ pos: { x: [], y: [] }, on: { x: [], y: [] } }, 'x', 10, 10)).toEqual([0, 0]);
  });

  it('pruning drops pieces of dividers that are gone', () => {
    expect(pruneRemoved([['x', 0, 1], ['x', 2, 0], ['y', 0, 3]], { x: 2, y: 1 })).toEqual([['x', 0, 1]]);
  });
});

describe('divider pieces in derive', () => {
  const p = (dividers: Partial<BoxParams['dividers']>): BoxParams => ({ ...DEFAULT_PARAMS, dividers: { ...DEFAULT_PARAMS.dividers, ...dividers } });

  it('maps stored pieces onto the resolved grid and builds runs', () => {
    const d = derive(p({ x: { mode: 'count', count: 2 }, y: { mode: 'count', count: 1 }, removed: [['x', 0, 1], ['y', 0, 2]] }));
    expect(d.dividers.on.x).toEqual([[true, false], [true, true]]);
    expect(d.dividers.on.y).toEqual([[true, true, false]]);
    const runs = dividerRuns(d);
    const x0 = runs.filter((r) => r.axis === 'x' && r.index === 0);
    expect(x0).toHaveLength(1);
    expect(x0[0].fromWall).toBe(true);
    expect(x0[0].toWall).toBe(false);
    expect(x0[0].to).toBeCloseTo(d.dividers.ys[0] + d.dividers.thickness / 2);
    const y0 = runs.filter((r) => r.axis === 'y');
    expect(y0).toHaveLength(1);
    expect(y0[0].to).toBeCloseTo(d.dividers.xs[1] + d.dividers.thickness / 2);
  });

  it('when two stored dividers collapse into one, a piece is kept unless every piece it covers is gone', () => {
    const base = { x: { mode: 'positions' as const, positions: [30, 30.5, 70] }, y: { mode: 'count' as const, count: 1 } };
    const one = derive(p({ ...base, removed: [['y', 0, 1]] }));
    expect(one.dividers.xs).toHaveLength(2);
    expect(one.dividers.on.y[0]).toEqual([true, true, true]);
    const both = derive(p({ ...base, removed: [['y', 0, 1], ['y', 0, 2], ['x', 2, 0]] }));
    expect(both.dividers.on.y[0]).toEqual([true, false, true]);
    expect(both.dividers.on.x[1]).toEqual([false, true]); // stored X divider 2 is resolved divider 1
  });

  it('a divider with every piece removed builds nothing', () => {
    const d = derive(p({ x: { mode: 'count', count: 1 }, removed: [['x', 0, 0]] }));
    expect(dividerRuns(d)).toHaveLength(0);
  });

  it('bad stored pieces are skipped without losing the rest of the design', () => {
    const q = parseParams({ width: 90, dividers: { x: { mode: 'count', count: 1 }, removed: [['x', 0, 0], ['z', 0, 0], ['y', 1], 'junk', ['y', 0, 99]] } });
    expect(q.width).toBe(90);
    expect(q.dividers.x).toEqual({ mode: 'count', count: 1 });
    expect(q.dividers.removed).toEqual([['x', 0, 0]]);
    expect(parseParams({ dividers: {} }).dividers.removed).toEqual([]);
  });
});
