import { create } from 'zustand';
import { persist, type PersistStorage } from 'zustand/middleware';
import { CLOUD_ENABLED } from '../cloud/http';
import { DEFAULT_PARAMS, parseParams, type BoxParams, type Printer } from '../model/schema';
import {
  BOX_NAME_MAX,
  MAX_BOXES,
  MAX_QUANTITY,
  PROJECT_NAME_MAX,
  cutName,
  isNewerFormat,
  newBoxId,
  parseProject,
  projectFromParams,
  type Project,
  type ProjectBox,
} from '../model/project';
import { currentRoute, onRouteChange, type Route } from '../router';
import { LEGACY_AUTOSAVE_KEY, NEWER_PROJECT_KEY, PROJECT_AUTOSAVE_KEY, cloudIdFromKey, cloudProjectKey } from './storageKeys';
import { useBoxStore, type UndoHistory } from './useBoxStore';

const NEWER_NOTICE = 'This project was saved by a newer version of Boxsmith. An older copy is shown';
const EMPTY: UndoHistory = { past: [], future: [] };

/** Which cloud project a device copy belongs to, and the revision the cloud had when they last matched. */
export type CloudLink = { id: string; revision: number; savedAt: string };

type ProjectStore = {
  project: Project;
  activeId: string;
  /**
   * True while the project is one a share link opened and the user has not edited it since. Bootstrap then leaves
   * the backup alone, so following several links never loses the project the user had before. Saved.
   */
  openedFromLink: boolean;
  /** A message for the user about how the project was loaded. Not saved. */
  notice: string | null;
  /**
   * The cloud project this copy is of (at `/p/<id>`). Null for the local project, and at `/p/<id>` until the cloud
   * version has been loaded once. Saved.
   */
  cloud: CloudLink | null;
  /** The copy has changes the cloud does not have yet. Only ever true while `cloud` is set. Saved. */
  dirty: boolean;
  dismissNotice: () => void;
  setName: (name: string) => void;
  addBox: (mode: 'blank' | 'duplicate') => void;
  removeBox: (id: string) => void;
  renameBox: (id: string, name: string) => void;
  setQuantity: (id: string, quantity: number) => void;
  setActive: (id: string) => void;
  /**
   * Replace the whole project (file, share link). `p` must come from parseProject (or be built in code), so it
   * has at least one box; a project without boxes is ignored. On a cloud project this is an edit like any other.
   */
  openProject: (p: Project) => void;
  /**
   * Show the cloud version of project `id` (loaded, or chosen in a conflict); the copy is then clean. Ignored, and
   * false, unless the store is on that project's key: a load that finishes after the user has moved on must not land
   * in another project.
   */
  showCloudVersion: (id: string, p: Project, revision: number) => boolean;
};

type Persisted = Pick<ProjectStore, 'project' | 'activeId' | 'openedFromLink' | 'cloud' | 'dirty'>;

/** Undo history of boxes that are not in the editor. In memory only. */
const parked = new Map<string, UndoHistory>();

/** The printer is project-wide: undo steps a box kept while out of the editor must not bring an old printer back. */
function onPrinter(history: UndoHistory, printer: Printer): UndoHistory {
  const fix = (p: BoxParams) => (p.printer === printer ? p : { ...p, printer });
  return { past: history.past.map(fix), future: history.future.map(fix) };
}

let lastSaveFailed = false;
/** True when the latest autosave could not be written (storage full, blocked or missing). Not reactive. */
export const autosaveFailed = () => lastSaveFailed;

/**
 * localStorage that never throws, read as JSON (unreadable JSON counts as nothing stored). zustand persist writes
 * inside setState, so a failure (quota, storage blocked or missing) would otherwise escape from whichever action
 * changed the state and leave that action half done. Reads never throw either, which keeps rehydration synchronous
 * and complete: see switchProjectKey.
 */
