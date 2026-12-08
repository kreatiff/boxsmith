import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS, type BoxParams } from '../../src/model/schema';
import { MAX_BOXES, MAX_QUANTITY, PROJECT_FORMAT, projectFromParams, type Project } from '../../src/model/project';
import { encodeProject } from '../../src/model/urlState';

vi.mock('../../src/worker/client', () => ({ geometryWorker: () => ({ build: async () => { throw new Error('no worker in tests'); } }) }));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
});

type ProjectStoreModule = typeof import('../../src/store/useProjectStore');
type BoxStoreModule = typeof import('../../src/store/useBoxStore');

let useProjectStore: ProjectStoreModule['useProjectStore'];
let useBoxStore: BoxStoreModule['useBoxStore'];

beforeAll(async () => {
  // The old single-box autosave, written by zustand persist.
  mem.set('box-designer:v1', JSON.stringify({ state: { params: { ...DEFAULT_PARAMS, width: 99 } }, version: 0 }));
  ({ useProjectStore } = await import('../../src/store/useProjectStore'));
  ({ useBoxStore } = await import('../../src/store/useBoxStore'));
});

const withPrinter = (bedX: number): BoxParams => ({ ...DEFAULT_PARAMS, printer: { ...DEFAULT_PARAMS.printer, bedX } });

const handMade = (boxes: { id: string; params: BoxParams }[]): Project => ({
  app: 'boxsmith',
  format: PROJECT_FORMAT,
  name: 'Hand made',
  boxes: boxes.map((b) => ({ ...b, name: b.id.toUpperCase(), quantity: 1 })),
});

