import { create } from 'zustand';
import { PROJECT_NAME_MAX, cutName, isBlankProject, projectFromParams, type Project } from '../model/project';
import { DEFAULT_PARAMS } from '../model/schema';
import { currentRoute, navigate, onRouteChange, routePath } from '../router';
import { PROJECT_AUTOSAVE_KEY, cloudIdFromKey } from '../store/storageKeys';
import { setAuthReturnPath, setBeforeSignOut, useAuthStore, type AuthStatus } from '../store/useAuthStore';
import { useBoxStore } from '../store/useBoxStore';
import {
  autosaveFailed,
  forgetCloudCopy,
  projectKey,
  rebaseCloudCopy,
  recordCloudSave,
  seedCloudCopy,
  useProjectStore,
  type CloudLink,
} from '../store/useProjectStore';
import { createAutosave, retryDelay, type Autosave, type AutosaveStatus } from './autosave';
import { CloudError, createProject, loadProject, saveProject } from './projects';

/**
 * Keeps the project at `/p/<id>` and the cloud in step; started once from bootstrap when cloud saving is on.
 *
 * - Opening `/p/<id>` waits for auth. Signed out: back to `/`, with the sign-in dialog, and back here after signing in.
 *   Signed in: the device copy shows at once (if there is one) while the cloud version loads. A clean copy takes the
 *   cloud version when it differs; a copy with unsaved changes over an older revision is a conflict.
 * - Then ./autosave saves edits. Its statuses, conflicts and failures land in useSyncStore for the UI.
 * - Save to account (button, or the prompt after signing in with local work) moves the local project into the account.
 * - Signing out asks first if changes are not in the cloud yet, then removes every device copy of a cloud project.
 */

export type SyncStatus = AutosaveStatus | { kind: 'loading' };

type SyncState = {
  /** Cloud save status of the project shown; null on the local project. */
  status: SyncStatus | null;
  /** The editor is covered: a cloud project with no device copy is loading, or could not be loaded. */
  gate: { kind: 'loading' } | { kind: 'failed'; message: string; retry: boolean } | null;
  /** Both this copy and the cloud changed. `revision`: the cloud's, when known. `open`: the dialog shows. */
  conflict: { revision?: number; open: boolean } | null;
  /** Ask the user to sign in, with this message. */
  signIn: { message: string } | null;
  /** Ask whether to save the local project to the account (first sign-in with local work). */
  offerSave: boolean;
  /** An action (save to account, a conflict choice) is running. */
  busy: boolean;
  /** Why the last action failed. */
  error: string | null;
};

const IDLE = { status: null, gate: null, conflict: null, busy: false, error: null } satisfies Partial<SyncState>;

export const useSyncStore = create<SyncState>(() => ({ ...IDLE, signIn: null, offerSave: false }));

/** "Not now" to the save prompt holds for this browser session. */
const NOT_NOW_KEY = 'boxsmith:save-prompt:not-now';

/**
 * What opening a cloud project does with the device copy, given the cloud's revision.
 * - No copy yet: take the cloud version.
 * - Clean copy: take the cloud version when it differs (newer, from another tab or device).
 * - Unsaved changes over the cloud's revision: keep them (autosave sends them). Over an older one: conflict.
 */
export function decideOnLoad(copy: CloudLink | null, dirty: boolean, cloudRevision: number): 'take-cloud' | 'keep' | 'conflict' {
  if (!copy) return 'take-cloud';
  if (!dirty) return cloudRevision === copy.revision ? 'keep' : 'take-cloud';
  return cloudRevision === copy.revision ? 'keep' : 'conflict';
}

type Active = { id: string; engine: Autosave | null; stopWatching: () => void; expired: boolean };

/** The cloud project being kept in step, if any. */
let active: Active | null = null;
/** Bumped whenever a load's answer would be stale (another load, leaving the project). */
let loadSeq = 0;
let loadRetry: { timer: ReturnType<typeof setTimeout>; stop: () => void } | null = null;
/** Where to go once signed in. */
let returnTo: string | null = null;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function listen(target: EventTarget, type: string, fn: () => void): () => void {
  target.addEventListener(type, fn);
  return () => target.removeEventListener(type, fn);
}

function stopLoadRetry() {
  if (!loadRetry) return;
  clearTimeout(loadRetry.timer);
  loadRetry.stop();
  loadRetry = null;
}

function stopEngine(a: Active) {
  a.engine?.dispose();
  a.engine = null;
  a.stopWatching();
  a.stopWatching = () => {};
}

