import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS } from '../../src/model/schema';
import { PROJECT_FORMAT, projectFromParams, type Project } from '../../src/model/project';
import { encodeProject } from '../../src/model/urlState';
import { HELD_PROJECT_KEY, PROJECT_AUTOSAVE_KEY, PROJECT_BACKUP_KEY } from '../../src/store/storageKeys';

vi.mock('../../src/worker/client', () => ({ geometryWorker: () => ({ build: async () => { throw new Error('no worker in tests'); } }) }));

const repo = vi.hoisted(() => ({
  loadProject: vi.fn(),
  saveProject: vi.fn(),
  createProject: vi.fn(),
  loadShared: vi.fn(),
}));
vi.mock('../../src/cloud/projects', async (importActual) => ({ ...(await importActual<object>()), ...repo }));

const A = '0b6f1f9e-3c1a-4c6e-9d36-1b2f8a1e7c01';
const B = '5d4c3b2a-1f0e-4d9c-8b7a-6e5f4d3c2b1a';
const keyA = `boxsmith:project:${A}`;
const keyB = `boxsmith:project:${B}`;
const user = { id: 'u1', email: 'maker@example.test' };
/** Another account signed in on the same browser. */
const otherUser = { id: 'u2', email: 'other@example.test' };

const named = (name: string, width: number): Project => ({ ...projectFromParams({ ...DEFAULT_PARAMS, width }), name });
const cloudA = named('Cloud A', 81);
const link = (id: string, revision: number, ownerId = user.id) => ({ id, revision, savedAt: '2026-12-09T00:00:00.000Z', ownerId });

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
let session: { id: string; email: string } | null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url === '/api/auth/get-session') return json(session ? { session: {}, user: session } : null);
  if (url === '/api/auth/sign-in/email') return json({ user: session ?? user });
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
  const { navigate } = await import('../../src/router');
  await import('../../src/store/bootstrap');
  const settled = () => vi.waitFor(() => expect(useAuthStore.getState().status).not.toBe('unknown'));
  return { loc, ...projects, useBoxStore, useAuthStore, ...sync, navigate, settled };
}

/** Holds the session check at page load until `answer` is called, so a test can watch everything before it. */
function holdSessionCheck() {
  let answer!: (signedIn: { id: string; email: string } | null) => void;
  const fallback = fetchMock.getMockImplementation();
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (url === '/api/auth/get-session') {
      if (fallback) fetchMock.mockImplementation(fallback);
      return new Promise<Response>((done) => (answer = (u) => done(json(u ? { session: {}, user: u } : null))));
    }
    return fallback
      ? fallback(url, init)
      : Promise.resolve(json({ code: 'NOT_FOUND', message: 'Not found' }, 404));
  });
  return (u: { id: string; email: string } | null) => answer(u);
}

/** Every project name the store holds from now on, and every sync status. */
function watch(app: Awaited<ReturnType<typeof open>>) {
  const names: string[] = [app.useProjectStore.getState().project.name];
  const statuses: (string | undefined)[] = [app.useSyncStore.getState().status?.kind];
  app.useProjectStore.subscribe((s) => names.push(s.project.name));
  app.useSyncStore.subscribe((s) => statuses.push(s.status?.kind));
  return { names, statuses };
}