describe('project store', () => {
  beforeEach(() => useProjectStore.getState().openProject(useProjectStore.getState().project));

  it('turns the old single-box autosave into a one-box project', () => {
    const { project } = useProjectStore.getState();
    expect(project.boxes).toHaveLength(1);
    expect(project.boxes[0].params.width).toBe(99);
    expect(useBoxStore.getState().params.width).toBe(99);
  });

  it('writes editor changes into the active box', () => {
    useBoxStore.getState().set('depth', 44);
    const { project, activeId } = useProjectStore.getState();
    expect(project.boxes.find((b) => b.id === activeId)!.params.depth).toBe(44);
  });

  it('keeps each box’s own undo history when switching', async () => {
    const first = useProjectStore.getState().activeId;
    useBoxStore.getState().set('width', 70);
    await new Promise((r) => setTimeout(r, 650)); // past the 600 ms coalescing window
    useBoxStore.getState().set('width', 71);
    const firstPast = useBoxStore.getState().history.past.length;
    useProjectStore.getState().addBox('blank');
    expect(useBoxStore.getState().history.past).toHaveLength(0);
    useProjectStore.getState().setActive(first);
    expect(useBoxStore.getState().history.past).toHaveLength(firstPast);
    expect(useBoxStore.getState().params.width).toBe(71);
  });

  it('duplicates the active box and never removes the last box', () => {
    const before = useProjectStore.getState().activeId;
    useProjectStore.getState().addBox('duplicate');
    const { project, activeId } = useProjectStore.getState();
    expect(activeId).not.toBe(before);
    expect(project.boxes.find((b) => b.id === activeId)!.params).toEqual(project.boxes.find((b) => b.id === before)!.params);
    for (const b of [...project.boxes]) useProjectStore.getState().removeBox(b.id);
    expect(useProjectStore.getState().project.boxes).toHaveLength(1);
  });

  it('applies a printer change to every box', () => {
    useProjectStore.getState().addBox('blank');
    useBoxStore.getState().set('printer', { bedX: 180, bedY: 180, bedZ: 180 });
    for (const b of useProjectStore.getState().project.boxes) expect(b.params.printer.bedX).toBe(180);
  });

  it('persists the project under boxsmith:project:v1', () => {
    expect(JSON.parse(mem.get('boxsmith:project:v1')!).state.project.boxes.length).toBeGreaterThan(0);
  });

  it('does not treat switching boxes as an edit (each box keeps its own printer)', () => {
    useProjectStore.getState().openProject(handMade([{ id: 'a', params: withPrinter(200) }, { id: 'b', params: withPrinter(300) }]));
    const printers = () => useProjectStore.getState().project.boxes.map((b) => b.params.printer.bedX);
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

  it('does not add a box past MAX_BOXES', () => {
    const boxes = Array.from({ length: MAX_BOXES }, (_, i) => ({ id: `b${i}`, params: DEFAULT_PARAMS }));
    useProjectStore.getState().openProject(handMade(boxes));
    useProjectStore.getState().addBox('blank');
    useProjectStore.getState().addBox('duplicate');
    expect(useProjectStore.getState().project.boxes).toHaveLength(MAX_BOXES);
    expect(useProjectStore.getState().activeId).toBe('b0');
  });

  it('keeps quantities whole and between 1 and MAX_QUANTITY', () => {
    const id = useProjectStore.getState().activeId;
    const quantity = () => useProjectStore.getState().project.boxes.find((b) => b.id === id)!.quantity;
    useProjectStore.getState().setQuantity(id, 3.6);
    expect(quantity()).toBe(4);
    useProjectStore.getState().setQuantity(id, 500);
    expect(quantity()).toBe(MAX_QUANTITY);
    useProjectStore.getState().setQuantity(id, -2);
    expect(quantity()).toBe(1);
    useProjectStore.getState().setQuantity(id, NaN);
    expect(quantity()).toBe(1);
  });

  it('cuts names without leaving half an emoji', () => {
    // An emoji is 2 UTF-16 units; a cut between them leaves a lone surrogate, which Postgres jsonb rejects.
    const p = projectFromParams(DEFAULT_PARAMS);
    p.boxes[0].name = `${'a'.repeat(79)}😀`; // not via parseProject, so longer than BOX_NAME_MAX (80)
    useProjectStore.getState().openProject(p);
    const id = useProjectStore.getState().activeId;
    useProjectStore.getState().addBox('duplicate');
    const copy = useProjectStore.getState().activeId;
    expect(useProjectStore.getState().project.boxes.find((b) => b.id === copy)!.name).toBe('a'.repeat(79));
    useProjectStore.getState().renameBox(id, `${'b'.repeat(79)}😀`);
    expect(useProjectStore.getState().project.boxes.find((b) => b.id === id)!.name).toBe('b'.repeat(79));
    // 78 b + space + the emoji's first half: the half is dropped, then the trailing space.
    useProjectStore.getState().renameBox(id, `${'b'.repeat(78)} 😀`);
    expect(useProjectStore.getState().project.boxes.find((b) => b.id === id)!.name).toBe('b'.repeat(78));
    useProjectStore.getState().setName(`  ${'c'.repeat(119)}😀`);
    expect(useProjectStore.getState().project.name).toBe('c'.repeat(119));
  });
});

/** Fresh copies of both stores, as on a page load, with `saved` as the project autosave. */
async function freshStores(saved?: unknown) {
  if (saved === undefined) mem.delete('boxsmith:project:v1');
  else mem.set('boxsmith:project:v1', JSON.stringify({ state: saved, version: 0 }));
  vi.resetModules();
  const projectModule = await import('../../src/store/useProjectStore');
  const boxModule = await import('../../src/store/useBoxStore');
  return { ...projectModule, useBoxStore: boxModule.useBoxStore };
}

describe('project store on page load', () => {
  it('restores the saved project and its active box', async () => {
    const saved = handMade([{ id: 'a', params: withPrinter(200) }, { id: 'b', params: { ...DEFAULT_PARAMS, width: 55 } }]);
    const fresh = await freshStores({ project: saved, activeId: 'b' });
    expect(fresh.useProjectStore.getState().activeId).toBe('b');
    expect(fresh.useProjectStore.getState().project).toEqual(saved);
    expect(fresh.useBoxStore.getState().params.width).toBe(55);
    expect(fresh.useProjectStore.getState().notice).toBeNull();
  });

  it('keeps a project from a newer Boxsmith instead of overwriting it', async () => {
    const newer = { app: 'boxsmith', format: PROJECT_FORMAT + 1, name: 'From the future', boxes: [{ id: 'z', params: {} }], shelves: [1] };
    mem.delete('boxsmith:project:newer');
    const fresh = await freshStores({ project: newer, activeId: 'z' });
    const s = fresh.useProjectStore.getState();
    expect(fresh.NEWER_PROJECT_KEY).toBe('boxsmith:project:newer');
    expect(JSON.parse(mem.get('boxsmith:project:newer')!)).toEqual(newer);
    // The editor opens the old single-box autosave instead.
    expect(s.project.boxes[0].params.width).toBe(99);
    expect(s.notice).toMatch(/newer version of Boxsmith/);
    s.dismissNotice();
    expect(fresh.useProjectStore.getState().notice).toBeNull();
    // The notice is never saved.
    fresh.useBoxStore.getState().set('depth', 33);
    expect(JSON.parse(mem.get('boxsmith:project:v1')!).state).not.toHaveProperty('notice');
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

    afterEach(() => {
      vi.stubGlobal('location', undefined);
      vi.stubGlobal('history', undefined);
    });

    it('opens the link in place of the local project and keeps a backup', async () => {
      const shared = handMade([{ id: 's1', params: { ...DEFAULT_PARAMS, width: 61 } }, { id: 's2', params: DEFAULT_PARAMS }]);
      const { replaceState } = stubUrl(`#P=${encodeProject(shared)}`);
      const local = handMade([{ id: 'l1', params: DEFAULT_PARAMS }]);
      const fresh = await freshStores({ project: local, activeId: 'l1' });
      const { BACKUP_KEY } = await import('../../src/store/bootstrap');
      expect(fresh.useProjectStore.getState().project).toEqual(shared);
      expect(fresh.useBoxStore.getState().params.width).toBe(61);
      expect(JSON.parse(mem.get(BACKUP_KEY)!)).toEqual(local);
      // The link has been used up; a reload keeps the autosave.
      expect(replaceState).toHaveBeenCalledWith(null, '', '/app?x=1');
    });

    it('drops a link it could not open on the first edit, not on a box switch', async () => {
      const { loc } = stubUrl('#P=not-a-link');
      const saved = handMade([{ id: 'a', params: DEFAULT_PARAMS }, { id: 'b', params: { ...DEFAULT_PARAMS, width: 55 } }]);
      const fresh = await freshStores({ project: saved, activeId: 'a' });
      await import('../../src/store/bootstrap');
      expect(fresh.useProjectStore.getState().project).toEqual(saved);
      fresh.useProjectStore.getState().setActive('b');
      expect(loc.hash).toBe('#P=not-a-link');
      fresh.useBoxStore.getState().set('width', 42);
      expect(loc.hash).toBe('');
    });
  });
});
