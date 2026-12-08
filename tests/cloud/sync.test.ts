import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';
import { PROJECT_FORMAT, projectFromParams, type Project } from '../../src/model/project';
import { encodeProject } from '../../src/model/urlState';
import { PROJECT_AUTOSAVE_KEY } from '../../src/store/storageKeys';

vi.mock('../../src/worker/client', () => ({ geometryWorker: () => ({ build: async () => { throw new Error('no worker in tests'); } }) }));

const repo = vi.hoisted(() => ({
  loadProject: vi.fn(),
  saveProject: vi.fn(),
  createProject: vi.fn(),
}));
vi.mock('../../src/cloud/projects', async (importActual) => ({ ...(await importActual<object>()), ...repo }));

const A = '0b6f1f9e-3c1a-4c6e-9d36-1b2f8a1e7c01';
const B = '5d4c3b2a-1f0e-4d9c-8b7a-6e5f4d3c2b1a';
const keyA = `boxsmith:project:${A}`;
const keyB = `boxsmith:project:${B}`;
const user = { id: 'u1', email: 'maker@example.test' };

const named = (name: string, width: number): Project => ({ ...projectFromParams({ ...DEFAULT_PARAMS, width }), name });
const cloudA = named('Cloud A', 81);
const link = (id: string, revision: number) => ({ id, revision, savedAt: '2026-12-09T00:00:00.000Z' });

const mem = new Map<string, string>();
const memStorage = (m: Map<string, string>) => ({
  get length() {
    return m.size;
  },
  key: (i: number) => [...m.keys()][i] ?? null,
  getItem: (k: string) => m.get(k) ?? null,
  setItem: (k: string, v: string) => void m.set(k, String(v)),
  removeItem: (k: string) => void m.delete(k),
});
const stored = (key: string) => (mem.has(key) ? JSON.parse(mem.get(key)!).state : undefined);
const copy = (key: string, state: unknown) => mem.set(key, JSON.stringify({ state, version: 0 }));

/** Who the server thinks is signed in. */
let session: typeof user | null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url === '/api/auth/get-session') return json(session ? { session: {}, user: session } : null);
  if (url === '/api/auth/sign-in/email') return json({ user });
  if (url === '/api/auth/sign-out') return json({ success: true });
  return json({ code: 'NOT_FOUND', message: 'Not found' }, 404);
});

/** A browser: location and history that change together, and window / document events. */
function stubBrowser(path: string) {
  const url = new URL(path, 'https://boxsmith.test');
  const loc = { origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash, assign: vi.fn(), reload: vi.fn() };
  const go = (_s: unknown, _t: string, next: string) => {
    const u = new URL(next, url.origin);
    Object.assign(loc, { pathname: u.pathname, search: u.search, hash: u.hash });
  };
  const events = new EventTarget();
  vi.stubGlobal('location', loc);
  vi.stubGlobal('history', { pushState: vi.fn(go), replaceState: vi.fn(go) });
  vi.stubGlobal('window', events);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('localStorage', memStorage(mem));
  vi.stubGlobal('sessionStorage', memStorage(new Map()));
  vi.stubGlobal('fetch', fetchMock);
  return loc;
}

/** A page load at `path`, as main.tsx starts it. */
async function open(path: string) {
  const loc = stubBrowser(path);
  vi.resetModules();
  const projects = await import('../../src/store/useProjectStore');
  const { useBoxStore } = await import('../../src/store/useBoxStore');
  const { useAuthStore } = await import('../../src/store/useAuthStore');
  const sync = await import('../../src/cloud/sync');
  await import('../../src/store/bootstrap');
  const settled = () => vi.waitFor(() => expect(useAuthStore.getState().status).not.toBe('unknown'));
  return { loc, ...projects, useBoxStore, useAuthStore, ...sync, settled };
}

