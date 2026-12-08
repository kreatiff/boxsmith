import { create } from 'zustand';
import { useSyncStore } from '../cloud/sync';
import { BOX_NAME_MAX, cutName } from '../model/project';
import type { BoxParams } from '../model/schema';
import { PROJECT_BACKUP_LOCAL_ID_KEY } from '../store/storageKeys';
import { useBoxStore } from '../store/useBoxStore';
import { currentVersionProjectKey, ensureLocalIdPersisted, useProjectStore } from '../store/useProjectStore';
import { useViewStore } from '../store/useViewStore';
import { geometryWorker } from '../worker/client';
import { localVersionStore } from './localStore';
import {
  normalizeLabel,
  shouldSnapshot,
  toPrune,
  type BoxVersion,
  type SnapshotReason,
  type VersionKind,
} from './rules';
import { versionStore } from './store';

const EDIT_DEBOUNCE_MS = 1200;

type HistoryState = {
  versions: BoxVersion[];
  loading: boolean;
  error: string | null;
  loadedKey: string | null;
};

export const useHistoryStore = create<HistoryState>(() => ({
  versions: [],
  loading: false,
  error: null,
  loadedKey: null,
}));

type PendingCloudOp =
  | { type: 'add'; input: Omit<BoxVersion, 'id' | 'createdAt'> }
  | { type: 'remove'; projectKey: string; ids: string[] }
  | { type: 'removeBox'; projectKey: string; boxId: string };

const pendingCloudOps: PendingCloudOp[] = [];
const latestCache = new Map<string, BoxVersion | undefined>();
const dirtyBoxes = new Set<string>();

let editTimer: ReturnType<typeof setTimeout> | undefined;
let previewSeq = 0;
let refreshSeq = 0;
let started = false;
let stopSubs: (() => void) | null = null;

function cacheKey(projectKey: string, boxId: string): string {
  return `${projectKey}\u0000${boxId}`;
}

export function formatTimeShort(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function isCloudKey(projectKey: string): boolean {
  return !projectKey.startsWith('local:');
}

function isNetworkOrOfflineError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const err = e as { offline?: boolean; code?: string; status?: number };
  return err.offline === true || err.code === 'NETWORK_ERROR' || (typeof err.status === 'number' && err.status >= 500);
}

function activeCompositeKey(): string | null {
  const pk = currentVersionProjectKey();
  const boxId = useProjectStore.getState().activeId;
  return pk && boxId ? cacheKey(pk, boxId) : null;
}

export async function refreshHistory(): Promise<void> {
  const pk = currentVersionProjectKey();
  const boxId = useProjectStore.getState().activeId;
  if (!pk || !boxId || useSyncStore.getState().shared !== null) {
    useHistoryStore.setState({ versions: [], loading: false, error: null, loadedKey: null });
    return;
  }

  const key = cacheKey(pk, boxId);
  const seq = ++refreshSeq;
  useHistoryStore.setState({ loading: true, error: null });
  try {
    const versions = await versionStore(pk).list(pk, boxId);
    if (seq !== refreshSeq) return;
    latestCache.set(key, versions[0]);
    useHistoryStore.setState({ versions, loading: false, error: null, loadedKey: key });
  } catch (e) {
    if (seq !== refreshSeq) return;
    useHistoryStore.setState({
      loading: false,
      error: e instanceof Error ? e.message : 'Could not load version history',
      loadedKey: key,
    });
  }
}

async function resolveLatest(projectKey: string, boxId: string): Promise<BoxVersion | undefined> {
  const key = cacheKey(projectKey, boxId);
  if (latestCache.has(key)) return latestCache.get(key);
  const list = await versionStore(projectKey).list(projectKey, boxId);
  latestCache.set(key, list[0]);
  return list[0];
}

async function pruneInBackground(projectKey: string, boxId: string): Promise<void> {
  try {
    const store = versionStore(projectKey);
    const list = await store.list(projectKey, boxId);
    latestCache.set(cacheKey(projectKey, boxId), list[0]);
    const pruneIds = toPrune(list, Date.now());
    if (pruneIds.length > 0) {
      await store.remove(pruneIds);
      if (activeCompositeKey() === cacheKey(projectKey, boxId)) {
        const pruneSet = new Set(pruneIds);
        useHistoryStore.setState((s) => ({
          versions: s.versions.filter((v) => !pruneSet.has(v.id)),
        }));
      }
    }
  } catch (e) {
    console.warn('Boxsmith: history prune failed', e);
  }
}

