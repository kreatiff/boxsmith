import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';
import { projectFromParams } from '../../src/model/project';

const mem = new Map<string, string>();
const storage = {
  get length() {
    return mem.size;
  },
  key: (i: number) => [...mem.keys()][i] ?? null,
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
vi.stubGlobal('localStorage', storage);
vi.mock('../../src/worker/client', () => ({
  geometryWorker: () => ({ build: async () => { throw new Error('no worker in tests'); } }),
}));

let useBoxStore: typeof import('../../src/store/useBoxStore').useBoxStore;
let useProjectStore: typeof import('../../src/store/useProjectStore').useProjectStore;
let currentVersionProjectKey: typeof import('../../src/store/useProjectStore').currentVersionProjectKey;
let localVersionStore: typeof import('../../src/history/localStore').localVersionStore;
let resetLocalDbForTests: typeof import('../../src/history/localStore').resetLocalDbForTests;
let recorder: typeof import('../../src/history/recorder');

beforeAll(async () => {
  ({ useBoxStore } = await import('../../src/store/useBoxStore'));
  ({ useProjectStore, currentVersionProjectKey } = await import('../../src/store/useProjectStore'));
  ({ localVersionStore, resetLocalDbForTests } = await import('../../src/history/localStore'));
  recorder = await import('../../src/history/recorder');
});

beforeEach(async () => {
  vi.stubGlobal('localStorage', storage);
  mem.clear();
  recorder.resetHistoryRecorderForTests();
  resetLocalDbForTests();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase('boxsmith');
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
  useProjectStore.getState().openProject(projectFromParams({ ...DEFAULT_PARAMS }, 'Test project'));
  recorder.startHistoryRecorder();
});

afterEach(() => {
  vi.useRealTimers();
  recorder.resetHistoryRecorderForTests();
  resetLocalDbForTests();
  vi.restoreAllMocks();
});

describe('history recorder', () => {
  it('saves named versions, restores with a pre-restore snapshot, and reverts in one undo step', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.parse('2026-12-09T10:00:00.000Z');
    vi.setSystemTime(t0);

    useBoxStore.getState().set('width', 140);
    const baseline = await recorder.saveNamedVersion('Baseline');

    vi.setSystemTime(t0 + 1_000);
    useBoxStore.getState().set('width', 100);
    expect(useBoxStore.getState().params.width).toBe(100);

    vi.setSystemTime(t0 + 2_000);
    await recorder.restoreVersion(baseline);
    expect(useBoxStore.getState().params.width).toBe(140);

    const pk = currentVersionProjectKey()!;
    const boxId = useProjectStore.getState().activeId;
    const versions = await localVersionStore.list(pk, boxId);
    expect(versions.map((v) => v.kind)).toEqual(['restore', 'named']);
    expect(versions[0].params.width).toBe(100);
    expect(versions[0].label).toMatch(/^Before restoring/);

    useBoxStore.getState().undo();
    expect(useBoxStore.getState().params.width).toBe(100);
  });

  it('copies a version as a new box with a fresh id and empty history', async () => {
    useBoxStore.getState().set('depth', 95);
    const saved = await recorder.saveNamedVersion('Deep tray');
    const oldActiveId = useProjectStore.getState().activeId;

    recorder.copyVersionAsNewBox(saved);

    const state = useProjectStore.getState();
    expect(state.project.boxes).toHaveLength(2);
    expect(state.activeId).not.toBe(oldActiveId);
    expect(useBoxStore.getState().params.depth).toBe(95);

    const pk = currentVersionProjectKey()!;
    expect(await localVersionStore.list(pk, state.activeId)).toEqual([]);
  });

  it('records a leave snapshot when switching away from an edited box', async () => {
    const firstId = useProjectStore.getState().activeId;
    useBoxStore.getState().set('width', 160);
    useProjectStore.getState().addBox('blank');

    // Fire-and-forget leave write settles shortly after IndexedDB transaction completes.
    await new Promise((r) => setTimeout(r, 30));

    const pk = currentVersionProjectKey()!;
    const firstVersions = await localVersionStore.list(pk, firstId);
    expect(firstVersions).toHaveLength(1);
    expect(firstVersions[0].kind).toBe('auto');
    expect(firstVersions[0].params.width).toBe(160);
  });
});