/** Hides the page, which saves at once. */
function hidePage() {
  Object.assign(document, { visibilityState: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  mem.clear();
  session = user;
  vi.stubEnv('VITE_CLOUD_ENABLED', 'true');
  fetchMock.mockClear();
  repo.loadProject.mockReset().mockResolvedValue({ project: cloudA, revision: 3, shareId: null });
  repo.saveProject.mockReset().mockResolvedValue({ ok: true, revision: 4 });
  repo.createProject.mockReset().mockResolvedValue({ id: B, revision: 1 });
  repo.loadShared.mockReset().mockResolvedValue({ project: cloudA, updatedAt: '2026-12-09T00:00:00.000Z' });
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
    await vi.waitFor(() => expect(repo.saveProject).toHaveBeenCalledWith(A, mine, 3, { keepalive: false }));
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
    await vi.waitFor(() => expect(repo.saveProject).toHaveBeenCalledWith(A, mine, 3, { keepalive: false }));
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
    await vi.waitFor(() => expect(repo.saveProject).toHaveBeenCalledWith(B, sent, 1, { keepalive: false }));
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

describe('whose copy it is', () => {
  const mine = named('Mine', 66);
  const theirs = named('Theirs', 44);

  it('keeps the editor covered, and the copy unseen, until auth says who is signed in', async () => {
    copy(keyA, { project: mine, activeId: mine.boxes[0].id, cloud: link(A, 3), dirty: false });
    const answer = holdSessionCheck();
    const app = await open(`/p/${A}`);
    expect(app.useAuthStore.getState().status).toBe('unknown');
    expect(app.useSyncStore.getState().gate).toEqual({ kind: 'loading' });
    expect(app.projectKey()).toBe(HELD_PROJECT_KEY);
    expect(app.useProjectStore.getState().project.name).toBe('Untitled project');
    expect(repo.loadProject).not.toHaveBeenCalled();
    answer(user);
    // Its owner: the copy shows at once, while the cloud version loads.
    await vi.waitFor(() => expect(app.useProjectStore.getState().project).toEqual(mine));
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(app.useSyncStore.getState().gate).toBeNull();
  });

  it('never shows another account’s copy, or offers to save it, and removes it', async () => {
    copy(keyA, { project: theirs, activeId: theirs.boxes[0].id, cloud: link(A, 3, 'u-them'), dirty: true });
    repo.loadProject.mockResolvedValue(null); // not in this account
    const answer = holdSessionCheck();
    const app = await open(`/p/${A}`);
    const seen = watch(app);
    answer(user);
    await vi.waitFor(() => expect(app.loc.pathname).toBe('/'));
    expect(seen.names).not.toContain('Theirs');
    expect(seen.statuses).not.toContain('missing');
    expect(mem.has(keyA)).toBe(false);
    expect(app.useProjectStore.getState().notice).toContain('not in your account');
    await app.saveMineAsCopy();
    expect(repo.createProject).not.toHaveBeenCalled();
    expect(repo.saveProject).not.toHaveBeenCalled();
  });

  it('never shows a copy when nobody is signed in, and removes it', async () => {
    copy(keyA, { project: mine, activeId: mine.boxes[0].id, cloud: link(A, 3), dirty: true });
    const answer = holdSessionCheck();
    const app = await open(`/p/${A}`);
    const seen = watch(app);
    answer(null);
    await vi.waitFor(() => expect(app.loc.pathname).toBe('/'));
    expect(seen.names).not.toContain('Mine');
    expect(mem.has(keyA)).toBe(false);
    expect(app.useSyncStore.getState().signIn).toEqual({ message: 'Sign in to open this project' });
    expect(repo.loadProject).not.toHaveBeenCalled();
  });

  it('never shows a copy without an owner (from before owners were recorded): the cloud version opens', async () => {
    const { ownerId: _, ...unowned } = link(A, 3);
    copy(keyA, { project: mine, activeId: mine.boxes[0].id, cloud: unowned, dirty: true });
    const answer = holdSessionCheck();
    const app = await open(`/p/${A}`);
    const seen = watch(app);
    answer(user);
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(seen.names).not.toContain('Mine');
    expect(app.useProjectStore.getState()).toMatchObject({ project: cloudA, cloud: { id: A, revision: 3, ownerId: user.id }, dirty: false });
    expect(repo.saveProject).not.toHaveBeenCalled();
  });

  it('signing in removes the copies of every other account, and those without an owner', async () => {
    session = null;
    const C = '0b6f1f9e-3c1a-4c6e-9d36-1b2f8a1e7c03';
    copy(keyA, { project: theirs, activeId: theirs.boxes[0].id, cloud: link(A, 3, 'u-them'), dirty: true });
    copy(keyB, { project: mine, activeId: mine.boxes[0].id, cloud: link(B, 1), dirty: true });
    const { ownerId: _, ...unowned } = link(C, 2);
    copy(`boxsmith:project:${C}`, { project: mine, activeId: mine.boxes[0].id, cloud: unowned, dirty: false });
    const app = await open('/');
    session = user;
    await app.useAuthStore.getState().signInWithPassword(user.email, 'Boxsmith1234');
    expect(mem.has(keyA)).toBe(false);
    expect(mem.has(`boxsmith:project:${C}`)).toBe(false);
    expect(stored(keyB)).toMatchObject({ project: mine, dirty: true });
  });
});

describe('when the session runs out', () => {
  const other = named('Other', 50);

  /** Signed in at /p/<A> with another project's unsaved copy on this device, then a save answers 401. */
  async function sessionRunsOut() {
    copy(keyA, { project: cloudA, activeId: cloudA.boxes[0].id, cloud: link(A, 3), dirty: false });
    copy(keyB, { project: other, activeId: other.boxes[0].id, cloud: link(B, 1), dirty: true });
    repo.loadProject.mockImplementation(async (id: string) => (id === A ? { project: cloudA, revision: 3, shareId: null } : null));
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    repo.saveProject.mockResolvedValue({ ok: false, reason: 'error', status: 401, code: 'UNAUTHORIZED', message: 'Sign in' });
    app.useProjectStore.getState().setName('Edited');
    hidePage();
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'signed-out' }));
    return app;
  }

  it('keeps only the unsaved changes on screen, for their owner, and removes every other copy', async () => {
    const app = await sessionRunsOut();
    expect(app.useAuthStore.getState().status).toBe('signed-out');
    expect(app.loc.pathname).toBe(`/p/${A}`);
    expect(app.useProjectStore.getState().project.name).toBe('Edited');
    expect(stored(keyA)).toMatchObject({ project: { name: 'Edited' }, dirty: true });
    expect(mem.has(keyB)).toBe(false);
  });

  it('saves those changes once their owner signs back in', async () => {
    const app = await sessionRunsOut();
    repo.saveProject.mockResolvedValue({ ok: true, revision: 4 });
    app.signInAgain();
    await app.useAuthStore.getState().signInWithPassword(user.email, 'Boxsmith1234');
    await vi.waitFor(() => expect(repo.saveProject).toHaveBeenLastCalledWith(A, expect.objectContaining({ name: 'Edited' }), 3, { keepalive: false }));
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(app.loc.pathname).toBe(`/p/${A}`);
    expect(stored(keyA)).toMatchObject({ cloud: { revision: 4, ownerId: user.id }, dirty: false });
  });

  it('removes those changes, unseen and never offered as a copy, when another account signs in', async () => {
    const app = await sessionRunsOut();
    const seen = watch(app);
    const saves = repo.saveProject.mock.calls.length;
    repo.loadProject.mockResolvedValue(null); // projects are owner-scoped: not this account's
    session = otherUser;
    app.signInAgain();
    await app.useAuthStore.getState().signInWithPassword(otherUser.email, 'Boxsmith1234');
    await vi.waitFor(() => expect(app.loc.pathname).toBe('/'));
    expect(mem.has(keyA)).toBe(false);
    expect(seen.names.filter((n) => n === 'Edited')).toEqual(['Edited']); // only what was on screen when it started
    expect(app.useProjectStore.getState().project.name).not.toBe('Edited');
    expect(seen.statuses).not.toContain('missing');
    expect(repo.createProject).not.toHaveBeenCalled();
    expect(repo.saveProject).toHaveBeenCalledTimes(saves);
  });

  it('a 401 while loading, with no unsaved changes: the copy goes, and the page asks to sign in', async () => {
    copy(keyA, { project: cloudA, activeId: cloudA.boxes[0].id, cloud: link(A, 3), dirty: false });
    repo.loadProject.mockImplementation(async () => {
      const { CloudError } = await import('../../src/cloud/projects');
      throw new CloudError(401, 'UNAUTHORIZED', 'Sign in to use cloud projects');
    });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.loc.pathname).toBe('/'));
    expect(app.useAuthStore.getState().status).toBe('signed-out');
    expect(mem.has(keyA)).toBe(false);
    expect(app.useSyncStore.getState().signIn).toEqual({ message: 'Sign in to open this project' });
  });
});