beforeEach(() => {
  mem.clear();
  session = user;
  vi.stubEnv('VITE_CLOUD_ENABLED', 'true');
  fetchMock.mockClear();
  repo.loadProject.mockReset().mockResolvedValue({ project: cloudA, revision: 3, shareId: null });
  repo.saveProject.mockReset().mockResolvedValue({ ok: true, revision: 4 });
  repo.createProject.mockReset().mockResolvedValue({ id: B, revision: 1 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('decideOnLoad', () => {
  it('takes the cloud version unless this copy has unsaved changes over an older revision', async () => {
    const { decideOnLoad } = await import('../../src/cloud/sync');
    expect(decideOnLoad(null, false, 3)).toBe('take-cloud');
    expect(decideOnLoad(link(A, 3), false, 3)).toBe('keep');
    expect(decideOnLoad(link(A, 2), false, 3)).toBe('take-cloud');
    expect(decideOnLoad(link(A, 3), true, 3)).toBe('keep');
    expect(decideOnLoad(link(A, 2), true, 3)).toBe('conflict');
  });
});

describe('opening /p/<id>', () => {
  it('waits for auth, covers the editor while loading, then shows the cloud version', async () => {
    let answer!: (v: unknown) => void;
    repo.loadProject.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const app = await open(`/p/${A}`);
    // Checking the session even without the signed-in hint: this page needs it.
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/get-session', expect.anything());
    expect(app.useSyncStore.getState().gate).toEqual({ kind: 'loading' });
    await vi.waitFor(() => expect(repo.loadProject).toHaveBeenCalledWith(A));
    expect(app.useSyncStore.getState().gate).toEqual({ kind: 'loading' });
    answer({ project: cloudA, revision: 3, shareId: null });
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(app.useSyncStore.getState().gate).toBeNull();
    expect(app.useProjectStore.getState()).toMatchObject({ project: cloudA, cloud: { id: A, revision: 3 }, dirty: false });
    expect(app.useBoxStore.getState().params.width).toBe(81);
    expect(repo.saveProject).not.toHaveBeenCalled();
  });

  it('sends changes kept on this device at once when the cloud has not moved on', async () => {
    const mine = named('Mine', 66);
    copy(keyA, { project: mine, activeId: mine.boxes[0].id, cloud: link(A, 3), dirty: true });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(repo.saveProject).toHaveBeenCalledWith(A, mine, 3));
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(stored(keyA)).toMatchObject({ cloud: { id: A, revision: 4 }, dirty: false });
  });

  it('asks when both changed; "Keep mine" saves over the cloud’s revision', async () => {
    const mine = named('Mine', 66);
    copy(keyA, { project: mine, activeId: mine.boxes[0].id, cloud: link(A, 2), dirty: true });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().conflict).toEqual({ revision: 3, open: true }));
    expect(app.useProjectStore.getState().project).toEqual(mine);
    expect(repo.saveProject).not.toHaveBeenCalled();
    await app.keepMine();
    await vi.waitFor(() => expect(repo.saveProject).toHaveBeenCalledWith(A, mine, 3));
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(app.useSyncStore.getState().conflict).toBeNull();
  });

  it('"Save mine as a copy" creates a project from this copy, opens it and drops the clashing copy', async () => {
    const mine = named('Mine', 66);
    copy(keyA, { project: mine, activeId: mine.boxes[0].id, cloud: link(A, 2), dirty: true });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().conflict).not.toBeNull());
    repo.loadProject.mockResolvedValue({ project: { ...mine, name: 'Mine (copy)' }, revision: 1, shareId: null });
    await app.saveMineAsCopy();
    expect(repo.createProject).toHaveBeenCalledWith({ ...mine, name: 'Mine (copy)' });
    expect(app.loc.pathname).toBe(`/p/${B}`);
    expect(app.projectKey()).toBe(keyB);
    expect(mem.has(keyA)).toBe(false);
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(app.useProjectStore.getState()).toMatchObject({ project: { name: 'Mine (copy)' }, cloud: { id: B, revision: 1 }, dirty: false });
  });

  it('"Save mine as a copy" keeps edits made while the copy is being created, and saves them', async () => {
    const mine = named('Mine', 66);
    copy(keyA, { project: mine, activeId: mine.boxes[0].id, cloud: link(A, 2), dirty: true });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().conflict).not.toBeNull());
    let created!: (v: unknown) => void;
    repo.createProject.mockReturnValueOnce(new Promise((r) => (created = r)));
    const saving = app.saveMineAsCopy();
    app.useProjectStore.getState().setQuantity(mine.boxes[0].id, 3);
    const edited = app.useProjectStore.getState().project;
    repo.loadProject.mockResolvedValue({ project: { ...mine, name: 'Mine (copy)' }, revision: 1, shareId: null });
    created({ id: B, revision: 1 });
    await saving;
    expect(app.projectKey()).toBe(keyB);
    const sent = { ...edited, name: 'Mine (copy)' };
    await vi.waitFor(() => expect(repo.saveProject).toHaveBeenCalledWith(B, sent, 1));
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(app.useProjectStore.getState()).toMatchObject({ project: sent, cloud: { id: B, revision: 4 }, dirty: false });
  });

  it('signed out: goes to / and asks to sign in, then comes back to the project', async () => {
    session = null;
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.loc.pathname).toBe('/'));
    expect(app.useSyncStore.getState().signIn).toEqual({ message: 'Sign in to open this project' });
    expect(app.projectKey()).toBe(PROJECT_AUTOSAVE_KEY);
    expect(repo.loadProject).not.toHaveBeenCalled();
    // Google and email links come back to the project.
    await app.useAuthStore.getState().sendMagicLink('maker@example.test');
    const magic = fetchMock.mock.calls.find(([url]) => url === '/api/auth/sign-in/magic-link');
    expect(JSON.parse(String(magic![1]?.body)).callbackURL).toBe(`https://boxsmith.test/p/${A}?auth=1`);
    session = user;
    await app.useAuthStore.getState().signInWithPassword('maker@example.test', 'Boxsmith1234');
    expect(app.loc.pathname).toBe(`/p/${A}`);
    expect(app.useSyncStore.getState().signIn).toBeNull();
    await vi.waitFor(() => expect(app.useProjectStore.getState().project).toEqual(cloudA));
    expect(app.useSyncStore.getState().offerSave).toBe(false);
  });

  it('leaves a project that is not in the account, and forgets its clean copy', async () => {
    copy(keyA, { project: cloudA, activeId: cloudA.boxes[0].id, cloud: link(A, 3), dirty: false });
    repo.loadProject.mockResolvedValue(null);
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.loc.pathname).toBe('/'));
    expect(mem.has(keyA)).toBe(false);
    expect(app.useProjectStore.getState().notice).toContain('not in your account');
  });

  it('opens a share link given at a project’s address into the local project at /', async () => {
    const shared = named('Shared', 61);
    const app = await open(`/p/${A}#P=${encodeProject(shared)}`);
    expect(app.loc.pathname).toBe('/');
    expect(app.loc.hash).toBe('');
    expect(app.projectKey()).toBe(PROJECT_AUTOSAVE_KEY);
    expect(stored(PROJECT_AUTOSAVE_KEY).project).toEqual(shared);
    expect(mem.has(keyA)).toBe(false);
  });
});

