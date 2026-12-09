import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXPLORER_LAYOUT,
  DOCK_DEFAULT_WIDTH,
  DOCK_MAX_WIDTH,
  DOCK_MIN_WIDTH,
  EDGE_MARGIN,
  FLOAT_DEFAULT_HEIGHT,
  FLOAT_DEFAULT_WIDTH,
  FLOAT_HEADER_HEIGHT,
  FLOAT_MAX_WIDTH,
  FLOAT_MIN_HEIGHT,
  FLOAT_MIN_WIDTH,
  STATUSBAR_OFFSET,
  TOOLBAR_OFFSET,
  clampDockedWidth,
  clampFloatingPos,
  clampFloatingSize,
  defaultFloatingPos,
  parseExplorerLayout,
  shouldSnapToRightDock,
} from '../../src/ui/project/explorerLayout';

describe('explorerLayout', () => {
  it('clamps docked width within bounds and preserves viewport space', () => {
    expect(clampDockedWidth(100, 1440)).toBe(DOCK_MIN_WIDTH);
    expect(clampDockedWidth(999, 1440)).toBe(DOCK_MAX_WIDTH);
    expect(clampDockedWidth(300, 1440)).toBe(300);
    // Narrow viewport (900px) caps dock width to 900 - 656 = 244
    expect(clampDockedWidth(400, 900)).toBe(244);
    // Very narrow viewport falls back to minimum width
    expect(clampDockedWidth(400, 700)).toBe(DOCK_MIN_WIDTH);
    expect(clampDockedWidth(Number.NaN, 1440)).toBe(DOCK_DEFAULT_WIDTH);
  });

  it('clamps floating size to viewport bounds', () => {
    expect(clampFloatingSize({ width: 100, height: 100 }, { width: 1280, height: 800 })).toEqual({
      width: FLOAT_MIN_WIDTH,
      height: FLOAT_MIN_HEIGHT,
    });
    expect(clampFloatingSize({ width: 900, height: 1200 }, { width: 1280, height: 800 })).toEqual({
      width: FLOAT_MAX_WIDTH,
      height: 800 - TOOLBAR_OFFSET - STATUSBAR_OFFSET - EDGE_MARGIN * 2,
    });
    expect(clampFloatingSize({ width: 320, height: 420 }, { width: 300, height: 400 })).toEqual({
      width: 300 - EDGE_MARGIN * 2,
      height: 400 - TOOLBAR_OFFSET - STATUSBAR_OFFSET - EDGE_MARGIN * 2,
    });
  });

  it('clamps floating position so the header stays reachable', () => {
    const size = { width: 280, height: 460 };
    const viewport = { width: 1280, height: 800 };

    expect(clampFloatingPos({ x: -50, y: 10 }, size, viewport, false)).toEqual({
      x: EDGE_MARGIN,
      y: TOOLBAR_OFFSET,
    });

    expect(clampFloatingPos({ x: 2000, y: 2000 }, size, viewport, false)).toEqual({
      x: viewport.width - size.width - EDGE_MARGIN,
      y: viewport.height - STATUSBAR_OFFSET - (FLOAT_HEADER_HEIGHT + 80),
    });

    // Collapsed header can travel closer to the statusbar
    expect(clampFloatingPos({ x: 500, y: 2000 }, size, viewport, true)).toEqual({
      x: 500,
      y: viewport.height - STATUSBAR_OFFSET - FLOAT_HEADER_HEIGHT,
    });
  });

  it('places default floating position near top-right without overlapping toolbar', () => {
    const pos = defaultFloatingPos({ width: 280, height: 460 }, { width: 1280, height: 800 });
    expect(pos).toEqual({ x: 1280 - 280 - 16, y: TOOLBAR_OFFSET + 10 });
  });

  it('detects when dragged floating panel should snap to right dock', () => {
    expect(shouldSnapToRightDock(1250, 1200, 1280)).toBe(true);
    expect(shouldSnapToRightDock(1150, 1265, 1280)).toBe(true);
    expect(shouldSnapToRightDock(1000, 1180, 1280)).toBe(false);
  });

  it('parses and repairs persisted explorer layout JSON', () => {
    expect(parseExplorerLayout(null)).toEqual(DEFAULT_EXPLORER_LAYOUT);
    expect(parseExplorerLayout('bad')).toEqual(DEFAULT_EXPLORER_LAYOUT);
    expect(parseExplorerLayout([])).toEqual(DEFAULT_EXPLORER_LAYOUT);

    expect(
      parseExplorerLayout({
        mode: 'floating',
        collapsed: true,
        dockedWidth: 999,
        floatingPos: { x: 120, y: 80 },
        floatingSize: { width: 50, height: 500 },
      }),
    ).toEqual({
      mode: 'floating',
      collapsed: true,
      dockedWidth: DOCK_MAX_WIDTH,
      floatingPos: { x: 120, y: 80 },
      floatingSize: { width: FLOAT_MIN_WIDTH, height: 500 },
    });

    expect(
      parseExplorerLayout({
        mode: 'unknown',
        collapsed: 'yes',
        dockedWidth: 'wide',
        floatingPos: { x: 'bad', y: 10 },
        floatingSize: null,
      }),
    ).toEqual({
      mode: 'docked',
      collapsed: false,
      dockedWidth: DOCK_DEFAULT_WIDTH,
      floatingPos: null,
      floatingSize: { width: FLOAT_DEFAULT_WIDTH, height: FLOAT_DEFAULT_HEIGHT },
    });
  });
});