describe('when the session cannot be checked', () => {
  const mine = named('Mine', 66);

  /** Reloads /p/<A>, with unsaved changes kept on this device, while the session check gets no answer. */
  async function reloadUnchecked(failure: 'network' | 'bad-gateway') {
    copy(keyA, { project: mine, activeId: mine.boxes[0].id, cloud: link(A, 3), dirty: true });
    fetchMock.mockImplementationOnce(async () => {
      if (failure === 'network') throw new TypeError('Failed to fetch');
      return new Response('', { status: 502, statusText: 'Bad Gateway' });
    });
    const app = await open(`/p/${A}`);
    const seen = watch(app);
    await vi.waitFor(() => expect(app.useAuthStore.getState().status).toBe('unreachable'));
    expect(app.useSyncStore.getState().gate).toEqual({ kind: 'failed', message: expect.stringContaining('reach the server'), retry: true });
    expect(app.loc.pathname).toBe(`/p/${A}`);
    expect(app.projectKey()).toBe(HELD_PROJECT_KEY);
    expect(seen.names).not.toContain('Mine');
    expect(stored(keyA)).toMatchObject({ project: mine, dirty: true });
    expect(app.useSyncStore.getState().signIn).toBeNull();
    expect(repo.loadProject).not.toHaveBeenCalled();
    return { app, seen };
  }

  it('keeps the unsaved copy, unseen behind the gate, and shows it once the check answers for its owner', async () => {
    const { app } = await reloadUnchecked('network');
    // "Try again" asks the server again.
    app.retryLoad();
    await vi.waitFor(() => expect(repo.saveProject).toHaveBeenCalledWith(A, mine, 3, { keepalive: false }));
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(app.useSyncStore.getState().gate).toBeNull();
    expect(app.useProjectStore.getState()).toMatchObject({ project: mine, cloud: { id: A, revision: 4 }, dirty: false });
    // A late check is no sign-in: nothing is offered.
    expect(app.useSyncStore.getState().offerSave).toBe(false);
  });

  it('removes the copy, unseen, once the check answers that nobody is signed in', async () => {
    const { app, seen } = await reloadUnchecked('bad-gateway');
    session = null;
    // Back online: the auth store asks again by itself.
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(app.loc.pathname).toBe('/'));
    expect(app.useAuthStore.getState().status).toBe('signed-out');
    expect(mem.has(keyA)).toBe(false);
    expect(seen.names).not.toContain('Mine');
    expect(app.useSyncStore.getState().signIn).toEqual({ message: 'Sign in to open this project' });
    expect(repo.loadProject).not.toHaveBeenCalled();
  });

  it('a save that cannot reach the server is offline or an error, never signed out', async () => {
    copy(keyA, { project: cloudA, activeId: cloudA.boxes[0].id, cloud: link(A, 3), dirty: false });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));

    repo.saveProject.mockResolvedValue({ ok: false, reason: 'offline', status: 0, code: 'NETWORK_ERROR', message: 'Failed to fetch' });
    app.useProjectStore.getState().setName('Edited');
    hidePage();
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toMatchObject({ kind: 'offline' }));
    expect(app.useAuthStore.getState().status).toBe('signed-in');
    expect(stored(keyA)).toMatchObject({ project: { name: 'Edited' }, dirty: true });

    repo.saveProject.mockResolvedValue({ ok: false, reason: 'error', status: 502, code: 'SERVER_ERROR', message: 'Bad Gateway' });
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toMatchObject({ kind: 'error' }));
    expect(app.useAuthStore.getState().status).toBe('signed-in');
    expect(app.loc.pathname).toBe(`/p/${A}`);
    expect(stored(keyA)).toMatchObject({ project: { name: 'Edited' }, dirty: true });

    repo.saveProject.mockResolvedValue({ ok: true, revision: 4 });
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(stored(keyA)).toMatchObject({ cloud: { revision: 4 }, dirty: false });
  });
});

