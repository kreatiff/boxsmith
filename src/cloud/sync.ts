import { create } from 'zustand';
import { PROJECT_NAME_MAX, cutName, isBlankProject, projectFromParams, type Project } from '../model/project';
import { DEFAULT_PARAMS } from '../model/schema';
import { currentRoute, navigate, onRouteChange, routePath } from '../router';
import { PROJECT_AUTOSAVE_KEY, PROJECT_BACKUP_KEY, PROJECT_BACKUP_LOCAL_ID_KEY, cloudProjectKey } from '../store/storageKeys';
import { setAfterAccountDelete, setAuthReturnPath, setBeforeSignOut, useAuthStore, type AuthStatus } from '../store/useAuthStore';
import { useBoxStore } from '../store/useBoxStore';
import {
  autosaveFailed,
  dropCloudCopies,
  forgetCloudCopy,
  listCloudCopies,
  projectKey,
  readCloudCopy,
  rebaseCloudCopy,
  recordCloudSave,
  seedCloudCopy,
  showCloudCopy,
  showSharedProject,
  useProjectStore,
  type CloudLink,
} from '../store/useProjectStore';
import { createAutosave, retryDelay, type Autosave, type AutosaveStatus } from './autosave';
import { CloudError, createProject, loadProject, loadShared, saveProject } from './projects';
import { uploadLocalVersionsToCloud } from '../history/cloudStore';

/**
 * Keeps the project at `/p/<id>` and the cloud in step; started once from bootstrap when cloud saving is on.
 *
 * - Every device copy records the account it belongs to, and only that account ever sees it. Opening `/p/<id>` covers
 *   the editor until auth says who is signed in. Signed out: the copy goes, and the page goes back to `/` with the
 *   sign-in dialog, returning after signing in. Signed in: a copy of another account's goes unseen; the user's own
 *   shows at once while the cloud version loads. A clean copy takes the cloud version when it differs; a copy with
 *   unsaved changes over an older revision is a conflict.
 * - Then ./autosave saves edits. Its statuses, conflicts and failures land in useSyncStore for the UI. Leaving the
 *   project starts its pending save at once.
 * - Save to account (button, or the prompt after signing in with local work) moves the local project into the account.
 * - Signing in removes the copies of every other account. A session that runs out (a 401) keeps only the unsaved
 *   changes on screen, for their owner to sign back in and save. Signing out asks first if changes are not in the
 *   cloud yet, then removes every copy.
 */

export type SyncStatus = AutosaveStatus | { kind: 'loading' };

type SyncState = {
  /** Cloud save status of the project shown; null on the local project. */
  status: SyncStatus | null;
  /** The editor is covered: a cloud project is waiting for auth or loading with no copy to show, or failed to load. */
  gate: { kind: 'loading' } | { kind: 'failed'; message: string; retry: boolean } | null;
  /** Both this copy and the cloud changed. `revision`: the cloud's, when known. `open`: the dialog shows. */
  conflict: { revision?: number; open: boolean } | null;
  /** Ask the user to sign in, with this message. */
  signIn: { message: string } | null;
  /** Ask whether to save the local project to the account (first sign-in with local work). */
  offerSave: boolean;
  /** Read-only shared project currently viewed at `/s/<shareId>`. */
  shared: { id: string; updatedAt: string; project: Project } | null;
  /** An action (save to account, a conflict choice) is running. */
  busy: boolean;
  /** Why the last action failed. */
  error: string | null;
};

const IDLE = { status: null, gate: null, conflict: null, shared: null, busy: false, error: null } satisfies Partial<SyncState>;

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

/** `ownerId`: the user it was opened for. `expired`: their session ran out with unsaved changes on screen. */
type Active = { id: string; ownerId: string; engine: Autosave | null; stopWatching: () => void; expired: boolean };

