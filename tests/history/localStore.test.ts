import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localVersionStore, resetLocalDbForTests } from '../../src/history/localStore';
import { DEFAULT_PARAMS } from '../../src/model/schema';

beforeEach(async () => {
  resetLocalDbForTests();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase('boxsmith');
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
});

afterEach(() => {
  vi.useRealTimers();
  resetLocalDbForTests();
});

describe('localVersionStore (IndexedDB)', () => {
  it('adds, lists newest-first, renames, removes, and removes by box', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));

    const v1 = await localVersionStore.add({
      projectKey: 'local:p1',
      boxId: 'b1',
      kind: 'auto',
      label: null,
      params: DEFAULT_PARAMS,
    });

    vi.setSystemTime(new Date('2026-12-09T10:01:00.000Z'));
    const v2 = await localVersionStore.add({
      projectKey: 'local:p1',
      boxId: 'b1',
      kind: 'named',
      label: 'Before divider',
      params: { ...DEFAULT_PARAMS, width: 140 },
    });

    const otherBox = await localVersionStore.add({
      projectKey: 'local:p1',
      boxId: 'b2',
      kind: 'auto',
      label: null,
      params: { ...DEFAULT_PARAMS, depth: 90 },
    });

    const listedB1 = await localVersionStore.list('local:p1', 'b1');
    expect(listedB1.map((v) => v.id)).toEqual([v2.id, v1.id]);

    await localVersionStore.rename(v2.id, 'Final tray');
    const renamed = await localVersionStore.list('local:p1', 'b1');
    expect(renamed[0].label).toBe('Final tray');

    await localVersionStore.remove([v1.id]);
    expect((await localVersionStore.list('local:p1', 'b1')).map((v) => v.id)).toEqual([v2.id]);

    await localVersionStore.removeBox('local:p1', 'b1');
    expect(await localVersionStore.list('local:p1', 'b1')).toEqual([]);
    expect((await localVersionStore.list('local:p1', 'b2')).map((v) => v.id)).toEqual([otherBox.id]);
  });

  it('prunes orphaned local projects older than 30 days while keeping active, backup, and recent ones', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.parse('2026-11-01T00:00:00.000Z');
    vi.setSystemTime(t0);

    const oldActive = await localVersionStore.add({
      projectKey: 'local:current',
      boxId: 'b1',
      kind: 'auto',
      label: null,
      params: DEFAULT_PARAMS,
    });
    const oldBackup = await localVersionStore.add({
      projectKey: 'local:backup',
      boxId: 'b1',
      kind: 'named',
      label: 'Keep backup',
      params: DEFAULT_PARAMS,
    });
    await localVersionStore.add({
      projectKey: 'local:orphan-old',
      boxId: 'b1',
      kind: 'auto',
      label: null,
      params: DEFAULT_PARAMS,
    });

    const now = t0 + 35 * 86_400_000;
    vi.setSystemTime(now);
    const recentOrphan = await localVersionStore.add({
      projectKey: 'local:orphan-new',
      boxId: 'b1',
      kind: 'auto',
      label: null,
      params: DEFAULT_PARAMS,
    });

    const removed = await localVersionStore.cleanupOrphans(new Set(['local:current', 'local:backup']), now);
    expect(removed).toBe(1);
    expect((await localVersionStore.listProject('local:current')).map((v) => v.id)).toEqual([oldActive.id]);
    expect((await localVersionStore.listProject('local:backup')).map((v) => v.id)).toEqual([oldBackup.id]);
    expect(await localVersionStore.listProject('local:orphan-old')).toEqual([]);
    expect((await localVersionStore.listProject('local:orphan-new')).map((v) => v.id)).toEqual([recentOrphan.id]);
  });
});