describe('leaving a project', () => {
  async function editAndLeave() {
    copy(keyA, { project: cloudA, activeId: cloudA.boxes[0].id, cloud: link(A, 3), dirty: false });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    app.useProjectStore.getState().setName('Renamed');
    expect(app.useSyncStore.getState().status).toEqual({ kind: 'pending' });
    app.navigate('/');
    return app;
  }

  it('starts its pending save at once instead of leaving it for the next visit', async () => {
    const app = await editAndLeave();
    expect(app.projectKey()).toBe(PROJECT_AUTOSAVE_KEY);
    expect(repo.saveProject).toHaveBeenCalledWith(A, expect.objectContaining({ name: 'Renamed' }), 3, { keepalive: false });
    await vi.waitFor(() => expect(stored(keyA)).toMatchObject({ cloud: { revision: 4 }, dirty: false }));
    expect(app.useSyncStore.getState().status).toBeNull();
  });

  it('opening it again waits for that save, so it is not taken for a change made elsewhere', async () => {
    let finish!: (r: unknown) => void;
    repo.saveProject.mockReturnValueOnce(new Promise((done) => (finish = done)));
    const app = await editAndLeave();
    app.navigate(`/p/${A}`);
    const loads = repo.loadProject.mock.calls.length;
    await new Promise((r) => setTimeout(r, 20));
    expect(repo.loadProject).toHaveBeenCalledTimes(loads);
    expect(app.useSyncStore.getState().status).toEqual({ kind: 'loading' });
    repo.loadProject.mockResolvedValue({ project: { ...cloudA, name: 'Renamed' }, revision: 4, shareId: null });
    finish({ ok: true, revision: 4 });
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));
    expect(app.useSyncStore.getState().conflict).toBeNull();
    expect(repo.saveProject).toHaveBeenCalledTimes(1);
    expect(app.useProjectStore.getState()).toMatchObject({ project: { name: 'Renamed' }, cloud: { revision: 4 }, dirty: false });
  });

  it('verifies the live session before Save mine as a copy so a stale tab cannot save into another account', async () => {
    copy(keyA, { project: cloudA, activeId: cloudA.boxes[0].id, cloud: link(A, 3), dirty: false });
    const app = await open(`/p/${A}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'saved' }));

    // Another tab switched accounts: cookies now belong to otherUser, and A is not in otherUser's account.
    session = otherUser;
    repo.loadProject.mockResolvedValue(null);
    repo.saveProject.mockResolvedValue({ ok: false, reason: 'error', status: 404, code: 'NOT_FOUND', message: 'Not found' });
    const answerSession = holdSessionCheck();
    app.useProjectStore.getState().setName('u1 secret');
    hidePage();
    await vi.waitFor(() => expect(app.useSyncStore.getState().status).toEqual({ kind: 'missing' }));
    const saving = app.saveMineAsCopy();
    answerSession(otherUser);
    await saving;
    expect(repo.createProject).not.toHaveBeenCalled();
    expect(mem.has(keyA)).toBe(false);
    await vi.waitFor(() => expect(app.useAuthStore.getState().user?.id).toBe(otherUser.id));
  });
});

describe('shared view /s/<shareId>', () => {
  const S = '12345678-1234-4234-8234-1234567890ab';

  it('loads read-only without overwriting local storage, allows box switching, and copies locally when signed out', async () => {
    session = null;
    const localWork = named('My Local Box', 72);
    copy(PROJECT_AUTOSAVE_KEY, { project: localWork, activeId: localWork.boxes[0].id, openedFromLink: false });

    const twoBoxShared: Project = {
      ...cloudA,
      name: 'Shared Two',
      boxes: [
        { id: 'b1', name: 'Box 1', quantity: 1, params: { ...DEFAULT_PARAMS, width: 81 } },
        { id: 'b2', name: 'Box 2', quantity: 1, params: { ...DEFAULT_PARAMS, width: 92 } },
      ],
    };
    repo.loadShared.mockResolvedValueOnce({ project: twoBoxShared, updatedAt: '2026-12-09T00:00:00.000Z' });

    const app = await open(`/s/${S}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().shared?.id).toBe(S));
    expect(app.projectKey()).toBe(HELD_PROJECT_KEY);
    expect(app.useProjectStore.getState().project).toEqual(twoBoxShared);
    expect(stored(PROJECT_AUTOSAVE_KEY).project).toEqual(localWork);

    app.useProjectStore.getState().setActive('b2');
    expect(app.useBoxStore.getState().params.width).toBe(92);

    await app.copySharedProject();
    expect(app.loc.pathname).toBe('/');
    expect(app.projectKey()).toBe(PROJECT_AUTOSAVE_KEY);
    expect(JSON.parse(mem.get(PROJECT_BACKUP_KEY)!)).toEqual(localWork);
    expect(stored(PROJECT_AUTOSAVE_KEY).project).toEqual(twoBoxShared);
    expect(app.useSyncStore.getState().shared).toBeNull();
  });

  it('copies a shared project to the cloud account when signed in', async () => {
    mem.set('boxsmith:auth:hint', '1');
    const app = await open(`/s/${S}`);
    await vi.waitFor(() => expect(app.useSyncStore.getState().shared?.id).toBe(S));
    await app.settled();

    repo.loadProject.mockResolvedValue({ project: cloudA, revision: 1, shareId: null });
    await app.copySharedProject();
    expect(repo.createProject).toHaveBeenCalledWith(cloudA);
    expect(app.loc.pathname).toBe(`/p/${B}`);
    expect(stored(keyB)).toMatchObject({ project: cloudA, cloud: { id: B, revision: 1, ownerId: user.id } });
  });

  it('shows "This project is no longer shared." when sharing stopped', async () => {
    session = null;
    repo.loadShared.mockResolvedValueOnce(null);
    const app = await open(`/s/${S}`);
    await vi.waitFor(() =>
      expect(app.useSyncStore.getState().gate).toEqual({
        kind: 'failed',
        message: 'This project is no longer shared.',
        retry: false,
      }),
    );
    expect(app.useSyncStore.getState().shared).toBeNull();
  });
});