describe('the local project', () => {
  it('offers to save local work after signing in, once; "Not now" holds for the session', async () => {
    session = null;
    const work = named('Desk drawer', 70);
    copy(PROJECT_AUTOSAVE_KEY, { project: work, activeId: work.boxes[0].id, openedFromLink: false });
    const app = await open('/');
    expect(app.useAuthStore.getState().status).toBe('signed-out'); // no hint: no session check at all
    expect(fetchMock).not.toHaveBeenCalled();
    session = user;
    await app.useAuthStore.getState().signInWithPassword('maker@example.test', 'Boxsmith1234');
    expect(app.useSyncStore.getState().offerSave).toBe(true);
    app.notNow();
    expect(app.useSyncStore.getState().offerSave).toBe(false);
    app.useAuthStore.getState().sessionEnded();
    await app.useAuthStore.getState().signInWithPassword('maker@example.test', 'Boxsmith1234');
    expect(app.useSyncStore.getState().offerSave).toBe(false);
  });

  it('does not offer to save a blank project, or on a plain page load', async () => {
    session = null;
    const app = await open('/');
    session = user;
    await app.useAuthStore.getState().signInWithPassword('maker@example.test', 'Boxsmith1234');
    expect(app.useSyncStore.getState().offerSave).toBe(false);
    const work = named('Desk drawer', 70);
    copy(PROJECT_AUTOSAVE_KEY, { project: work, activeId: work.boxes[0].id, openedFromLink: false });
    mem.set('boxsmith:auth:hint', '1');
    const again = await open('/');
    await again.settled();
    expect(again.useAuthStore.getState().status).toBe('signed-in');
    expect(again.useSyncStore.getState().offerSave).toBe(false);
  });

  it('Save to account moves the local project into the account and starts the local one over', async () => {
    mem.set('boxsmith:auth:hint', '1');
    const work = named('Desk drawer', 70);
    work.boxes[0].params = { ...work.boxes[0].params, printer: { bedX: 180, bedY: 180, bedZ: 180 } };
    copy(PROJECT_AUTOSAVE_KEY, { project: work, activeId: work.boxes[0].id, openedFromLink: false });
    const app = await open('/');
    await app.settled();
    repo.loadProject.mockResolvedValue({ project: work, revision: 1, shareId: null });
    await app.saveToAccount();
    expect(repo.createProject).toHaveBeenCalledWith(work);
    expect(app.loc.pathname).toBe(`/p/${B}`);
    expect(app.useProjectStore.getState()).toMatchObject({ project: work, cloud: { id: B, revision: 1 } });
    const local = stored(PROJECT_AUTOSAVE_KEY);
    expect(local.project.name).toBe('Untitled project');
    expect(local.project.boxes[0].params.width).toBe(DEFAULT_PARAMS.width);
    expect(local.project.boxes[0].params.printer.bedX).toBe(180);
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(repo.saveProject).not.toHaveBeenCalled();
  });
});

