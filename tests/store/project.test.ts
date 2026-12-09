import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS, type BoxParams } from '../../src/model/schema';
import { MAX_BOXES, MAX_QUANTITY, PROJECT_FORMAT, projectFromParams, type Project } from '../../src/model/project';
import { encodeParams, encodeProject } from '../../src/model/urlState';
import { HELD_PROJECT_KEY, LEGACY_AUTOSAVE_KEY, NEWER_PROJECT_KEY, PROJECT_AUTOSAVE_KEY, PROJECT_BACKUP_KEY } from '../../src/store/storageKeys';

vi.mock('../../src/worker/client', () => ({ geometryWorker: () => ({ build: async () => { throw new Error('no worker in tests'); } }) }));

const mem = new Map<string, string>();
/** Keys whose writes throw, like a full or blocked localStorage. */
const failing = new Set<string>();
const storage = {
  get length() {
    return mem.size;
  },
  key: (i: number) => [...mem.keys()][i] ?? null,
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (failing.has(k)) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    mem.set(k, String(v));
  },
  removeItem: (k: string) => void mem.delete(k),
};
const stubStorage = () => vi.stubGlobal('localStorage', storage);
stubStorage(); // for the store imports in beforeAll

beforeEach(stubStorage);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  failing.clear();
});

type ProjectStoreModule = typeof import('../../src/store/useProjectStore');
type BoxStoreModule = typeof import('../../src/store/useBoxStore');

let useProjectStore: ProjectStoreModule['useProjectStore'];
let autosaveFailed: ProjectStoreModule['autosaveFailed'];
let useBoxStore: BoxStoreModule['useBoxStore'];

beforeAll(async () => {
  ({ useProjectStore, autosaveFailed } = await import('../../src/store/useProjectStore'));
  ({ useBoxStore } = await import('../../src/store/useBoxStore'));
});

const withBedX = (bedX: number): BoxParams => ({ ...DEFAULT_PARAMS, printer: { ...DEFAULT_PARAMS.printer, bedX } });

const handMade = (boxes: { id: string; params: BoxParams }[]): Project => ({
  app: 'boxsmith',
  format: PROJECT_FORMAT,
  name: 'Hand made',
  boxes: boxes.map((b) => ({ ...b, name: b.id.toUpperCase(), quantity: 1 })),
});

const box = (id: string) => useProjectStore.getState().project.boxes.find((b) => b.id === id)!;
const printers = () => useProjectStore.getState().project.boxes.map((b) => b.params.printer.bedX);
const saved = () => JSON.parse(mem.get(PROJECT_AUTOSAVE_KEY)!).state;

