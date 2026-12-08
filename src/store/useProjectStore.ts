import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { DEFAULT_PARAMS, parseParams, type BoxParams } from '../model/schema';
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
import { useBoxStore, type History } from './useBoxStore';

const LEGACY_KEY = 'box-designer:v1';
/** A project saved by a newer Boxsmith is copied here before this version takes over the autosave. */
export const NEWER_PROJECT_KEY = 'boxsmith:project:newer';
const NEWER_NOTICE = 'This project was saved by a newer version of Boxsmith. Reload the page to open it';
const EMPTY: History = { past: [], future: [] };

type ProjectStore = {
  project: Project;
  activeId: string;
  /** A message for the user about how the project was loaded. Not saved. */
  notice: string | null;
  dismissNotice: () => void;
  setName: (name: string) => void;
  addBox: (mode: 'blank' | 'duplicate') => void;
  removeBox: (id: string) => void;
  renameBox: (id: string, name: string) => void;
  setQuantity: (id: string, quantity: number) => void;
  setActive: (id: string) => void;
  /** Replace the whole project (file, share link, cloud). */
  openProject: (p: Project) => void;
};

/** Undo history of boxes that are not in the editor. In memory only. */
const parked = new Map<string, History>();

/** True while the editor is being switched to another box, so the switch is not taken for an edit of that box. */
let switching = false;

function showInEditor(params: BoxParams, history: History) {
  switching = true;
  try {
    useBoxStore.getState().switchTo(params, history);
  } finally {
    switching = false;
  }
}

function legacyProject(): Project {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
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
      return {
        project: initial,
        activeId: initial.boxes[0].id,
        notice: null,
        dismissNotice: () => set({ notice: null }),
        setName: (name) => set({ project: { ...get().project, name: cutName(name, PROJECT_NAME_MAX) || 'Untitled project' } }),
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
          set({ project: mapBoxes(get().project, (b) => [...b, box]) });
          get().setActive(box.id);
        },
        removeBox: (id) => {
          const boxes = get().project.boxes;
          const i = boxes.findIndex((b) => b.id === id);
          if (boxes.length <= 1 || i < 0) return;
          if (id === get().activeId) get().setActive(boxes[i === 0 ? 1 : i - 1].id);
          parked.delete(id);
          set({ project: mapBoxes(get().project, (b) => b.filter((x) => x.id !== id)) });
        },
        renameBox: (id, name) =>
          set({ project: mapBoxes(get().project, (b) => b.map((x) => (x.id === id ? { ...x, name: cutName(name, BOX_NAME_MAX) || x.name } : x))) }),
        setQuantity: (id, q) => {
          if (!Number.isFinite(q)) return;
          set({ project: mapBoxes(get().project, (b) => b.map((x) => (x.id === id ? { ...x, quantity: Math.min(MAX_QUANTITY, Math.max(1, Math.round(q))) } : x))) });
        },
        setActive: (id) => {
          const { activeId, project } = get();
          const box = project.boxes.find((b) => b.id === id);
          if (!box || id === activeId) return;
          parked.set(activeId, useBoxStore.getState().history);
          set({ activeId: id });
          showInEditor(box.params, parked.get(id) ?? EMPTY);
          parked.delete(id);
        },
        openProject: (p) => {
          parked.clear();
          set({ project: p, activeId: p.boxes[0].id });
          showInEditor(p.boxes[0].params, EMPTY);
        },
      };
    },
    {
      name: 'boxsmith:project:v1',
      // Named explicitly: the default looks up window.localStorage, which does not exist outside a browser (tests).
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ project: s.project, activeId: s.activeId }),
      merge: (persisted, current) => {
        const saved = persisted as { project?: unknown; activeId?: unknown } | undefined;
        if (isNewerFormat(saved?.project)) {
          // parseProject would refuse it, and the next autosave would overwrite it: keep a copy, open the old autosave.
          try {
            localStorage.setItem(NEWER_PROJECT_KEY, JSON.stringify(saved!.project));
            return { ...current, notice: `${NEWER_NOTICE} — a copy has been kept.` };
          } catch {
            return { ...current, notice: `${NEWER_NOTICE}.` };
          }
        }
        const project = parseProject(saved?.project);
        if (!project) return current;
        const activeId = project.boxes.some((b) => b.id === saved?.activeId) ? (saved!.activeId as string) : project.boxes[0].id;
        return { ...current, project, activeId };
      },
    },
  ),
);

// Editor changes land in the active box; a printer change applies to the whole project.
useBoxStore.subscribe((s, prev) => {
  if (switching || s.params === prev.params) return;
  const { activeId, project } = useProjectStore.getState();
  const printerChanged = s.params.printer !== prev.params.printer;
  useProjectStore.setState({
    project: mapBoxes(project, (b) =>
      b.map((x) => (x.id === activeId ? { ...x, params: s.params } : printerChanged ? { ...x, params: { ...x.params, printer: s.params.printer } } : x)),
    ),
  });
});

// Start the editor on the active box.
{
  const { project, activeId } = useProjectStore.getState();
  showInEditor((project.boxes.find((b) => b.id === activeId) ?? project.boxes[0]).params, EMPTY);
}