/** Stop keeping a cloud project in step. Its device copy stays as the last write left it. */
function leaveCloud() {
  ++loadSeq;
  stopLoadRetry();
  if (active) stopEngine(active);
  active = null;
  useSyncStore.setState(IDLE);
}

function askToSignIn(path: string, text: string) {
  returnTo = path;
  setAuthReturnPath(path);
  useSyncStore.setState({ signIn: { message: text } });
}

/** The sign-in dialog closed (signed in, or given up). */
export function closeSignIn() {
  returnTo = null;
  setAuthReturnPath(null);
  useSyncStore.setState({ signIn: null });
}

/** "Sign in" next to "Signed out · changes kept on this device". */
export function signInAgain() {
  askToSignIn(location.pathname, 'Sign in again to keep saving this project to your account');
}

/** Decide what to show for the current page and auth state. Runs on every navigation and auth change. */
function reconcile() {
  const route = currentRoute();
  if (route.kind !== 'cloud') {
    leaveCloud();
    return;
  }
  if (active && active.id !== route.id) leaveCloud();
  const auth = useAuthStore.getState().status;
  if (auth === 'unknown' || auth === 'recovering') {
    // Wait for auth; show the device copy meanwhile, if there is one.
    const cached = useProjectStore.getState().cloud !== null;
    useSyncStore.setState({ status: { kind: 'loading' }, gate: cached ? null : { kind: 'loading' } });
    return;
  }
  if (auth === 'signed-out') {
    // The session ran out while editing: stay, the status line offers to sign in. Otherwise this page needs an account.
    if (active?.expired) return;
    leaveCloud();
    askToSignIn(routePath(route), 'Sign in to open this project');
    navigate('/', { replace: true });
    return;
  }
  // Signed in. Back from a session that ran out: load again, since the cloud may have moved on meanwhile.
  if (active?.id === route.id && !active.expired) return;
  void openCloud(route.id);
}

async function openCloud(id: string, attempt = 0) {
  const seq = ++loadSeq;
  stopLoadRetry();
  if (active) stopEngine(active);
  const a: Active = { id, engine: null, stopWatching: () => {}, expired: false };
  active = a;
  const cached = useProjectStore.getState().cloud !== null;
  useSyncStore.setState({ status: { kind: 'loading' }, gate: cached ? null : { kind: 'loading' }, conflict: null });

  let remote: Awaited<ReturnType<typeof loadProject>>;
  try {
    remote = await loadProject(id);
  } catch (e) {
    if (seq === loadSeq) onLoadFailed(a, e, attempt);
    return;
  }
  if (seq !== loadSeq) return;
  if (!remote) {
    onMissing(a);
    return;
  }
  const { cloud, dirty } = useProjectStore.getState();
  const decision = decideOnLoad(cloud, dirty, remote.revision);
  if (decision === 'take-cloud') useProjectStore.getState().showCloudVersion(id, remote.project, remote.revision);
  useSyncStore.setState({ gate: null });
  if (decision === 'conflict') showConflict(remote.revision);
  else startEngine(a);
}

function onLoadFailed(a: Active, e: unknown, attempt: number) {
  const err = e instanceof CloudError ? e : null;
  const cached = useProjectStore.getState().cloud !== null;
  if (err?.status === 401) {
    // Signed out on the server. With a copy here, stay and offer to sign in; without one, this page needs an account.
    a.expired = cached;
    useSyncStore.setState({ status: { kind: 'signed-out' }, gate: null });
    useAuthStore.getState().sessionEnded();
    return;
  }
  if (err?.code === 'NEWER_FORMAT' || err?.code === 'INVALID_PROJECT') {
    // Never autosave over a version this Boxsmith cannot read.
    useSyncStore.setState({ status: null, gate: { kind: 'failed', message: err.message, retry: false } });
    return;
  }
  // Offline or a server error: keep showing the copy (edits are kept on this device) and try again.
  const offline = err?.offline === true;
  const retryInMs = retryDelay(attempt);
  useSyncStore.setState({
    status: offline ? { kind: 'offline', retryInMs } : { kind: 'error', retryInMs, message: message(e) },
    gate: cached
      ? null
      : {
          kind: 'failed',
          message: offline ? 'You are offline. The project will open when the connection is back.' : 'Could not load this project. Trying again…',
          retry: true,
        },
  });
  const again = () => {
    if (active === a) void openCloud(a.id, attempt + 1);
  };
  loadRetry = { timer: setTimeout(again, retryInMs), stop: listen(window, 'online', again) };
}