describe('project store', () => {
  beforeEach(() => useProjectStore.getState().openProject(projectFromParams({ ...DEFAULT_PARAMS })));

  it('writes editor changes into the active box', () => {
    useBoxStore.getState().set('depth', 44);
    expect(box(useProjectStore.getState().activeId).params.depth).toBe(44);
  });

  it('keeps each box’s own undo history when switching', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-08T12:00:00.000Z'));
    const first = useProjectStore.getState().activeId;
    useBoxStore.getState().set('width', 70);
    vi.setSystemTime(new Date('2026-12-08T12:00:00.650Z')); // past the 600 ms coalescing window
    useBoxStore.getState().set('width', 71);
    expect(useBoxStore.getState().history.past).toHaveLength(2);
    useProjectStore.getState().addBox('blank');
    expect(useBoxStore.getState().history.past).toHaveLength(0);
    useProjectStore.getState().setActive(first);
    expect(useBoxStore.getState().history.past).toHaveLength(2);
    expect(useBoxStore.getState().params.width).toBe(71);
  });

  it('duplicates the active box and never removes the last box', () => {
    const before = useProjectStore.getState().activeId;
    useProjectStore.getState().addBox('duplicate');
    const { project, activeId } = useProjectStore.getState();
    expect(activeId).not.toBe(before);
    expect(box(activeId).params).toEqual(box(before).params);
    for (const b of [...project.boxes]) useProjectStore.getState().removeBox(b.id);
    expect(useProjectStore.getState().project.boxes).toHaveLength(1);
  });

  it('shows the neighbour with its own history when the active box is removed, and forgets the removed box’s history', () => {
    useProjectStore.getState().openProject(handMade([{ id: 'a', params: DEFAULT_PARAMS }, { id: '0000000b', params: DEFAULT_PARAMS }, { id: 'c', params: DEFAULT_PARAMS }]));
    useBoxStore.getState().set('width', 61);
    useProjectStore.getState().setActive('0000000b');
    useBoxStore.getState().set('width', 62);
    useProjectStore.getState().removeBox('0000000b');
    expect(useProjectStore.getState().project.boxes.map((b) => b.id)).toEqual(['a', 'c']);
    expect(useProjectStore.getState().activeId).toBe('a');
    expect(useBoxStore.getState().params.width).toBe(61);
    expect(useBoxStore.getState().history.past).toHaveLength(1);
    // A new box that happens to get the removed box's id starts with an empty history.
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(((a: Uint8Array) => a.fill(0).fill(11, 3)) as unknown as typeof crypto.getRandomValues);
    useProjectStore.getState().addBox('blank');
    expect(useProjectStore.getState().activeId).toBe('0000000b');
    expect(useBoxStore.getState().history.past).toHaveLength(0);
  });

  it('forgets every box’s undo history when another project is opened', () => {
    const two = () => handMade([{ id: 'a', params: DEFAULT_PARAMS }, { id: 'b', params: DEFAULT_PARAMS }]);
    useProjectStore.getState().openProject(two());
    useProjectStore.getState().setActive('b');
    useBoxStore.getState().set('width', 62);
    useProjectStore.getState().setActive('a');
    useProjectStore.getState().openProject(two());
    useProjectStore.getState().setActive('b');
    expect(useBoxStore.getState().history.past).toHaveLength(0);
  });

  it('applies a printer change to every box', () => {
    useProjectStore.getState().addBox('blank');
    useBoxStore.getState().set('printer', { bedX: 180, bedY: 180, bedZ: 180 });
    expect(printers()).toEqual([180, 180]);
  });

  it('does not treat switching boxes as an edit (each box keeps its own printer)', () => {
    useProjectStore.getState().openProject(handMade([{ id: 'a', params: withBedX(200) }, { id: 'b', params: withBedX(300) }]));
    expect(printers()).toEqual([200, 300]);
    useProjectStore.getState().setActive('b');
    expect(useBoxStore.getState().params.printer.bedX).toBe(300);
    expect(printers()).toEqual([200, 300]);
    useProjectStore.getState().setActive('a');
    expect(printers()).toEqual([200, 300]);
    // A real printer edit still applies to the whole project.
    useBoxStore.getState().set('printer', { ...useBoxStore.getState().params.printer, bedX: 250 });
    expect(printers()).toEqual([250, 250]);
  });

  it('does not bring an old printer back when undoing in a box that was out of the editor', () => {
    useProjectStore.getState().openProject(handMade([{ id: 'a', params: DEFAULT_PARAMS }, { id: 'b', params: DEFAULT_PARAMS }]));
    useProjectStore.getState().setActive('b');
    useBoxStore.getState().set('width', 90);
    useProjectStore.getState().setActive('a');
    useBoxStore.getState().set('printer', { ...DEFAULT_PARAMS.printer, bedX: 333 });
    expect(printers()).toEqual([333, 333]);
    useProjectStore.getState().setActive('b');
    useBoxStore.getState().undo();
    expect(useBoxStore.getState().params.width).toBe(DEFAULT_PARAMS.width);
    expect(printers()).toEqual([333, 333]);
    useBoxStore.getState().redo();
    expect(box('b').params.width).toBe(90);
    expect(printers()).toEqual([333, 333]);
  });

  it('autosaves the project under boxsmith:project:v1', () => {
    useProjectStore.getState().setName('Desk drawer');
    expect(saved().project.name).toBe('Desk drawer');
    useBoxStore.getState().set('depth', 45);
    expect(saved().project.boxes[0].params.depth).toBe(45);
    expect(saved().activeId).toBe(useProjectStore.getState().activeId);
    expect(saved()).not.toHaveProperty('notice');
  });

  it('keeps working when the autosave cannot be written', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    failing.add(PROJECT_AUTOSAVE_KEY);
    expect(() => useProjectStore.getState().openProject(handMade([{ id: 'a', params: { ...DEFAULT_PARAMS, width: 63 } }]))).not.toThrow();
    expect(useBoxStore.getState().params.width).toBe(63);
    expect(autosaveFailed()).toBe(true);
    expect(() => useBoxStore.getState().set('depth', 46)).not.toThrow();
    expect(box('a').params.depth).toBe(46);
    expect(warn).toHaveBeenCalledTimes(1); // once, not on every write
    // No localStorage at all.
    vi.stubGlobal('localStorage', null);
    expect(() => useBoxStore.getState().set('depth', 47)).not.toThrow();
    expect(autosaveFailed()).toBe(true);
    // Storage is back: the next write saves and clears the failure.
    stubStorage();
    failing.clear();
    useBoxStore.getState().set('depth', 48);
    expect(autosaveFailed()).toBe(false);
    expect(saved().project.boxes[0].params.depth).toBe(48);
  });

  it('does not add a box past MAX_BOXES', () => {
    const boxes = Array.from({ length: MAX_BOXES }, (_, i) => ({ id: `b${i}`, params: DEFAULT_PARAMS }));
    useProjectStore.getState().openProject(handMade(boxes));
    useProjectStore.getState().addBox('blank');
    useProjectStore.getState().addBox('duplicate');
    expect(useProjectStore.getState().project.boxes).toHaveLength(MAX_BOXES);
    expect(useProjectStore.getState().activeId).toBe('b0');
  });

  it('ignores a project without boxes', () => {
    const before = useProjectStore.getState().project;
    useProjectStore.getState().openProject({ ...before, boxes: [] });
    expect(useProjectStore.getState().project).toBe(before);
  });

  it('keeps quantities whole and between 1 and MAX_QUANTITY', () => {
    const id = useProjectStore.getState().activeId;
    useProjectStore.getState().setQuantity(id, 3.6);
    expect(box(id).quantity).toBe(4);
    useProjectStore.getState().setQuantity(id, 500);
    expect(box(id).quantity).toBe(MAX_QUANTITY);
    useProjectStore.getState().setQuantity(id, -2);
    expect(box(id).quantity).toBe(1);
    useProjectStore.getState().setQuantity(id, NaN);
    expect(box(id).quantity).toBe(1);
  });

  it('cuts names without leaving half an emoji', () => {
    // An emoji is 2 UTF-16 units; a cut between them leaves a lone surrogate, which Postgres jsonb rejects.
    const p = projectFromParams(DEFAULT_PARAMS);
    p.boxes[0].name = `${'a'.repeat(79)}😀`; // not via parseProject, so longer than BOX_NAME_MAX (80)
    useProjectStore.getState().openProject(p);
    const id = useProjectStore.getState().activeId;
    useProjectStore.getState().addBox('duplicate');
    expect(box(useProjectStore.getState().activeId).name).toBe('a'.repeat(79));
    useProjectStore.getState().renameBox(id, `${'b'.repeat(79)}😀`);
    expect(box(id).name).toBe('b'.repeat(79));
    // 78 b + space + the emoji's first half: the half is dropped, then the trailing space.
    useProjectStore.getState().renameBox(id, `${'b'.repeat(78)} 😀`);
    expect(box(id).name).toBe('b'.repeat(78));
    useProjectStore.getState().setName(`  ${'c'.repeat(119)}😀`);
    expect(useProjectStore.getState().project.name).toBe('c'.repeat(119));
  });
});