const storage: PersistStorage<Persisted> = {
  getItem: (name) => {
    try {
      const raw = localStorage.getItem(name);
      return raw === null ? null : JSON.parse(raw);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, JSON.stringify(value));
      lastSaveFailed = false;
    } catch (e) {
      if (!lastSaveFailed) console.warn('Boxsmith: autosave failed', e);
      lastSaveFailed = true;
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      // Nothing to remove from storage we cannot reach.
    }
  },
};

function legacyProject(): Project {
  try {
    const raw = localStorage.getItem(LEGACY_AUTOSAVE_KEY);
    return projectFromParams(raw ? parseParams(JSON.parse(raw)?.state?.params) : DEFAULT_PARAMS);
  } catch {
    return projectFromParams(DEFAULT_PARAMS);
  }
}

/** The autosave key for a route: one per cloud project, and one for everything kept only on this device. */
export const keyForRoute = (route: Route) =>
  CLOUD_ENABLED && route.kind === 'cloud' ? cloudProjectKey(route.id) : PROJECT_AUTOSAVE_KEY;

/** The key the store reads and writes now. Changed only by switchProjectKey. */
let storeKey = keyForRoute(currentRoute());
export const projectKey = () => storeKey;

/** What a key with nothing (usable) stored opens as. */
function emptyState(key: string): Persisted & { notice: null } {
  // The single-box autosave of old Boxsmiths only ever becomes the local project. A cloud project with no copy on
  // this device shows a stand-in until its cloud version loads; the stand-in is never saved to the cloud.
  const project = cloudIdFromKey(key) ? projectFromParams(DEFAULT_PARAMS) : legacyProject();
  return { project, activeId: project.boxes[0].id, openedFromLink: false, notice: null, cloud: null, dirty: false };
}

const isRevision = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

function parseCloudLink(v: unknown, id: string): CloudLink | null {
  if (typeof v !== 'object' || v === null) return null;
  const { id: linked, revision, savedAt } = v as Record<string, unknown>;
  return linked === id && isRevision(revision) && typeof savedAt === 'string' ? { id, revision, savedAt } : null;
}

const mapBoxes = (p: Project, fn: (b: ProjectBox[]) => ProjectBox[]): Project => ({ ...p, boxes: fn(p.boxes) });

