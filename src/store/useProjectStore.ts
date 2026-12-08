import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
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
import { LEGACY_AUTOSAVE_KEY, NEWER_PROJECT_KEY, PROJECT_AUTOSAVE_KEY } from './storageKeys';
import { useBoxStore, type UndoHistory } from './useBoxStore';

const NEWER_NOTICE = 'This project was saved by a newer version of Boxsmith. An older copy is shown';
const EMPTY: UndoHistory = { past: [], future: [] };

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
  dismissNotice: () => void;
  setName: (name: string) => void;
  addBox: (mode: 'blank' | 'duplicate') => void;
  removeBox: (id: string) => void;
  renameBox: (id: string, name: string) => void;
  setQuantity: (id: string, quantity: number) => void;
  setActive: (id: string) => void;
  /**
   * Replace the whole project (file, share link, cloud). `p` must come from parseProject (or be built in code), so it
   * has at least one box; a project without boxes is ignored.
   */
  openProject: (p: Project) => void;
};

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
 * localStorage that never throws. zustand persist writes inside setState, so a failure (quota, storage blocked or
 * missing) would otherwise escape from whichever action changed the state and leave that action half done.
 */
const safeLocalStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value);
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

const mapBoxes = (p: Project, fn: (b: ProjectBox[]) => ProjectBox[]): Project => ({ ...p, boxes: fn(p.boxes) });

export const useProjectStore = create<ProjectStore>()(
  persist(
    (set, get) => {
      const initial = legacyProject();
      /** Every user edit goes through here: it also makes a project opened from a link the user's own. */
      const edit = (project: Project) => set({ project, openedFromLink: false });
      return {
        project: initial,
        activeId: initial.boxes[0].id,
        openedFromLink: false,
        notice: null,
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
          set({ project: p, activeId: p.boxes[0].id, openedFromLink: false });
          useBoxStore.getState().switchTo(p.boxes[0].params, EMPTY);
        },
      };
    },
    {
      name: PROJECT_AUTOSAVE_KEY,
      // Keep `version` at 0. Unless a `migrate` is given, zustand drops stored state with another version, and the next
      // edit then overwrites it unseen, bypassing isNewerFormat. Older Boxsmiths have no `migrate`, so a newer one must
      // not bump it either: bump PROJECT_FORMAT instead.
      version: 0,
      // Also needed outside a browser (tests): the default storage looks up window.localStorage.
      storage: createJSONStorage(() => safeLocalStorage),
      partialize: (s) => ({ project: s.project, activeId: s.activeId, openedFromLink: s.openedFromLink }),
      merge: (persisted, current) => {
        const saved = persisted as { project?: unknown; activeId?: unknown; openedFromLink?: unknown } | undefined;
        if (isNewerFormat(saved?.project)) {
          // parseProject would refuse it, and the next autosave would overwrite it: keep a copy, open the old autosave.
          try {
            localStorage.setItem(NEWER_PROJECT_KEY, JSON.stringify(saved!.project));
            return { ...current, notice: `${NEWER_NOTICE}; the newer one has been kept.` };
          } catch {
            return { ...current, notice: `${NEWER_NOTICE}.` };
          }
        }
        const project = parseProject(saved?.project);
        if (!project) return current;
        const activeId = project.boxes.some((b) => b.id === saved?.activeId) ? (saved!.activeId as string) : project.boxes[0].id;
        return { ...current, project, activeId, openedFromLink: saved?.openedFromLink === true };
      },
    },
  ),
);

// Editor changes land in the active box; a printer change applies to the whole project. A switch (switchTo) shows
// the box's stored params object itself, so it never counts as an edit; real edits and undo/redo always set another one.
useBoxStore.subscribe(({ params }) => {
  const { activeId, project } = useProjectStore.getState();
  const active = project.boxes.find((b) => b.id === activeId);
  if (!active || params === active.params) return;
  const printerChanged = params.printer !== active.params.printer;
  useProjectStore.setState({
    project: mapBoxes(project, (b) =>
      b.map((x) => (x.id === activeId ? { ...x, params } : printerChanged ? { ...x, params: { ...x.params, printer: params.printer } } : x)),
    ),
    openedFromLink: false,
  });
  // A `#P=` / `#p=` share link in the URL is stale once the design is edited; drop it so a reload keeps the autosave.
  if (typeof location !== 'undefined' && /[#&][pP]=/.test(location.hash)) {
    history.replaceState(null, '', location.pathname + location.search);
  }
});

// Start the editor on the active box.
{
  const { project, activeId } = useProjectStore.getState();
  useBoxStore.getState().switchTo((project.boxes.find((b) => b.id === activeId) ?? project.boxes[0]).params, EMPTY);
}
