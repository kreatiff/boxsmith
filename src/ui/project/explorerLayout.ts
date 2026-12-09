export const DOCK_MIN_WIDTH = 210;
export const DOCK_MAX_WIDTH = 440;
export const DOCK_DEFAULT_WIDTH = 272;
export const DOCK_RAIL_WIDTH = 36;
export const DOCK_SNAP_THRESHOLD = 48;

export const FLOAT_MIN_WIDTH = 220;
export const FLOAT_MAX_WIDTH = 520;
export const FLOAT_DEFAULT_WIDTH = 280;
export const FLOAT_MIN_HEIGHT = 220;
export const FLOAT_DEFAULT_HEIGHT = 460;
export const FLOAT_HEADER_HEIGHT = 42;

export const TOOLBAR_OFFSET = 58;
export const STATUSBAR_OFFSET = 38;
export const EDGE_MARGIN = 8;

export type ExplorerMode = 'docked' | 'floating';

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };

export type ExplorerLayout = {
  mode: ExplorerMode;
  collapsed: boolean;
  dockedWidth: number;
  floatingPos: Point | null;
  floatingSize: Size;
};

export const DEFAULT_EXPLORER_LAYOUT: ExplorerLayout = {
  mode: 'docked',
  collapsed: false,
  dockedWidth: DOCK_DEFAULT_WIDTH,
  floatingPos: null,
  floatingSize: { width: FLOAT_DEFAULT_WIDTH, height: FLOAT_DEFAULT_HEIGHT },
};

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Clamp the right-docked width while leaving room for the left inspector (336px) and 3D viewport (~320px). */
export function clampDockedWidth(width: number, viewportWidth: number): number {
  const safeWidth = isFiniteNumber(width) ? width : DOCK_DEFAULT_WIDTH;
  const maxAllowed = Math.min(DOCK_MAX_WIDTH, Math.max(DOCK_MIN_WIDTH, viewportWidth - 656));
  return Math.round(clamp(safeWidth, DOCK_MIN_WIDTH, maxAllowed));
}

/** Clamp floating panel size so it fits within the usable viewport area. */
export function clampFloatingSize(size: Size, viewport: Size): Size {
  const maxW = Math.min(FLOAT_MAX_WIDTH, Math.max(FLOAT_MIN_WIDTH, viewport.width - EDGE_MARGIN * 2));
  const maxH = Math.max(FLOAT_MIN_HEIGHT, viewport.height - TOOLBAR_OFFSET - STATUSBAR_OFFSET - EDGE_MARGIN * 2);
  const w = isFiniteNumber(size.width) ? size.width : FLOAT_DEFAULT_WIDTH;
  const h = isFiniteNumber(size.height) ? size.height : FLOAT_DEFAULT_HEIGHT;
  return {
    width: Math.round(clamp(w, FLOAT_MIN_WIDTH, maxW)),
    height: Math.round(clamp(h, FLOAT_MIN_HEIGHT, maxH)),
  };
}

/** Clamp floating panel position so its draggable header stays reachable inside the viewport. */
export function clampFloatingPos(pos: Point, size: Size, viewport: Size, collapsed: boolean): Point {
  const effectiveHeight = collapsed ? FLOAT_HEADER_HEIGHT : size.height;
  const minX = EDGE_MARGIN;
  const maxX = Math.max(minX, viewport.width - size.width - EDGE_MARGIN);
  const minY = Math.min(TOOLBAR_OFFSET, Math.max(EDGE_MARGIN, viewport.height - effectiveHeight - EDGE_MARGIN));
  const maxY = Math.max(
    minY,
    viewport.height - STATUSBAR_OFFSET - (collapsed ? FLOAT_HEADER_HEIGHT : Math.min(effectiveHeight, FLOAT_HEADER_HEIGHT + 80)),
  );
  const x = isFiniteNumber(pos.x) ? pos.x : minX;
  const y = isFiniteNumber(pos.y) ? pos.y : minY;
  return {
    x: Math.round(clamp(x, minX, maxX)),
    y: Math.round(clamp(y, minY, maxY)),
  };
}

/** Default top-right anchor when switching from docked to floating without an existing floating position. */
export function defaultFloatingPos(size: Size, viewport: Size): Point {
  return clampFloatingPos(
    { x: viewport.width - size.width - 16, y: TOOLBAR_OFFSET + 10 },
    size,
    viewport,
    false,
  );
}

/** True when a dragged floating panel is close enough to the right edge to snap back into the right dock. */
export function shouldSnapToRightDock(
  pointerX: number,
  panelRightX: number,
  viewportWidth: number,
  threshold = DOCK_SNAP_THRESHOLD,
): boolean {
  return viewportWidth - pointerX <= threshold || viewportWidth - panelRightX <= threshold / 2;
}

/** Validate and repair persisted explorer layout JSON from localStorage. */
export function parseExplorerLayout(raw: unknown): ExplorerLayout {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_EXPLORER_LAYOUT, floatingSize: { ...DEFAULT_EXPLORER_LAYOUT.floatingSize } };
  }
  const r = raw as Record<string, unknown>;
  const mode: ExplorerMode = r.mode === 'floating' ? 'floating' : 'docked';
  const collapsed = r.collapsed === true;
  const dockedWidth = isFiniteNumber(r.dockedWidth)
    ? Math.round(clamp(r.dockedWidth, DOCK_MIN_WIDTH, DOCK_MAX_WIDTH))
    : DOCK_DEFAULT_WIDTH;

  let floatingPos: Point | null = null;
  if (typeof r.floatingPos === 'object' && r.floatingPos !== null && !Array.isArray(r.floatingPos)) {
    const p = r.floatingPos as Record<string, unknown>;
    if (isFiniteNumber(p.x) && isFiniteNumber(p.y)) {
      floatingPos = { x: Math.round(p.x), y: Math.round(p.y) };
    }
  }

  let floatingSize: Size = { ...DEFAULT_EXPLORER_LAYOUT.floatingSize };
  if (typeof r.floatingSize === 'object' && r.floatingSize !== null && !Array.isArray(r.floatingSize)) {
    const s = r.floatingSize as Record<string, unknown>;
    const w = isFiniteNumber(s.width) ? Math.round(clamp(s.width, FLOAT_MIN_WIDTH, FLOAT_MAX_WIDTH)) : FLOAT_DEFAULT_WIDTH;
    const h = isFiniteNumber(s.height) ? Math.round(clamp(s.height, FLOAT_MIN_HEIGHT, 2000)) : FLOAT_DEFAULT_HEIGHT;
    floatingSize = { width: w, height: h };
  }

  return { mode, collapsed, dockedWidth, floatingPos, floatingSize };
}