export const useProjectStore = create<ProjectStore>()(
  persist(
    (set, get) => {
      const initial = emptyState(storeKey);
      /** Every user edit goes through here: it also makes a project opened from a link the user's own. */
      const edit = (project: Project) => set({ project, openedFromLink: false, dirty: get().cloud !== null });
      return {
        ...initial,
        dismissNotice: () => set({ notice: null }),
        setName: (name) => edit({ ...get().project, name: cutName(name, PROJECT_NAME_MAX) || 'Untitled project' }),
        addBox: (mode) => {
          // parseProject keeps only MAX_BOXES on reload, so never let the project grow past it.
          if (get().project.boxes.length >= MAX_BOXES) return;
          const editing = useBoxStore.getState().params;
          const active = get().project.boxes.find((b) => b.id === get().activeId);
          const box: ProjectBox = {
            id: newBoxId(),
            name: mode === 'duplicate' && active ? cutName(`${active.name} copy`, BOX_NAME_MAX) : `Box ${get().project.boxes.length + 1}`,
            quantity: 1,
            params: mode === 'duplicate' ? editing : { ...DEFAULT_PARAMS, printer: editing.printer },
          };
          edit(mapBoxes(get().project, (b) => [...b, box]));
          get().setActive(box.id);
        },
        removeBox: (id) => {
          const boxes = get().project.boxes;
          const i = boxes.findIndex((b) => b.id === id);
          if (boxes.length <= 1 || i < 0) return;
          if (id === get().activeId) get().setActive(boxes[i === 0 ? 1 : i - 1].id);
          parked.delete(id);
          edit(mapBoxes(get().project, (b) => b.filter((x) => x.id !== id)));
        },
        renameBox: (id, name) =>
          edit(mapBoxes(get().project, (b) => b.map((x) => (x.id === id ? { ...x, name: cutName(name, BOX_NAME_MAX) || x.name } : x)))),
        setQuantity: (id, q) => {
          if (!Number.isFinite(q)) return;
          edit(mapBoxes(get().project, (b) => b.map((x) => (x.id === id ? { ...x, quantity: Math.min(MAX_QUANTITY, Math.max(1, Math.round(q))) } : x))));
        },
        setActive: (id) => {
          const { activeId, project } = get();
          const box = project.boxes.find((b) => b.id === id);
          if (!box || id === activeId) return;
          parked.set(activeId, useBoxStore.getState().history);
          set({ activeId: id });
          useBoxStore.getState().switchTo(box.params, onPrinter(parked.get(id) ?? EMPTY, box.params.printer));
          parked.delete(id);
        },
        openProject: (p) => {
          if (!p.boxes.length) return;
          parked.clear();
          set({ project: p, activeId: p.boxes[0].id, openedFromLink: false, dirty: get().cloud !== null });
          useBoxStore.getState().switchTo(p.boxes[0].params, EMPTY);
        },
        showCloudVersion: (id, p, revision) => {
          if (storeKey !== cloudProjectKey(id) || !p.boxes.length) return false;
          parked.clear();
          const activeId = p.boxes.some((b) => b.id === get().activeId) ? get().activeId : p.boxes[0].id;
          set({ project: p, activeId, openedFromLink: false, cloud: { id, revision, savedAt: new Date().toISOString() }, dirty: false });
          showActiveBox();
          return true;
        },
      };
    },
    {
      name: storeKey,
      // Keep `version` at 0. Unless a `migrate` is given, zustand drops stored state with another version, and the next
      // edit then overwrites it unseen, bypassing isNewerFormat. Older Boxsmiths have no `migrate`, so a newer one must
      // not bump it either: bump PROJECT_FORMAT instead.
      version: 0,
      // Also needed outside a browser (tests): the default storage looks up window.localStorage.
      storage,
      partialize: (s) => ({ project: s.project, activeId: s.activeId, openedFromLink: s.openedFromLink, cloud: s.cloud, dirty: s.dirty }),
      // Runs on start-up and on every key switch, so it starts from the key's empty state, never from the project the
      // store held before (which belongs to another key).
      merge: (persisted, current) => {
        const fresh = { ...current, ...emptyState(storeKey) };
        const saved = persisted as { project?: unknown; activeId?: unknown; openedFromLink?: unknown; cloud?: unknown; dirty?: unknown } | undefined;
        if (isNewerFormat(saved?.project)) {
          // parseProject would refuse it, and the next autosave would overwrite it: keep a copy, open the old autosave.
          try {
            localStorage.setItem(NEWER_PROJECT_KEY, JSON.stringify(saved!.project));
            return { ...fresh, notice: `${NEWER_NOTICE}; the newer one has been kept.` };
          } catch {
            return { ...fresh, notice: `${NEWER_NOTICE}.` };
          }
        }
        const project = parseProject(saved?.project);
        if (!project) return fresh;
        const activeId = project.boxes.some((b) => b.id === saved?.activeId) ? (saved!.activeId as string) : project.boxes[0].id;
        const id = cloudIdFromKey(storeKey);
        const cloud = id ? parseCloudLink(saved?.cloud, id) : null;
        return { ...fresh, project, activeId, openedFromLink: saved?.openedFromLink === true, cloud, dirty: cloud !== null && saved?.dirty === true };
      },
    },
  ),
);

/** Put the active box in the editor, with a fresh undo history. */
function showActiveBox() {
  const { project, activeId } = useProjectStore.getState();
  useBoxStore.getState().switchTo((project.boxes.find((b) => b.id === activeId) ?? project.boxes[0]).params, EMPTY);
}

/**
 * Point the store at another key and show the project stored there (or that key's empty state).
 *
 * zustand persist writes each setState under the name set *at that moment*. So nothing may call setState between
 * setOptions and the end of rehydrate, or the old project would be written under the new key. Here nothing can:
 * this storage is synchronous and never throws, so rehydrate() has finished (merge included) before it returns, and
 * hydration's own set() does not write. The new key is first written by the next edit, with the new project; the old
 * key keeps what its last write left.
 */