/** The cloud project being kept in step, if any. */
let active: Active | null = null;
/** The shared project currently requested or shown at `/s/<shareId>`. */
let activeSharedId: string | null = null;
/** Bumped whenever a load's answer would be stale (another load, leaving the project). */
let loadSeq = 0;
let loadRetry: { timer: ReturnType<typeof setTimeout>; stop: () => void } | null = null;
/** Where to go once signed in. */
let returnTo: string | null = null;
/** Saves started on leaving a project, by project id; opening it again waits for its save. */
const leaving = new Map<string, Promise<void>>();

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const signedInUser = () => useAuthStore.getState().user?.id ?? null;
const showing = (id: string) => projectKey() === cloudProjectKey(id);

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

/** Let the engine of a project the user has left finish its pending save in the background, then stop it. */
function finishInBackground(a: Active) {
  const engine = a.engine;
  a.engine = null;
  a.stopWatching();
  a.stopWatching = () => {};
  if (!engine) return;
  if (!engine.hasUnsaved()) {
    engine.dispose();
    return;
  }
  const done: Promise<void> = engine.flush().finally(() => {
    engine.dispose();
    if (leaving.get(a.id) === done) leaving.delete(a.id);
  });
  leaving.set(a.id, done);
}

/**
 * Stop keeping a cloud project in step. Its device copy stays as the last write left it. `send`: the user moved on to
 * another page, so its pending save starts now (without holding anything up) instead of waiting for the next visit.
 */
function leaveCloud(send = false) {
  ++loadSeq;
  stopLoadRetry();
  const a = active;
  active = null;
  if (a && send) finishInBackground(a);
  else if (a) stopEngine(a);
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
  if (route.kind === 'shared') {
    if (active) leaveCloud(true);
    if (activeSharedId !== route.id) void openShared(route.id);
    return;
  }
  activeSharedId = null;
  if (useSyncStore.getState().shared !== null) useSyncStore.setState({ shared: null });
  if (route.kind !== 'cloud') {
    leaveCloud(true);
    return;
  }
  if (active && active.id !== route.id) leaveCloud(true);
  const { status: auth, user } = useAuthStore.getState();
  if (auth === 'unknown' || auth === 'recovering') {
    // Nothing of a cloud project shows before it is known whose it is (the store holds a stand-in meanwhile).
    useSyncStore.setState({ status: { kind: 'loading' }, gate: { kind: 'loading' } });
    return;
  }
  if (auth === 'unreachable') {
    // The session could not be checked: nobody is known to be signed out, so any copy here stays, unseen, until the
    // check answers (the auth store keeps trying; "Try again" tries now).
    useSyncStore.setState({
      status: { kind: 'loading' },
      gate: { kind: 'failed', message: 'Can’t reach the server. The project opens once it answers.', retry: true },
    });
    return;
  }
  if (auth === 'signed-out' || !user) {
    // The owner's session ran out with unsaved changes on screen: stay, the status line offers to sign in.
    if (active?.expired) return;
    leaveCloud();
    // With nobody signed in, no copy here can be shown to its owner: it goes. This page needs an account.
    dropCloudCopies((c) => c.id === route.id);
    askToSignIn(routePath(route), 'Sign in to open this project');
    navigate('/', { replace: true });
    return;
  }
  if (active?.id === route.id && active.ownerId === user.id && !active.expired) return;
  void openCloud(route.id, user.id);
}

