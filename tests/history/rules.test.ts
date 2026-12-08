import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTO_INTERVAL_MS, shouldSnapshot, toPrune, type BoxVersion, type VersionKind } from '../../src/history/rules';
import { DEFAULT_PARAMS, type BoxParams } from '../../src/model/schema';

function makeVersion(
  id: string,
  opts: { kind?: VersionKind; createdAt?: string; params?: BoxParams } = {},
): BoxVersion {
  return {
    id,
    projectKey: 'local:p1',
    boxId: 'b1',
    kind: opts.kind ?? 'auto',
    label: opts.kind === 'named' ? `Label ${id}` : null,
    params: opts.params ?? DEFAULT_PARAMS,
    createdAt: opts.createdAt ?? '2026-12-09T00:00:00.000Z',
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('shouldSnapshot', () => {
  it('never snapshots while interacting or when params match the latest version', () => {
    const latest = makeVersion('v1', { createdAt: '2026-12-09T00:00:00.000Z' });
    const modified: BoxParams = { ...DEFAULT_PARAMS, width: 150 };
    const later = Date.parse('2026-12-09T02:00:00.000Z');

    expect(shouldSnapshot(undefined, DEFAULT_PARAMS, 'edit', later, true)).toBe(false);
    expect(shouldSnapshot(latest, modified, 'leave', later, true)).toBe(false);
    expect(shouldSnapshot(latest, { ...DEFAULT_PARAMS }, 'leave', later, false)).toBe(false);
    expect(shouldSnapshot(latest, { ...DEFAULT_PARAMS }, 'restore', later, false)).toBe(false);
  });

  it('enforces the 10-minute interval for edit snapshots using fake timers', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T01:00:00.000Z'));

    expect(shouldSnapshot(undefined, DEFAULT_PARAMS, 'edit', Date.now(), false)).toBe(true);

    const latest = makeVersion('v1', { createdAt: new Date(Date.now()).toISOString() });
    const changed: BoxParams = { ...DEFAULT_PARAMS, width: 140 };

    vi.advanceTimersByTime(AUTO_INTERVAL_MS - 1);
    expect(shouldSnapshot(latest, changed, 'edit', Date.now(), false)).toBe(false);

    vi.advanceTimersByTime(1);
    expect(shouldSnapshot(latest, changed, 'edit', Date.now(), false)).toBe(true);
  });

  it('ignores the interval for leave, hidden, restore, and fix reasons', () => {
    const now = Date.parse('2026-12-09T01:00:00.000Z');
    const latest = makeVersion('v1', { createdAt: new Date(now - 5_000).toISOString() });
    const changed: BoxParams = { ...DEFAULT_PARAMS, depth: 95 };

    for (const reason of ['leave', 'hidden', 'restore', 'fix'] as const) {
      expect(shouldSnapshot(latest, changed, reason, now, false)).toBe(true);
    }
  });
});

describe('toPrune', () => {
  it('keeps all named versions, the latest version, newest 30 autos, and newest per day for 30 days', () => {
    const now = Date.parse('2026-12-31T12:00:00.000Z');
    const dayMs = 86_400_000;
    const versions: BoxVersion[] = [];

    // 35 same-day auto versions on day 0 (newest day): newest 30 kept, oldest 5 pruned.
    for (let i = 0; i < 35; i++) {
      versions.push(
        makeVersion(`same-day-${i}`, {
          kind: 'auto',
          createdAt: new Date(now - i * 60_000).toISOString(),
        }),
      );
    }

    // Named versions that are older than 30 days must never be pruned.
    versions.push(makeVersion('named-old', { kind: 'named', createdAt: new Date(now - 45 * dayMs).toISOString() }));

    // Day 5 ago: two auto versions -> newest kept (daily keep), older pruned.
    versions.push(makeVersion('d5-newer', { kind: 'auto', createdAt: new Date(now - 5 * dayMs + 3_600_000).toISOString() }));
    versions.push(makeVersion('d5-older', { kind: 'auto', createdAt: new Date(now - 5 * dayMs).toISOString() }));

    // Day 35 ago (outside 30 days and beyond 30 autos) -> pruned even if unique on that day.
    versions.push(makeVersion('d35-old', { kind: 'restore', createdAt: new Date(now - 35 * dayMs).toISOString() }));

    // Shuffle order to verify sorting and "never prune latest" even if input is unsorted.
    const reversed = [...versions].reverse();
    const pruned = toPrune(reversed, now);

    expect(pruned).not.toContain('same-day-0');
    expect(pruned).not.toContain('same-day-29');
    expect(pruned).not.toContain('named-old');
    expect(pruned).not.toContain('d5-newer');
    expect(pruned).toEqual(
      expect.arrayContaining(['same-day-30', 'same-day-31', 'same-day-32', 'same-day-33', 'same-day-34', 'd5-older', 'd35-old']),
    );
    expect(pruned).toHaveLength(7);
  });

  it('never prunes the latest version even if it is an old auto snapshot', () => {
    const now = Date.parse('2026-12-31T12:00:00.000Z');
    const single = makeVersion('only', { kind: 'auto', createdAt: '2025-01-01T00:00:00.000Z' });
    expect(toPrune([single], now)).toEqual([]);
  });
});