export async function snapshotNow(
  reason: SnapshotReason,
  opts: {
    kind?: VersionKind;
    label?: string | null;
    params?: BoxParams;
    projectKey?: string;
    boxId?: string;
    force?: boolean;
  } = {},
): Promise<BoxVersion | null> {
  if (useSyncStore.getState().shared !== null) return null;

  const projectKey = opts.projectKey ?? currentVersionProjectKey();
  const boxId = opts.boxId ?? useProjectStore.getState().activeId;
  if (!projectKey || !boxId) return null;

  const boxState = useBoxStore.getState();
  const params = opts.params ?? boxState.params;
  const interacting = opts.params ? false : boxState.interacting;
  const kind: VersionKind = opts.kind ?? (reason === 'restore' ? 'restore' : 'auto');
  const key = cacheKey(projectKey, boxId);

  if (isCloudKey(projectKey) && reason !== 'restore' && !opts.force) {
    const sync = useSyncStore.getState();
    const kindStatus = sync.status?.kind;
    if (sync.gate !== null || kindStatus === 'loading' || kindStatus === 'signed-out' || kindStatus === 'missing') {
      return null;
    }
  }

  if (!opts.force && reason !== 'restore' && reason !== 'fix' && opts.kind !== 'named' && !dirtyBoxes.has(key)) {
    return null;
  }

  const now = Date.now();

  try {
    const latest = opts.force ? undefined : await resolveLatest(projectKey, boxId);
    if (!opts.force && !shouldSnapshot(latest, params, reason, now, interacting)) {
      if (latest) dirtyBoxes.delete(key);
      return null;
    }

    if (!isCloudKey(projectKey)) ensureLocalIdPersisted();

    const input: Omit<BoxVersion, 'id' | 'createdAt'> = {
      projectKey,
      boxId,
      kind,
      label: opts.label ? normalizeLabel(opts.label) || null : null,
      params,
    };

    try {
      const created = await versionStore(projectKey).add(input);
      latestCache.set(key, created);
      dirtyBoxes.delete(key);
      if (activeCompositeKey() === key) {
        useHistoryStore.setState((s) => ({
          versions: [created, ...s.versions.filter((v) => v.id !== created.id)],
        }));
      }
      if (kind !== 'named') {
        void pruneInBackground(projectKey, boxId);
      }
      return created;
    } catch (e) {
      if (isCloudKey(projectKey) && isNetworkOrOfflineError(e)) {
        pendingCloudOps.push({ type: 'add', input });
      }
      console.warn('Boxsmith: could not save box version snapshot', e);
      if (opts.kind === 'named') throw e;
      return null;
    }
  } catch (e) {
    if (opts.kind === 'named') throw e;
    console.warn('Boxsmith: version check failed', e);
    return null;
  }
}

export async function saveNamedVersion(label: string): Promise<BoxVersion> {
  const clean = normalizeLabel(label);
  if (!clean) throw new Error('Enter a version name');
  const pk = currentVersionProjectKey();
  const boxId = useProjectStore.getState().activeId;
  if (!pk || !boxId || useSyncStore.getState().shared !== null) {
    throw new Error('Cannot save a version while viewing a read-only shared project');
  }
  if (!isCloudKey(pk)) ensureLocalIdPersisted();
  const params = useBoxStore.getState().params;
  const created = await versionStore(pk).add({
    projectKey: pk,
    boxId,
    kind: 'named',
    label: clean,
    params,
  });
  const key = cacheKey(pk, boxId);
  latestCache.set(key, created);
  if (activeCompositeKey() === key) {
    useHistoryStore.setState((s) => ({
      versions: [created, ...s.versions.filter((v) => v.id !== created.id)],
    }));
  }
  return created;
}