const autosave = (state: unknown) => mem.set(PROJECT_AUTOSAVE_KEY, JSON.stringify({ state, version: 0 }));
const backup = () => JSON.parse(mem.get(PROJECT_BACKUP_KEY)!);

/** A page load: fresh copies of the stores, started as main.tsx starts them, from what localStorage holds now. */
async function reload() {
  vi.resetModules();
  const projectModule = await import('../../src/store/useProjectStore');
  const { useBoxStore } = await import('../../src/store/useBoxStore');
  await import('../../src/store/bootstrap');
  return { ...projectModule, useBoxStore };
}

describe('project store on page load', () => {
  beforeEach(() => {
    mem.clear();
    // Whatever .env.local says: these are about the local project alone.
    vi.stubEnv('VITE_CLOUD_ENABLED', 'false');
  });

  it('turns the old single-box autosave into a one-box project', async () => {
    mem.set(LEGACY_AUTOSAVE_KEY, JSON.stringify({ state: { params: { ...DEFAULT_PARAMS, width: 99 } }, version: 0 }));
    const fresh = await reload();
    const { project } = fresh.useProjectStore.getState();
    expect(project.boxes).toHaveLength(1);
    expect(project.boxes[0].params.width).toBe(99);
    expect(fresh.useBoxStore.getState().params.width).toBe(99);
  });

  it('restores the saved project and its active box', async () => {
    const project = handMade([{ id: 'a', params: withBedX(200) }, { id: 'b', params: { ...DEFAULT_PARAMS, width: 55 } }]);
    autosave({ project, activeId: 'b' });
    const fresh = await reload();
    expect(fresh.useProjectStore.getState().activeId).toBe('b');
    expect(fresh.useProjectStore.getState().project).toEqual(project);
    expect(fresh.useBoxStore.getState().params.width).toBe(55);
    expect(fresh.useProjectStore.getState().notice).toBeNull();
  });

  describe('with a project from a newer Boxsmith', () => {
    const newer = { app: 'boxsmith', format: PROJECT_FORMAT + 1, name: 'From the future', boxes: [{ id: 'z', params: {} }], shelves: [1] };

    beforeEach(() => {
      mem.set(LEGACY_AUTOSAVE_KEY, JSON.stringify({ state: { params: { ...DEFAULT_PARAMS, width: 99 } }, version: 0 }));
      autosave({ project: newer, activeId: 'z' });
    });

    it('keeps a copy, shows the older autosave and leaves the newer one in place until the first edit', async () => {
      const before = mem.get(PROJECT_AUTOSAVE_KEY);
      const fresh = await reload();
      const s = fresh.useProjectStore.getState();
      expect(JSON.parse(mem.get(NEWER_PROJECT_KEY)!)).toEqual(newer);
      expect(s.project.boxes[0].params.width).toBe(99);
      expect(s.notice).toBe('This project was saved by a newer version of Boxsmith. An older copy is shown; the newer one has been kept.');
      expect(mem.get(PROJECT_AUTOSAVE_KEY)).toBe(before);
      fresh.useBoxStore.getState().set('depth', 33);
      expect(saved().project.format).toBe(PROJECT_FORMAT);
      expect(saved()).not.toHaveProperty('notice');
      s.dismissNotice();
      expect(fresh.useProjectStore.getState().notice).toBeNull();
    });

    it('does not claim a copy was kept when it could not be written', async () => {
      failing.add(NEWER_PROJECT_KEY);
      const fresh = await reload();
      expect(fresh.useProjectStore.getState().notice).toBe('This project was saved by a newer version of Boxsmith. An older copy is shown.');
    });
  });

  describe('with a share link in the URL', () => {
    /** Like the browser: replacing the URL changes location.hash. */
    function stubUrl(hash: string) {
      const loc = { hash, pathname: '/app', search: '?x=1' };
      const replaceState = vi.fn((_state: unknown, _title: string, url: string) => void (loc.hash = new URL(url, 'https://x').hash));
      vi.stubGlobal('location', loc);
      vi.stubGlobal('history', { replaceState });
      return { loc, replaceState };
    }
    const link = (p: Project) => `#P=${encodeProject(p)}`;
    const local = handMade([{ id: 'l1', params: DEFAULT_PARAMS }]);
    const s1 = handMade([{ id: 's1', params: { ...DEFAULT_PARAMS, width: 61 } }, { id: 's2', params: DEFAULT_PARAMS }]);
    const s2 = handMade([{ id: 't1', params: { ...DEFAULT_PARAMS, width: 62 } }]);

    beforeEach(() => autosave({ project: local, activeId: 'l1' }));

    it('opens the link in place of the local project and keeps a backup', async () => {
      const { loc, replaceState } = stubUrl(link(s1));
      const fresh = await reload();
      expect(fresh.useProjectStore.getState().project).toEqual(s1);
      expect(fresh.useBoxStore.getState().params.width).toBe(61);
      expect(backup()).toEqual(local);
      expect(fresh.useProjectStore.getState().openedFromLink).toBe(true);
      // The link has been used up; a reload keeps the autosave.
      expect(replaceState).toHaveBeenCalledWith(null, '', '/app?x=1');
      expect(loc.hash).toBe('');
      // Any edit, including a rename, makes the linked project the user's own.
      fresh.useProjectStore.getState().setName('Mine now');
      expect(fresh.useProjectStore.getState().openedFromLink).toBe(false);
    });

    it('clears openedFromLink when another project is opened directly', async () => {
      stubUrl(link(s1));
      const fresh = await reload();
      expect(fresh.useProjectStore.getState().openedFromLink).toBe(true);
      fresh.useProjectStore.getState().openProject(local);
      expect(fresh.useProjectStore.getState().openedFromLink).toBe(false);
    });

    it('keeps the first backup while the user only follows links, and backs up an edited one', async () => {
      stubUrl(link(s1));
      await reload();
      stubUrl(link(s1)); // the same link again
      await reload();
      expect(backup()).toEqual(local);
      stubUrl(link(s2));
      const fresh = await reload();
      expect(fresh.useProjectStore.getState().project).toEqual(s2);
      expect(backup()).toEqual(local);
      fresh.useBoxStore.getState().set('width', 64);
      expect(fresh.useProjectStore.getState().openedFromLink).toBe(false);
      stubUrl(link(s1));
      await reload();
      expect(backup().boxes[0].params.width).toBe(64);
    });

    it('opens an old #p= link as a one-box project', async () => {
      const { loc } = stubUrl(`#p=${encodeParams({ ...DEFAULT_PARAMS, width: 66 })}`);
      const fresh = await reload();
      expect(fresh.useProjectStore.getState().project.boxes).toHaveLength(1);
      expect(fresh.useBoxStore.getState().params.width).toBe(66);
      expect(backup()).toEqual(local);
      expect(loc.hash).toBe('');
    });

    it('still opens the link when the backup cannot be written', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      failing.add(PROJECT_BACKUP_KEY);
      stubUrl(link(s1));
      const fresh = await reload();
      expect(fresh.useProjectStore.getState().project).toEqual(s1);
      expect(fresh.useBoxStore.getState().params.width).toBe(61);
      expect(mem.has(PROJECT_BACKUP_KEY)).toBe(false);
    });

    it('drops a link it could not open on the first edit, not on a box switch', async () => {
      const { loc } = stubUrl('#P=not-a-link');
      const project = handMade([{ id: 'a', params: DEFAULT_PARAMS }, { id: 'b', params: { ...DEFAULT_PARAMS, width: 55 } }]);
      autosave({ project, activeId: 'a' });
      const fresh = await reload();
      expect(fresh.useProjectStore.getState().project).toEqual(project);
      fresh.useProjectStore.getState().setActive('b');
      expect(loc.hash).toBe('#P=not-a-link');
      fresh.useBoxStore.getState().set('width', 42);
      expect(loc.hash).toBe('');
    });
  });
});