async function openCloud(id: string, ownerId: string, attempt = 0) {
  const seq = ++loadSeq;
  stopLoadRetry();
  if (active) stopEngine(active);
  // Only its owner ever sees a copy: one of another account's, or from before owners were recorded, goes unseen.
  dropCloudCopies((c) => c.id === id && c.ownerId !== ownerId);
  const cached = readCloudCopy(id) !== null;
  if (cached) showCloudCopy(id);
  const a: Active = { id, ownerId, engine: null, stopWatching: () => {}, expired: false };
  active = a;
  useSyncStore.setState({ status: { kind: 'loading' }, gate: cached ? null : { kind: 'loading' }, conflict: null });

  let remote: Awaited<ReturnType<typeof loadProject>>;
  try {
    // A save started when the user last left this project goes first, so it is not taken for someone else's change.
    await leaving.get(id);
    if (seq !== loadSeq) return;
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
  showCloudCopy(id);
  const { cloud, dirty } = useProjectStore.getState();
  const decision = decideOnLoad(cloud, dirty, remote.revision);
  if (decision === 'take-cloud') useProjectStore.getState().showCloudVersion(id, remote.project, remote.revision, ownerId);
  useSyncStore.setState({ gate: null });
  if (decision === 'conflict') showConflict(remote.revision);
  else startEngine(a);
}

function onLoadFailed(a: Active, e: unknown, attempt: number) {
  const err = e instanceof CloudError ? e : null;
  if (err?.status === 401) {
    useSyncStore.setState({ status: { kind: 'signed-out' }, gate: null });
    sessionRanOut(a);
    return;
  }
  if (err?.code === 'NEWER_FORMAT' || err?.code === 'INVALID_PROJECT') {
    // Never autosave over a version this Boxsmith cannot read.
    useSyncStore.setState({ status: null, gate: { kind: 'failed', message: err.message, retry: false } });
    return;
  }
  // Offline or a server error: keep showing the copy (edits are kept on this device) and try again.
  const cached = showing(a.id);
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
    if (active === a) void openCloud(a.id, a.ownerId, attempt + 1);
  };
  loadRetry = { timer: setTimeout(again, retryInMs), stop: listen(window, 'online', again) };
}

/**
 * The server answered 401: the owner's session has ended. Unsaved changes on screen stay, so they can sign back in
 * and save them; every other copy goes now. Without such changes, this is the signed-out page (see reconcile).
 */
function sessionRanOut(a: Active) {
  a.expired = active === a && showing(a.id) && useProjectStore.getState().dirty;
  dropCloudCopies((c) => !(a.expired && c.id === a.id));
  useAuthStore.getState().sessionEnded();
}

/** Load again now (the gate's "Try again"), or check the session again when that is what got no answer. */
export function retryLoad() {
  const route = currentRoute();
  if (route.kind === 'shared') {
    void openShared(route.id);
    return;
  }
  if (route.kind !== 'cloud') return;
  if (useAuthStore.getState().status === 'unreachable') void useAuthStore.getState().checkSession();
  else if (active?.id === route.id) void openCloud(route.id, active.ownerId);
}

async function openShared(shareId: string) {
  const seq = ++loadSeq;
  activeSharedId = shareId;
  useSyncStore.setState({ status: null, gate: { kind: 'loading' }, conflict: null, shared: null, error: null });
  try {
    const remote = await loadShared(shareId);
    if (seq !== loadSeq) return;
    if (!remote) {
      useSyncStore.setState({
        gate: { kind: 'failed', message: 'This project is no longer shared.', retry: false },
      });
      return;
    }
    showSharedProject(remote.project);
    useSyncStore.setState({
      shared: { id: shareId, updatedAt: remote.updatedAt, project: remote.project },
      gate: null,
    });
  } catch (e) {
    if (seq !== loadSeq) return;
    const err = e instanceof CloudError ? e : null;
    if (err?.code === 'NEWER_FORMAT' || err?.code === 'INVALID_PROJECT') {
      useSyncStore.setState({ gate: { kind: 'failed', message: err.message, retry: false } });
      return;
    }
    useSyncStore.setState({
      gate: {
        kind: 'failed',
        message: err?.offline ? 'You are offline. Try again when the connection is back.' : 'Could not load this shared project.',
        retry: true,
      },
    });
  }
}