describe('signing out', () => {
  it('asks about unsaved cloud changes, then removes every device copy and goes to /', async () => {
    mem.set('boxsmith:auth:hint', '1');
    copy(keyA, { project: cloudA, activeId: cloudA.boxes[0].id, cloud: link(A, 3), dirty: false });
    const other = named('Other', 50);
    copy(keyB, { project: other, activeId: other.boxes[0].id, cloud: link(B, 1), dirty: true });
    const newer = { app: 'boxsmith', format: PROJECT_FORMAT, name: 'Local', boxes: [{ id: 'l1', params: {} }] };
    copy(PROJECT_AUTOSAVE_KEY, { project: newer, activeId: 'l1' });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));

    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    await app.useAuthStore.getState().signOut();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('A project has changes that are not saved to your account yet'));
    expect(app.useAuthStore.getState().status).toBe('signed-in');
    expect(mem.has(keyB)).toBe(true);

    confirm.mockReturnValue(true);
    await app.useAuthStore.getState().signOut();
    expect(app.useAuthStore.getState().status).toBe('signed-out');
    expect(app.loc.pathname).toBe('/');
    expect(mem.has(keyA)).toBe(false);
    expect(mem.has(keyB)).toBe(false);
    expect(stored(PROJECT_AUTOSAVE_KEY).project.name).toBe('Local');
    expect(app.useSyncStore.getState()).toMatchObject({ status: null, signIn: null });
  });
});