describe('cloud project copies', () => {
  const A = '0b6f1f9e-3c1a-4c6e-9d36-1b2f8a1e7c01';
  const B = '5d4c3b2a-1f0e-4d9c-8b7a-6e5f4d3c2b1a';
  const keyA = `boxsmith:project:${A}`;
  const keyB = `boxsmith:project:${B}`;
  const local = handMade([{ id: 'l1', params: { ...DEFAULT_PARAMS, width: 71 } }]);
  const cloudA = { ...handMade([{ id: 'a1', params: { ...DEFAULT_PARAMS, width: 81 } }, { id: 'a2', params: DEFAULT_PARAMS }]), name: 'Cloud A' };
  const cloudB = { ...handMade([{ id: 'b1', params: { ...DEFAULT_PARAMS, width: 91 } }]), name: 'Cloud B' };
  const stored = (key: string) => (mem.has(key) ? JSON.parse(mem.get(key)!).state : undefined);
  const copy = (key: string, state: unknown) => mem.set(key, JSON.stringify({ state, version: 0 }));
  const OWNER = 'u1';
  const link = (id: string, revision: number, ownerId = OWNER) => ({ id, revision, savedAt: '2026-12-09T00:00:00.000Z', ownerId });

  /** A browser URL that history.pushState / replaceState really change. */
  function stubUrl(pathname: string) {
    const loc = { pathname, search: '', hash: '' };
    const go = (_s: unknown, _t: string, url: string) => {
      const u = new URL(url, 'https://x');
      Object.assign(loc, { pathname: u.pathname, search: u.search, hash: u.hash });
    };
    vi.stubGlobal('location', loc);
    vi.stubGlobal('history', { pushState: vi.fn(go), replaceState: vi.fn(go) });
    return loc;
  }

  /** A page load of the stores alone (the cloud sync is not started), with cloud saving on. */
  async function load(pathname: string) {
    stubUrl(pathname);
    vi.resetModules();
    const store = await import('../../src/store/useProjectStore');
    const { useBoxStore } = await import('../../src/store/useBoxStore');
    const router = await import('../../src/router');
    return { ...store, useBoxStore, ...router };
  }

  beforeEach(() => {
    mem.clear();
    vi.stubEnv('VITE_CLOUD_ENABLED', 'true');
    autosave({ project: local, activeId: 'l1' });
  });

  it('keeps one copy per project and never writes a project under another key', async () => {
    const s = await load('/');
    expect(s.projectKey()).toBe(PROJECT_AUTOSAVE_KEY);
    s.useProjectStore.getState().setName('Local work');
    const localSaved = mem.get(PROJECT_AUTOSAVE_KEY);

    s.navigate(`/p/${A}`);
    // Held until the sync knows whose copy it may show: a stand-in, never the local project, and nothing written.
    expect(s.projectKey()).toBe(HELD_PROJECT_KEY);
    expect(s.useProjectStore.getState().project.name).toBe('Untitled project');
    s.showCloudCopy(A);
    expect(s.projectKey()).toBe(keyA);
    // Nothing on this device yet: still a stand-in, and nothing written until the cloud answers.
    expect(s.useProjectStore.getState().project.name).toBe('Untitled project');
    expect(s.useProjectStore.getState().cloud).toBeNull();
    expect(mem.has(keyA)).toBe(false);
    expect(s.useProjectStore.getState().showCloudVersion(A, cloudA, 3, OWNER)).toBe(true);
    expect(stored(keyA)).toMatchObject({ project: cloudA, cloud: { id: A, revision: 3, ownerId: OWNER }, dirty: false });
    expect(s.useBoxStore.getState().params.width).toBe(81);
    s.useBoxStore.getState().set('depth', 44);
    expect(stored(keyA)).toMatchObject({ dirty: true, project: { boxes: [{ params: { depth: 44 } }, {}] } });
    expect(mem.get(PROJECT_AUTOSAVE_KEY)).toBe(localSaved);

    copy(keyB, { project: cloudB, activeId: 'b1', cloud: link(B, 1), dirty: false });
    const savedA = mem.get(keyA);
    s.navigate(`/p/${B}`);
    s.showCloudCopy(B);
    expect(s.useProjectStore.getState().project).toEqual(cloudB);
    expect(s.useBoxStore.getState().params.width).toBe(91);
    s.useProjectStore.getState().renameBox('b1', 'Bins');
    expect(mem.get(keyA)).toBe(savedA);

    s.navigate('/');
    expect(s.projectKey()).toBe(PROJECT_AUTOSAVE_KEY);
    expect(s.useProjectStore.getState().project.name).toBe('Local work');
    expect(s.useProjectStore.getState().cloud).toBeNull();
    expect(s.useBoxStore.getState().params.width).toBe(71);
    expect(s.useBoxStore.getState().history.past).toHaveLength(0);
    expect(mem.get(PROJECT_AUTOSAVE_KEY)).toBe(localSaved);
    expect(stored(keyB).project.boxes[0].name).toBe('Bins');
  });

  it('restores the copy, its cloud link and unsaved changes after a reload', async () => {
    copy(keyA, { project: cloudA, activeId: 'a2', cloud: link(A, 3), dirty: false });
    let s = await load(`/p/${A}`);
    s.showCloudCopy(A);
    expect(s.projectKey()).toBe(keyA);
    expect(s.useProjectStore.getState()).toMatchObject({ project: cloudA, activeId: 'a2', cloud: link(A, 3), dirty: false });
    s.useBoxStore.getState().set('width', 55);
    s = await load(`/p/${A}`);
    s.showCloudCopy(A);
    expect(s.useProjectStore.getState()).toMatchObject({ activeId: 'a2', cloud: link(A, 3), dirty: true });
    expect(s.useBoxStore.getState().params.width).toBe(55);
  });

  it('marks only cloud copies dirty', async () => {
    const s = await load('/');
    s.useBoxStore.getState().set('width', 52);
    expect(stored(PROJECT_AUTOSAVE_KEY).dirty).toBe(false);
    // A cloud link stored under the local key is ignored.
    copy(PROJECT_AUTOSAVE_KEY, { project: local, activeId: 'l1', cloud: link(A, 3), dirty: true });
    const fresh = await load('/');
    expect(fresh.useProjectStore.getState()).toMatchObject({ cloud: null, dirty: false });
  });

  it('turns the old single-box autosave into the local project only', async () => {
    mem.clear();
    mem.set(LEGACY_AUTOSAVE_KEY, JSON.stringify({ state: { params: { ...DEFAULT_PARAMS, width: 99 } }, version: 0 }));
    const s = await load(`/p/${A}`);
    expect(s.useProjectStore.getState().project.boxes[0].params.width).toBe(DEFAULT_PARAMS.width);
    s.showCloudCopy(A);
    expect(s.useProjectStore.getState().project.boxes[0].params.width).toBe(DEFAULT_PARAMS.width);
    s.navigate('/');
    expect(s.useProjectStore.getState().project.boxes[0].params.width).toBe(99);
    s.navigate(`/p/${B}`);
    s.showCloudCopy(B);
    expect(s.useProjectStore.getState().project.boxes[0].params.width).toBe(DEFAULT_PARAMS.width);
  });

  it('guards every key against a project from a newer Boxsmith', async () => {
    const newer = { app: 'boxsmith', format: PROJECT_FORMAT + 1, name: 'From the future', boxes: [{ id: 'z', params: {} }] };
    copy(keyA, { project: newer, activeId: 'z', cloud: link(A, 9), dirty: true });
    const s = await load('/');
    s.navigate(`/p/${A}`);
    s.showCloudCopy(A);
    const state = s.useProjectStore.getState();
    expect(state.notice).toContain('saved by a newer version of Boxsmith');
    expect(state).toMatchObject({ cloud: null, dirty: false });
    expect(JSON.parse(mem.get(NEWER_PROJECT_KEY)!)).toEqual(newer);
    expect(stored(keyA).project).toEqual(newer);
    s.navigate('/');
    expect(s.useProjectStore.getState().notice).toBeNull();
  });

  it('opens an unreadable copy as empty, never as the project shown before', async () => {
    mem.set(keyA, '{not json');
    const s = await load('/');
    s.navigate(`/p/${A}`);
    s.showCloudCopy(A);
    expect(s.useProjectStore.getState().project.name).toBe('Untitled project');
    s.useProjectStore.getState().setName('Typed during loading');
    expect(stored(keyA).project.boxes[0].params.width).toBe(DEFAULT_PARAMS.width);
    expect(stored(PROJECT_AUTOSAVE_KEY).project).toEqual(local);
  });

  it('shows a cloud version only in the store of that project', async () => {
    const s = await load(`/p/${A}`);
    // Held: not even this project's own version lands before the sync lets the copy show.
    expect(s.useProjectStore.getState().showCloudVersion(A, cloudA, 1, OWNER)).toBe(false);
    s.showCloudCopy(A);
    expect(s.useProjectStore.getState().showCloudVersion(B, cloudB, 1, OWNER)).toBe(false);
    expect(mem.has(keyA)).toBe(false);
    expect(mem.has(keyB)).toBe(false);
    s.navigate('/');
    expect(s.useProjectStore.getState().showCloudVersion(A, cloudA, 1, OWNER)).toBe(false);
    expect(stored(PROJECT_AUTOSAVE_KEY).project).toEqual(local);
  });

  it('records a save, keeping the copy dirty when it changed during the save', async () => {
    copy(keyA, { project: cloudA, activeId: 'a1', cloud: link(A, 3), dirty: false });
    const s = await load(`/p/${A}`);
    s.showCloudCopy(A);
    s.useBoxStore.getState().set('width', 60);
    let snapshot = s.useProjectStore.getState().project;
    s.useBoxStore.getState().set('width', 61); // while the save runs
    s.recordCloudSave(A, 3, 4, snapshot);
    expect(s.useProjectStore.getState()).toMatchObject({ cloud: { id: A, revision: 4 }, dirty: true });
    snapshot = s.useProjectStore.getState().project;
    s.recordCloudSave(A, 3, 5, snapshot); // based on an old revision: ignored
    expect(s.useProjectStore.getState().cloud?.revision).toBe(4);
    s.recordCloudSave(A, 4, 5, snapshot);
    expect(s.useProjectStore.getState()).toMatchObject({ cloud: { id: A, revision: 5, ownerId: OWNER }, dirty: false });
    expect(stored(keyA)).toMatchObject({ cloud: { id: A, revision: 5, ownerId: OWNER }, dirty: false });
  });

  it('records a save that finishes after the user has left the project in its stored copy', async () => {
    copy(keyA, { project: cloudA, activeId: 'a1', cloud: link(A, 3), dirty: false });
    const s = await load(`/p/${A}`);
    s.showCloudCopy(A);
    s.useBoxStore.getState().set('width', 60);
    const snapshot = s.useProjectStore.getState().project;
    s.navigate('/');
    s.recordCloudSave(A, 3, 4, snapshot);
    expect(stored(keyA)).toMatchObject({ cloud: { id: A, revision: 4, ownerId: OWNER }, dirty: false, project: { boxes: [{ params: { width: 60 } }, {}] } });
    expect(stored(PROJECT_AUTOSAVE_KEY).project).toEqual(local);
    // A copy removed meanwhile (sign-out) stays removed.
    mem.delete(keyA);
    s.recordCloudSave(A, 4, 5, snapshot);
    expect(mem.has(keyA)).toBe(false);
  });

  it('seeds, rebases and forgets copies', async () => {
    const s = await load('/');
    s.seedCloudCopy(A, cloudA, 1, OWNER);
    expect(stored(keyA)).toMatchObject({ project: cloudA, activeId: 'a1', cloud: { id: A, revision: 1, ownerId: OWNER }, dirty: false });
    s.navigate(`/p/${A}`);
    s.showCloudCopy(A);
    expect(s.useProjectStore.getState().project).toEqual(cloudA);
    s.rebaseCloudCopy(A, 6);
    expect(stored(keyA)).toMatchObject({ cloud: { id: A, revision: 6, ownerId: OWNER }, dirty: true });
    s.forgetCloudCopy(A); // shown: kept
    expect(mem.has(keyA)).toBe(true);
    s.navigate('/');
    s.forgetCloudCopy(A);
    expect(mem.has(keyA)).toBe(false);
  });

  it('holds a cloud project’s copy back until it may show, and never stores the stand-in', async () => {
    copy(keyA, { project: cloudA, activeId: 'a1', cloud: link(A, 3), dirty: true });
    const before = new Map(mem);
    const s = await load(`/p/${A}`);
    expect(s.projectKey()).toBe(HELD_PROJECT_KEY);
    expect(s.useProjectStore.getState()).toMatchObject({ project: { name: 'Untitled project' }, cloud: null, dirty: false });
    expect(s.useBoxStore.getState().params.width).toBe(DEFAULT_PARAMS.width);
    s.useBoxStore.getState().set('width', 33);
    s.useProjectStore.getState().setName('Typed while held');
    expect(mem).toEqual(before);
    s.showCloudCopy(A);
    expect(s.useProjectStore.getState()).toMatchObject({ project: cloudA, cloud: link(A, 3), dirty: true });
    s.hideCloudCopy();
    expect(s.projectKey()).toBe(HELD_PROJECT_KEY);
    expect(s.useProjectStore.getState().project.name).toBe('Untitled project');
    // Leaving the page forgets the permission: coming back is held again.
    s.showCloudCopy(A);
    s.navigate('/');
    s.navigate(`/p/${A}`);
    expect(s.projectKey()).toBe(HELD_PROJECT_KEY);
    expect(stored(keyA)).toMatchObject({ project: cloudA, dirty: true });
  });

  it('counts a copy without an owner as nobody’s: it opens empty', async () => {
    const { ownerId: _, ...unowned } = link(A, 3);
    copy(keyA, { project: cloudA, activeId: 'a1', cloud: unowned, dirty: true });
    const s = await load(`/p/${A}`);
    expect(s.cloudCopyInfo(A)).toEqual({ id: A, ownerId: null, dirty: false });
    expect(s.readCloudCopy(A)).toBeNull();
    s.showCloudCopy(A);
    expect(s.useProjectStore.getState()).toMatchObject({ project: { name: 'Untitled project' }, cloud: null, dirty: false });
  });

  it('lists, reads and drops copies; the one on screen is hidden before it goes', async () => {
    copy(keyA, { project: cloudA, activeId: 'a1', cloud: link(A, 3), dirty: false });
    copy(keyB, { project: cloudB, activeId: 'b1', cloud: link(B, 1, 'u2'), dirty: true });
    mem.set('boxsmith:project:0b6f1f9e-3c1a-4c6e-9d36-1b2f8a1e7c02', '{not json');
    const s = await load(`/p/${A}`);
    expect(s.listCloudCopies()).toEqual(
      expect.arrayContaining([
        { id: A, ownerId: OWNER, dirty: false },
        { id: B, ownerId: 'u2', dirty: true },
        { id: '0b6f1f9e-3c1a-4c6e-9d36-1b2f8a1e7c02', ownerId: null, dirty: false },
      ]),
    );
    expect(s.readCloudCopy(B)).toEqual({ project: cloudB, cloud: link(B, 1, 'u2'), dirty: true });
    s.showCloudCopy(A);
    s.useBoxStore.getState().set('width', 57);
    // What the store holds counts for the copy on screen.
    expect(s.readCloudCopy(A)).toMatchObject({ cloud: link(A, 3), dirty: true, project: { boxes: [{ params: { width: 57 } }, {}] } });

    s.dropCloudCopies((c) => c.ownerId !== 'u2');
    expect(s.projectKey()).toBe(HELD_PROJECT_KEY);
    expect(s.useProjectStore.getState().project.name).toBe('Untitled project');
    expect([...mem.keys()].filter((k) => k.startsWith('boxsmith:project:') && k !== PROJECT_AUTOSAVE_KEY)).toEqual([keyB]);
    s.useBoxStore.getState().set('width', 58);
    expect(mem.has(keyA)).toBe(false);
  });

  it('keeps everything in the local project while cloud saving is off', async () => {
    vi.stubEnv('VITE_CLOUD_ENABLED', 'false');
    const s = await load(`/p/${A}`);
    expect(s.projectKey()).toBe(PROJECT_AUTOSAVE_KEY);
    expect(s.useProjectStore.getState().project).toEqual(local);
  });

  it('activates a requested box on project open via selectBoxOnOpen and reads local project snapshot', async () => {
    const multiLocal = handMade([
      { id: 'l1', params: { ...DEFAULT_PARAMS, width: 71 } },
      { id: 'l2', params: { ...DEFAULT_PARAMS, width: 72 } },
    ]);
    autosave({ project: multiLocal, activeId: 'l1' });
    const s = await load('/');
    expect(s.readLocalProject()).toEqual(multiLocal);

    // Select a specific box inside cloud project A before navigating to it
    s.selectBoxOnOpen(keyA, 'a2');
    s.navigate(`/p/${A}`);
    s.showCloudCopy(A);
    expect(s.useProjectStore.getState().showCloudVersion(A, cloudA, 3, OWNER)).toBe(true);
    expect(s.useProjectStore.getState().activeId).toBe('a2');
    // Local project snapshot remains readable while viewing a cloud project
    expect(s.readLocalProject()).toEqual(multiLocal);

    // Select a specific box inside the local project before navigating back
    s.selectBoxOnOpen(PROJECT_AUTOSAVE_KEY, 'l2');
    s.navigate('/');
    expect(s.useProjectStore.getState().activeId).toBe('l2');
    expect(s.useBoxStore.getState().params.width).toBe(72);

    // Unknown box id falls back cleanly to the first box on cloud load
    s.selectBoxOnOpen(keyB, 'missing-id');
    s.navigate(`/p/${B}`);
    s.showCloudCopy(B);
    expect(s.useProjectStore.getState().showCloudVersion(B, cloudB, 1, OWNER)).toBe(true);
    expect(s.useProjectStore.getState().activeId).toBe('b1');
  });
});