/** Load again now (the gate's "Try again"). */
export function retryLoad() {
  const route = currentRoute();
  if (route.kind === 'cloud' && active?.id === route.id) void openCloud(route.id);
}

/** The project is not in the account (deleted, or another account's). */
function onMissing(a: Active) {
  const { cloud, dirty } = useProjectStore.getState();
  if (cloud && dirty) {
    // Unsaved work: keep it here and offer to save it as a new project.
    useSyncStore.setState({ status: { kind: 'missing' }, gate: null });
    return;
  }
  leaveCloud();
  navigate('/', { replace: true });
  forgetCloudCopy(a.id);
  useProjectStore.setState({ notice: 'That project is not in your account. It may have been deleted.' });
}

function showConflict(revision?: number) {
  useSyncStore.setState({ status: { kind: 'conflict', revision }, conflict: { revision, open: true } });
}

function startEngine(a: Active) {
  stopEngine(a);
  const id = a.id;
  const engine = createAutosave({
    save: async () => {
      const { project, cloud } = useProjectStore.getState();
      if (active !== a || cloud?.id !== id) return { ok: false, reason: 'error', message: 'This project is no longer open' };
      const base = cloud.revision;
      const r = await saveProject(id, project, base);
      if (r.ok) recordCloudSave(id, base, r.revision, project);
      return r;
    },
    onStatus: (s) => {
      if (active !== a) return;
      useSyncStore.setState({ status: s });
      if (s.kind === 'conflict') showConflict(s.revision);
      if (s.kind === 'signed-out') {
        a.expired = true;
        useAuthStore.getState().sessionEnded();
      }
    },
    onOnline: (fn) => listen(window, 'online', fn),
    onHidden: (fn) => listen(document, 'visibilitychange', () => document.visibilityState === 'hidden' && fn()),
    dirty: useProjectStore.getState().dirty,
  });
  a.engine = engine;
  a.stopWatching = useProjectStore.subscribe((s, prev) => {
    if (s.project !== prev.project && s.dirty && s.cloud?.id === id) engine.edit();
  });
}

async function run(action: () => Promise<void>) {
  useSyncStore.setState({ busy: true, error: null });
  try {
    await action();
  } catch (e) {
    useSyncStore.setState({ error: message(e) });
  } finally {
    useSyncStore.setState({ busy: false });
  }
}

/** Conflict: show the cloud's version; this copy's changes are dropped. */
export const loadOtherVersion = () =>
  run(async () => {
    const a = active;
    if (!a) return;
    const remote = await loadProject(a.id);
    if (active !== a) return;
    useSyncStore.setState({ conflict: null });
    if (!remote) {
      onMissing(a);
      return;
    }
    useProjectStore.getState().showCloudVersion(a.id, remote.project, remote.revision);
    startEngine(a);
  });

/** Conflict: save this copy over the cloud's version. */
export const keepMine = () =>
  run(async () => {
    const a = active;
    if (!a) return;
    let revision = useSyncStore.getState().conflict?.revision;
    if (revision === undefined) {
      const remote = await loadProject(a.id);
      if (active !== a) return;
      if (!remote) {
        useSyncStore.setState({ conflict: null });
        onMissing(a);
        return;
      }
      revision = remote.revision;
    }
    rebaseCloudCopy(a.id, revision);
    useSyncStore.setState({ conflict: null });
    startEngine(a);
  });

/** Conflict, or the project is gone: save this copy as a new cloud project and open that. */
export const saveMineAsCopy = () =>
  run(async () => {
    const a = active;
    if (!a) return;
    const { project } = useProjectStore.getState();
    const isConflict = useSyncStore.getState().conflict !== null;
    const copy: Project = isConflict ? { ...project, name: cutName(`${project.name} (copy)`, PROJECT_NAME_MAX) } : project;
    const created = await createProject(copy);
    // Edits made while it was being created are not in the cloud yet: the copy carries them, and autosave sends them.
    const latest = active === a ? useProjectStore.getState().project : project;
    const mine = latest === project ? copy : { ...latest, name: latest.name === project.name ? copy.name : latest.name };
    seedCloudCopy(created.id, mine, created.revision, latest !== project);
    if (active !== a) return;
    navigate(`/p/${created.id}`);
    // The other version stays in the account; this device no longer needs the copy that clashed with it.
    forgetCloudCopy(a.id);
  });