export function switchProjectKey(key: string): void {
  if (key === storeKey) return;
  storeKey = key;
  useProjectStore.persist.setOptions({ name: key });
  void useProjectStore.persist.rehydrate();
  parked.clear();
  showActiveBox();
}

/**
 * Write a device copy for cloud project `id` without opening it (before navigating to it). `dirty`: `project` has
 * changes that revision `revision` lacks.
 */
export function seedCloudCopy(id: string, project: Project, revision: number, dirty = false): void {
  const state: Persisted = {
    project,
    activeId: project.boxes[0].id,
    openedFromLink: false,
    cloud: { id, revision, savedAt: new Date().toISOString() },
    dirty,
  };
  storage.setItem(cloudProjectKey(id), { state, version: 0 });
}

/** Remove the device copy of cloud project `id`, unless the store is showing it. */
export function forgetCloudCopy(id: string): void {
  const key = cloudProjectKey(id);
  if (key !== storeKey) storage.removeItem(key);
}

/**
 * A save of `saved` over revision `base` of cloud project `id` succeeded with `revision`. The copy becomes clean
 * unless it changed while the save ran (every edit makes a new project object). Works whether or not the store still
 * shows that project: a save that finishes after the user has moved on updates the stored copy, so the next visit
 * does not take the user's own save for someone else's change.
 */
export function recordCloudSave(id: string, base: number, revision: number, saved: Project): void {
  const savedAt = new Date().toISOString();
  if (storeKey === cloudProjectKey(id)) {
    const { cloud, project, dirty } = useProjectStore.getState();
    if (cloud?.id !== id || cloud.revision !== base) return;
    useProjectStore.setState({ cloud: { id, revision, savedAt }, dirty: dirty && project !== saved });
    return;
  }
  const stored = storage.getItem(cloudProjectKey(id)) as { state?: Partial<Persisted>; version?: number } | null;
  const state = stored?.state;
  if (!state || state.cloud?.id !== id || state.cloud.revision !== base) return;
  const changed = JSON.stringify(state.project) !== JSON.stringify(saved);
  storage.setItem(cloudProjectKey(id), { ...stored, state: { ...(state as Persisted), cloud: { id, revision, savedAt }, dirty: state.dirty === true && changed } });
}

/** "Keep mine" after a conflict: the copy now counts as based on `revision`, so the next save goes over it. */
export function rebaseCloudCopy(id: string, revision: number): void {
  const { cloud } = useProjectStore.getState();
  if (storeKey !== cloudProjectKey(id) || cloud?.id !== id) return;
  useProjectStore.setState({ cloud: { ...cloud, revision }, dirty: true });
}

// Editor changes land in the active box; a printer change applies to the whole project. A switch (switchTo) shows
// the box's stored params object itself, so it never counts as an edit; real edits and undo/redo always set another one.
useBoxStore.subscribe(({ params }) => {
  const { activeId, project, cloud } = useProjectStore.getState();
  const active = project.boxes.find((b) => b.id === activeId);
  if (!active || params === active.params) return;
  const printerChanged = params.printer !== active.params.printer;
  useProjectStore.setState({
    project: mapBoxes(project, (b) =>
      b.map((x) => (x.id === activeId ? { ...x, params } : printerChanged ? { ...x, params: { ...x.params, printer: params.printer } } : x)),
    ),
    openedFromLink: false,
    dirty: cloud !== null,
  });
  // A `#P=` / `#p=` share link in the URL is stale once the design is edited; drop it so a reload keeps the autosave.
  if (typeof location !== 'undefined' && /[#&][pP]=/.test(location.hash)) {
    history.replaceState(null, '', location.pathname + location.search);
  }
});

// Each page has its own copy: `/p/<id>` its cloud project's, everything else the local project.
onRouteChange((route) => switchProjectKey(keyForRoute(route)));

// Start the editor on the active box.
showActiveBox();