/** Copy the shared project at `/s/<shareId>` into the user's cloud account (when signed in) or local device storage. */
export const copySharedProject = () =>
  run(async () => {
    const shared = useSyncStore.getState().shared;
    if (!shared) return;
    const { status, user } = useAuthStore.getState();
    if (status === 'signed-in' && user) {
      const created = await createProject(shared.project);
      seedCloudCopy(created.id, shared.project, created.revision, user.id, false);
      navigate(`/p/${created.id}`);
      return;
    }
    try {
      const raw = localStorage.getItem(PROJECT_AUTOSAVE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { state?: { project?: unknown; openedFromLink?: unknown; localId?: unknown } };
        if (parsed?.state?.project && parsed.state.openedFromLink !== true) {
          localStorage.setItem(PROJECT_BACKUP_KEY, JSON.stringify(parsed.state.project));
          if (typeof parsed.state.localId === 'string' && parsed.state.localId) {
            localStorage.setItem(PROJECT_BACKUP_LOCAL_ID_KEY, parsed.state.localId);
          } else {
            localStorage.removeItem(PROJECT_BACKUP_LOCAL_ID_KEY);
          }
        }
      }
    } catch {
      // Storage blocked or full; still copy the shared project locally.
    }
    navigate('/');
    useProjectStore.getState().openProject(shared.project);
  });