export function setConflictOpen(open: boolean) {
  const { conflict } = useSyncStore.getState();
  if (conflict) useSyncStore.setState({ conflict: { ...conflict, open } });
}

/** Moves the local project into the account and opens it there; the local project starts over. */
export const saveToAccount = () =>
  run(async () => {
    if (currentRoute().kind === 'cloud') return;
    const before = useProjectStore.getState().project;
    const created = await createProject(before);
    // Edits made while it was being created are not in the cloud yet: the copy carries them, and autosave sends them.
    const latest = projectKey() === PROJECT_AUTOSAVE_KEY ? useProjectStore.getState().project : before;
    seedCloudCopy(created.id, latest, created.revision, latest !== before);
    useSyncStore.setState({ offerSave: false });
    if (projectKey() === PROJECT_AUTOSAVE_KEY) {
      const { printer } = useBoxStore.getState().params;
      useProjectStore.getState().openProject(projectFromParams({ ...DEFAULT_PARAMS, printer }));
    }
    navigate(`/p/${created.id}`);
  });

export function notNow() {
  try {
    sessionStorage.setItem(NOT_NOW_KEY, '1');
  } catch {
    // Without session storage, it is asked again after the next sign-in.
  }
  useSyncStore.setState({ offerSave: false, error: null });
}

function saidNotNow() {
  try {
    return sessionStorage.getItem(NOT_NOW_KEY) === '1';
  } catch {
    return false;
  }
}

function onSignedIn(signInEvent: boolean) {
  if (returnTo) {
    const to = returnTo;
    closeSignIn();
    if (location.pathname !== to) navigate(to);
    return;
  }
  if (!signInEvent || currentRoute().kind !== 'local' || saidNotNow()) return;
  if (!isBlankProject(useProjectStore.getState().project)) useSyncStore.setState({ offerSave: true });
}

/** Cloud project ids whose device copy has changes the cloud does not have. */
export function unsavedCloudCopies(storage: Pick<Storage, 'length' | 'key' | 'getItem'> = localStorage): string[] {
  const ids: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    const id = key ? cloudIdFromKey(key) : null;
    if (!id) continue;
    try {
      if (JSON.parse(storage.getItem(key!) ?? 'null')?.state?.dirty === true) ids.push(id);
    } catch {
      // Unreadable: nothing to save from it.
    }
  }
  return ids;
}

function removeCloudCopies() {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && cloudIdFromKey(key)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Storage we cannot reach holds no copies.
  }
}

async function beforeSignOut(): Promise<boolean> {
  const engine = active?.engine;
  if (engine?.hasUnsaved()) await Promise.race([engine.flush(), new Promise((r) => setTimeout(r, 5000))]);
  let unsaved: string[] = [];
  try {
    unsaved = unsavedCloudCopies();
  } catch {
    // Storage we cannot reach holds no copies.
  }
  if (unsaved.length) {
    const what = unsaved.length === 1 ? 'A project has changes' : `${unsaved.length} projects have changes`;
    if (!confirm(`${what} that are not saved to your account yet. Signing out removes them from this device. Sign out anyway?`)) return false;
  }
  // A shared computer keeps no copies of the account's projects. Leave the cloud page first, so nothing writes a copy
  // back after it is removed.
  leaveCloud();
  closeSignIn();
  useSyncStore.setState({ offerSave: false });
  if (currentRoute().kind === 'cloud') navigate('/');
  removeCloudCopies();
  return true;
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  // The device copy is written on every edit, so this only warns when that write failed too.
  const { cloud, dirty } = useProjectStore.getState();
  if (cloud && dirty && autosaveFailed()) e.preventDefault();
}

let started = false;

export function startCloudSync(): void {
  if (started) return;
  started = true;
  // Google, magic links and email confirmation come back with `?auth=1`; init() removes it once the session is known.
  const fromAuthLink = new URLSearchParams(location.search).has('auth');
  let status: AuthStatus = useAuthStore.getState().status;
  useAuthStore.subscribe((s) => {
    const prev = status;
    status = s.status;
    if (prev === status) return;
    if (status === 'signed-in') onSignedIn(prev === 'signed-out' || (prev === 'unknown' && fromAuthLink));
    reconcile();
  });
  onRouteChange(reconcile);
  setBeforeSignOut(beforeSignOut);
  window.addEventListener('beforeunload', onBeforeUnload);
  reconcile();
}
