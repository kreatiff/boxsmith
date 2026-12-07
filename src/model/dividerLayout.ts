import type { RemovedPiece } from './schema';

export type Axis = 'x' | 'y';

/**
 * The divider layout as the top-down map edits it. `pos` holds centre positions in mm from the inner left (x)
 * or front (y) wall, sorted. `on[axis][i][c]` says whether piece c of divider i is built; a divider has one
 * piece per gap between the dividers crossing it, so `on.x[i].length === pos.y.length + 1` and vice versa.
 */
export type Layout = { pos: Record<Axis, number[]>; on: Record<Axis, boolean[][]> };

export const otherAxis = (a: Axis): Axis => (a === 'x' ? 'y' : 'x');

const withAxes = (l: Layout, axis: Axis, pos: number[], own: boolean[][], cross: boolean[][]): Layout => {
  const o = otherAxis(axis);
  return {
    pos: { ...l.pos, [axis]: pos } as Layout['pos'],
    on: { [axis]: own, [o]: cross } as Layout['on'],
  };
};

/** The pieces that are left out, in the stored form. */
export function removedOf(on: Layout['on']): RemovedPiece[] {
  const out: RemovedPiece[] = [];
  for (const axis of ['x', 'y'] as const) {
    on[axis].forEach((pieces, i) => pieces.forEach((kept, c) => kept || out.push([axis, i, c])));
  }
  return out;
}

/** Drop stored pieces that no longer exist once the divider counts change. */
export function pruneRemoved(removed: RemovedPiece[], counts: Record<Axis, number>): RemovedPiece[] {
  return removed.filter(([a, i, c]) => i < counts[a] && c <= counts[otherAxis(a)]);
}

/**
 * Add a divider on `axis` at `pos`. With `span` = [first, last] only those pieces are built (a partial divider);
 * without it the divider runs wall to wall. Every crossing divider gains a piece: the one the new divider cuts in
 * two, and both halves keep its state.
 */
export function insertDivider(l: Layout, axis: Axis, pos: number, span?: [number, number]): Layout {
  const o = otherAxis(axis);
  const k = l.pos[axis].filter((v) => v < pos).length;
  const pieces = Array.from({ length: l.pos[o].length + 1 }, (_, c) => !span || (c >= span[0] && c <= span[1]));
  const posA = [...l.pos[axis]];
  posA.splice(k, 0, pos);
  const own = [...l.on[axis]];
  own.splice(k, 0, pieces);
  const cross = l.on[o].map((p) => [...p.slice(0, k + 1), ...p.slice(k)]);
  return withAxes(l, axis, posA, own, cross);
}

/**
 * Delete divider `index` on `axis`. Its two neighbouring pieces on each crossing divider become one, which is
 * built if either of them was.
 */
export function deleteDivider(l: Layout, axis: Axis, index: number): Layout {
  const o = otherAxis(axis);
  const posA = l.pos[axis].filter((_, i) => i !== index);
  const own = l.on[axis].filter((_, i) => i !== index);
  const cross = l.on[o].map((p) => [...p.slice(0, index), p[index] || p[index + 1], ...p.slice(index + 2)]);
  return withAxes(l, axis, posA, own, cross);
}

/** Leave out a built piece (merging the compartments either side), or build a left-out one again. */
export function togglePiece(l: Layout, axis: Axis, index: number, piece: number): Layout {
  const own = l.on[axis].map((p, i) => (i === index ? p.map((v, c) => (c === piece ? !v : v)) : p));
  return withAxes(l, axis, l.pos[axis], own, l.on[otherAxis(axis)]);
}

/**
 * The pieces a new divider on `axis` at `pos` needs to split just the compartment around the point `across`
 * (the other coordinate): it runs from the point both ways until it meets a built crossing piece or a wall.
 */
export function compartmentSpan(l: Layout, axis: Axis, pos: number, across: number): [number, number] {
  const o = otherAxis(axis);
  const lane = l.pos[axis].filter((v) => v < pos).length; // gap between `axis` dividers the new one falls in
  const crossing = l.pos[o];
  const start = crossing.filter((v) => v < across).length;
  let first = start;
  let last = start;
  // Crossing divider j sits between pieces j and j + 1 of the new divider.
  while (first > 0 && !l.on[o][first - 1][lane]) first--;
  while (last < crossing.length && !l.on[o][last][lane]) last++;
  return [first, last];
}