export async function renameVersion(id: string, label: string): Promise<void> {
  const pk = currentVersionProjectKey();
  if (!pk) return;
  const clean = normalizeLabel(label);
  if (!clean) throw new Error('Version name cannot be empty');
  await versionStore(pk).rename(id, clean);
  useHistoryStore.setState((s) => ({
    versions: s.versions.map((v) => (v.id === id ? { ...v, label: clean } : v)),
  }));
}

export async function deleteVersion(id: string): Promise<void> {
  const pk = currentVersionProjectKey();
  if (!pk) return;
  await versionStore(pk).remove([id]);
  const key = activeCompositeKey();
  useHistoryStore.setState((s) => {
    const next = s.versions.filter((v) => v.id !== id);
    if (key) latestCache.set(key, next[0]);
    return { versions: next };
  });
  if (useViewStore.getState().preview?.version.id === id) {
    exitPreview();
  }
}

export async function previewVersion(version: BoxVersion): Promise<void> {
  const seq = ++previewSeq;
  useViewStore.getState().setPreview({
    version,
    params: version.params,
    result: null,
    building: true,
    error: null,
  });
  try {
    const result = await geometryWorker().build(version.params, 'full');
    if (seq !== previewSeq) return;
    useViewStore.getState().setPreview({
      version,
      params: version.params,
      result,
      building: false,
      error: null,
    });
  } catch (e) {
    if (seq !== previewSeq) return;
    useViewStore.getState().setPreview({
      version,
      params: version.params,
      result: null,
      building: false,
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

export function exitPreview(): void {
  ++previewSeq;
  useViewStore.getState().setPreview(null);
}

export async function restoreVersion(version: BoxVersion): Promise<void> {
  if (useSyncStore.getState().shared !== null) return;
  clearTimeout(editTimer);
  const pk = currentVersionProjectKey();
  const boxId = useProjectStore.getState().activeId;
  const currentParams = useBoxStore.getState().params;
  const timeLabel = formatTimeShort(version.createdAt);
  const restoreLabel = timeLabel ? `Before restoring the ${timeLabel} version` : 'Before restoring a version';

  if (pk && boxId) {
    await snapshotNow('restore', {
      kind: 'restore',
      label: restoreLabel,
      params: currentParams,
      projectKey: pk,
      boxId,
    });
  }

  exitPreview();
  useBoxStore.getState().load(version.params);
  if (useViewStore.getState().historyOpen) {
    await refreshHistory();
  }
}

export function copyVersionAsNewBox(version: BoxVersion): void {
  if (useSyncStore.getState().shared !== null) return;
  const { project, activeId } = useProjectStore.getState();
  const active = project.boxes.find((b) => b.id === activeId);
  const baseName = version.label || active?.name || 'Box';
  const name = cutName(`${baseName} copy`, BOX_NAME_MAX) || 'Box copy';
  exitPreview();
  useProjectStore.getState().addBoxWithParams(version.params, name);
}

export async function flushPendingHistoryWrites(): Promise<void> {
  if (pendingCloudOps.length === 0) return;
  const queue = pendingCloudOps.splice(0, pendingCloudOps.length);
  for (let i = 0; i < queue.length; i++) {
    const op = queue[i];
    try {
      const store = versionStore(op.type === 'add' ? op.input.projectKey : op.projectKey);
      if (op.type === 'add') await store.add(op.input);
      else if (op.type === 'remove') await store.remove(op.ids);
      else await store.removeBox(op.projectKey, op.boxId);
    } catch (e) {
      if (isNetworkOrOfflineError(e)) {
        pendingCloudOps.unshift(...queue.slice(i));
        return;
      }
      console.warn('Boxsmith: dropping unrecoverable queued history write', e);
    }
  }
}

function scheduleEditSnapshot(): void {
  clearTimeout(editTimer);
  if (useSyncStore.getState().shared !== null || useViewStore.getState().preview !== null) return;
  if (useBoxStore.getState().interacting) return;
  if (!currentVersionProjectKey()) return;
  editTimer = setTimeout(() => {
    void snapshotNow('edit');
  }, EDIT_DEBOUNCE_MS);
}

function runStartupCleanup(): void {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
  const keep = new Set<string>();
  const currentKey = currentVersionProjectKey();
  if (currentKey && !isCloudKey(currentKey)) keep.add(currentKey);
  try {
    const backupId = localStorage.getItem(PROJECT_BACKUP_LOCAL_ID_KEY);
    if (backupId) keep.add(`local:${backupId}`);
  } catch {
    // Storage unavailable; skip backup keep lookup.
  }
  void localVersionStore.cleanupOrphans(keep).catch((e) => console.warn('Boxsmith: orphan history cleanup failed', e));
}

export function startHistoryRecorder(): void {
  if (started) return;
  started = true;
  runStartupCleanup();

  let prevProjectKey = currentVersionProjectKey();
  let prevActiveId = useProjectStore.getState().activeId;
  let prevProject = useProjectStore.getState().project;

  const unsubBox = useBoxStore.subscribe((s, prev) => {
    if (s.params === prev.params && s.interacting === prev.interacting) return;
    if (!s.interacting && (s.params !== prev.params || prev.interacting)) {
      scheduleEditSnapshot();
    } else if (s.interacting) {
      clearTimeout(editTimer);
    }
  });

  const unsubProject = useProjectStore.subscribe((s) => {
    const nextProjectKey = currentVersionProjectKey();
    const nextActiveId = s.activeId;
    const nextProject = s.project;

    const projectChanged = nextProjectKey !== prevProjectKey;
    const boxChanged = nextActiveId !== prevActiveId;

    if (!projectChanged && !boxChanged && nextProjectKey) {
      for (const box of nextProject.boxes) {
        const prevBox = prevProject.boxes.find((b) => b.id === box.id);
        if (prevBox && prevBox.params !== box.params) {
          dirtyBoxes.add(cacheKey(nextProjectKey, box.id));
        }
      }
    }

    if (!projectChanged && prevProjectKey) {
      const nextIds = new Set(nextProject.boxes.map((b) => b.id));
      for (const oldBox of prevProject.boxes) {
        if (!nextIds.has(oldBox.id)) {
          const removedKey = cacheKey(prevProjectKey, oldBox.id);
          latestCache.delete(removedKey);
          dirtyBoxes.delete(removedKey);
          void versionStore(prevProjectKey)
            .removeBox(prevProjectKey, oldBox.id)
            .catch((e) => {
              if (isCloudKey(prevProjectKey!) && isNetworkOrOfflineError(e)) {
                pendingCloudOps.push({ type: 'removeBox', projectKey: prevProjectKey!, boxId: oldBox.id });
              } else {
                console.warn('Boxsmith: failed to remove box history', e);
              }
            });
        }
      }
    }

    if (projectChanged || boxChanged) {
      clearTimeout(editTimer);
      if (!projectChanged && boxChanged && prevProjectKey && useSyncStore.getState().shared === null) {
        const leftBox = prevProject.boxes.find((b) => b.id === prevActiveId);
        if (leftBox && nextProject.boxes.some((b) => b.id === prevActiveId)) {
          void snapshotNow('leave', {
            params: leftBox.params,
            projectKey: prevProjectKey,
            boxId: prevActiveId,
          });
        }
      }
      exitPreview();
      if (useViewStore.getState().historyOpen) {
        void refreshHistory();
      }
    }

    prevProjectKey = nextProjectKey;
    prevActiveId = nextActiveId;
    prevProject = nextProject;
  });

  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      clearTimeout(editTimer);
      void snapshotNow('hidden');
    }
  };
  const onOnline = () => {
    void flushPendingHistoryWrites();
  };
  const unsubSync = useSyncStore.subscribe((s, prev) => {
    if (s.status?.kind === 'saved' && prev.status?.kind !== 'saved') {
      void flushPendingHistoryWrites();
    }
  });

  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  if (typeof window !== 'undefined') window.addEventListener('online', onOnline);

  stopSubs = () => {
    unsubBox();
    unsubProject();
    unsubSync();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
  };
}

export function resetHistoryRecorderForTests(): void {
  clearTimeout(editTimer);
  editTimer = undefined;
  stopSubs?.();
  stopSubs = null;
  started = false;
  previewSeq = 0;
  refreshSeq = 0;
  pendingCloudOps.length = 0;
  latestCache.clear();
  dirtyBoxes.clear();
  useHistoryStore.setState({ versions: [], loading: false, error: null, loadedKey: null });
}