/** The project is not in the account (deleted, or another account's). */
function onMissing(a: Active) {
  const { cloud, dirty } = useProjectStore.getState();
  // Only the copy's owner, signed in, may keep unsaved changes and save them as a new project.
  const mine = showing(a.id) && cloud?.id === a.id && cloud.ownerId === a.ownerId && signedInUser() === a.ownerId;
  if (mine && dirty) {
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
    save: async ({ keepalive }) => {
      // The copy as it is now: the store's while it shows the project, the stored one after the user has left it.
      const copy = readCloudCopy(id);
      if (!copy || copy.cloud.ownerId !== signedInUser()) return { ok: false, reason: 'error', status: 401, message: 'Signed out' };
      if (!copy.dirty) return { ok: true, revision: copy.cloud.revision };
      const base = copy.cloud.revision;
      const r = await saveProject(id, copy.project, base, { keepalive });
      if (r.ok) recordCloudSave(id, base, r.revision, copy.project);
      return r;
    },
    onStatus: (s) => {
      if (active !== a) return;
      useSyncStore.setState({ status: s });
      if (s.kind === 'conflict') showConflict(s.revision);
      // A 404 may mean another tab switched accounts; re-check the session right away.
      if (s.kind === 'missing') void useAuthStore.getState().checkSession();
      // Another account signed in meanwhile is not this owner's session ending: reconcile handles that.
      if (s.kind === 'signed-out' && signedInUser() === a.ownerId) sessionRanOut(a);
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
    useProjectStore.getState().showCloudVersion(a.id, remote.project, remote.revision, a.ownerId);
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

/** Conflict, or the project is gone: save this copy as a new cloud project and open that. Only for the copy's owner. */
export const saveMineAsCopy = () =>
  run(async () => {
    const a = active;
    if (!a) return;
    const { project, cloud } = useProjectStore.getState();
    if (!showing(a.id) || cloud?.ownerId !== a.ownerId || signedInUser() !== a.ownerId) return;
    // Confirm with the server that this browser is still signed in as the copy's owner before creating in the account.
    await useAuthStore.getState().checkSession();
    if (active !== a || !showing(a.id) || useAuthStore.getState().status !== 'signed-in' || signedInUser() !== a.ownerId) return;
    const isConflict = useSyncStore.getState().conflict !== null;
    const copy: Project = isConflict ? { ...project, name: cutName(`${project.name} (copy)`, PROJECT_NAME_MAX) } : project;
    const created = await createProject(copy);
    if (signedInUser() !== a.ownerId) return;
    // Edits made while it was being created are not in the cloud yet: the copy carries them, and autosave sends them.
    const latest = active === a ? useProjectStore.getState().project : project;
    const mine = latest === project ? copy : { ...latest, name: latest.name === project.name ? copy.name : latest.name };
    seedCloudCopy(created.id, mine, created.revision, a.ownerId, latest !== project);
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
    const ownerId = signedInUser();
    if (!ownerId || currentRoute().kind === 'cloud') return;
    const before = useProjectStore.getState().project;
    const prevLocalId = projectKey() === PROJECT_AUTOSAVE_KEY ? useProjectStore.getState().localId : null;
    const created = await createProject(before);
    if (signedInUser() !== ownerId) return;
    // Edits made while it was being created are not in the cloud yet: the copy carries them, and autosave sends them.
    const latest = projectKey() === PROJECT_AUTOSAVE_KEY ? useProjectStore.getState().project : before;
    seedCloudCopy(created.id, latest, created.revision, ownerId, latest !== before);
    useSyncStore.setState({ offerSave: false });
    if (projectKey() === PROJECT_AUTOSAVE_KEY) {
      const { printer } = useBoxStore.getState().params;
      useProjectStore.getState().openProject(projectFromParams({ ...DEFAULT_PARAMS, printer }));
    }
    if (prevLocalId) {
      void uploadLocalVersionsToCloud(`local:${prevLocalId}`, created.id).catch((e) =>
        console.warn('Boxsmith: could not upload local box history', e),
      );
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

async function beforeSignOut(): Promise<boolean> {
  const engine = active?.engine;
  const saving = [...leaving.values(), ...(engine?.hasUnsaved() ? [engine.flush()] : [])];
  if (saving.length) await Promise.race([Promise.all(saving), new Promise((r) => setTimeout(r, 5000))]);
  const unsaved = listCloudCopies().filter((c) => c.dirty).length;
  if (unsaved) {
    const what = unsaved === 1 ? 'A project has changes' : `${unsaved} projects have changes`;
    if (!confirm(`${what} that are not saved to your account yet. Signing out removes them from this device. Sign out anyway?`)) return false;
  }
  // A shared computer keeps no copies of the account's projects. Leave the cloud page first, so nothing writes a copy
  // back after it is removed.
  leaveCloud();
  closeSignIn();
  useSyncStore.setState({ offerSave: false });
  if (currentRoute().kind === 'cloud') navigate('/');
  dropCloudCopies(() => true);
  return true;
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  const { cloud, dirty } = useProjectStore.getState();
  if (!cloud || !dirty) return;
  // The device copy is written on every edit, so warn only when that write failed, or when the session has ended
  // (a signed-out visit to this project does not keep the copy).
  if (autosaveFailed() || active?.expired) e.preventDefault();
}

let started = false;

export function startCloudSync(): void {
  if (started) return;
  started = true;
  // Google, magic links and email confirmation come back with `?auth=1`; the session check removes it once the session
  // is known (a check that got no answer leaves it, and the next one tries again).
  const fromAuthLink = new URLSearchParams(location.search).has('auth');
  let status: AuthStatus = useAuthStore.getState().status;
  let userId = signedInUser();
  useAuthStore.subscribe((s) => {
    const prev = status;
    const prevUser = userId;
    status = s.status;
    userId = s.user?.id ?? null;
    if (prev === status && prevUser === userId) return;
    if (status === 'signed-in' && userId) {
      // Copies of any other account (signed in on this browser before) go before anything can show them.
      const owner = userId;
      dropCloudCopies((c) => c.ownerId !== owner);
      // A session check that answers late (after `unreachable`) is no sign-in, unless the page came from a sign-in link.
      onSignedIn(prev === 'signed-out' || ((prev === 'unknown' || prev === 'unreachable') && fromAuthLink));
    }
    reconcile();
  });
  onRouteChange(reconcile);
  setBeforeSignOut(beforeSignOut);
  setAfterAccountDelete(() => {
    leaveCloud();
    closeSignIn();
    useSyncStore.setState({ offerSave: false });
    if (currentRoute().kind === 'cloud') navigate('/');
    dropCloudCopies(() => true);
  });
  window.addEventListener('beforeunload', onBeforeUnload);
  reconcile();
}
