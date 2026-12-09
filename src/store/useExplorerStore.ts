import { create } from 'zustand';
import { CLOUD_ENABLED } from '../cloud/http';
import { listProjects, loadProject, type CloudSummary } from '../cloud/projects';
import {
  DEFAULT_EXPLORER_LAYOUT,
  parseExplorerLayout,
  type ExplorerLayout,
  type ExplorerMode,
  type Point,
  type Size,
} from '../ui/project/explorerLayout';
import { EXPLORER_LAYOUT_KEY } from './storageKeys';
import { useAuthStore } from './useAuthStore';
import { readCloudCopy } from './useProjectStore';

export type CachedBox = {
  id: string;
  name: string;
  quantity: number;
};

type ExplorerStore = ExplorerLayout & {
  cloudProjects: CloudSummary[];
  cloudLoading: boolean;
  cloudError: string | null;
  boxCache: Record<string, CachedBox[]>;
  boxLoading: Record<string, boolean>;
  boxError: Record<string, string>;

  setMode: (mode: ExplorerMode) => void;
  setCollapsed: (collapsed: boolean) => void;
  toggleCollapsed: () => void;
  setDockedWidth: (width: number) => void;
  setFloatingPos: (pos: Point) => void;
  setFloatingSize: (size: Size) => void;
  undockAt: (pos: Point) => void;
  dock: () => void;
  reveal: () => void;

  refreshCloudProjects: () => Promise<void>;
  patchCloudProject: (id: string, patch: Partial<CloudSummary>) => void;
  removeCloudProject: (id: string) => void;
  cacheProjectBoxes: (projectId: string, boxes: CachedBox[]) => void;
  loadProjectBoxes: (projectId: string, ownerId: string) => Promise<void>;
  resetCloudData: () => void;
};

function readPersistedLayout(): ExplorerLayout {
  try {
    const raw = localStorage.getItem(EXPLORER_LAYOUT_KEY);
    return raw ? parseExplorerLayout(JSON.parse(raw)) : { ...DEFAULT_EXPLORER_LAYOUT, floatingSize: { ...DEFAULT_EXPLORER_LAYOUT.floatingSize } };
  } catch {
    return { ...DEFAULT_EXPLORER_LAYOUT, floatingSize: { ...DEFAULT_EXPLORER_LAYOUT.floatingSize } };
  }
}

function savePersistedLayout(state: ExplorerLayout): void {
  try {
    const payload: ExplorerLayout = {
      mode: state.mode,
      collapsed: state.collapsed,
      dockedWidth: state.dockedWidth,
      floatingPos: state.floatingPos,
      floatingSize: state.floatingSize,
    };
    localStorage.setItem(EXPLORER_LAYOUT_KEY, JSON.stringify(payload));
  } catch {
    // Storage blocked or full; keep layout in memory for this session.
  }
}

let listSeq = 0;
const inFlightBoxLoads = new Map<string, Promise<void>>();

export const useExplorerStore = create<ExplorerStore>((set, get) => {
  const initial = readPersistedLayout();

  const updateLayout = (patch: Partial<ExplorerLayout>) => {
    set((prev) => {
      const next: ExplorerLayout = {
        mode: patch.mode ?? prev.mode,
        collapsed: patch.collapsed ?? prev.collapsed,
        dockedWidth: patch.dockedWidth ?? prev.dockedWidth,
        floatingPos: patch.floatingPos !== undefined ? patch.floatingPos : prev.floatingPos,
        floatingSize: patch.floatingSize ?? prev.floatingSize,
      };
      savePersistedLayout(next);
      return patch;
    });
  };

  return {
    ...initial,
    cloudProjects: [],
    cloudLoading: false,
    cloudError: null,
    boxCache: {},
    boxLoading: {},
    boxError: {},

    setMode: (mode) => updateLayout({ mode }),
    setCollapsed: (collapsed) => updateLayout({ collapsed }),
    toggleCollapsed: () => updateLayout({ collapsed: !get().collapsed }),
    setDockedWidth: (dockedWidth) => updateLayout({ dockedWidth }),
    setFloatingPos: (floatingPos) => updateLayout({ floatingPos }),
    setFloatingSize: (floatingSize) => updateLayout({ floatingSize }),
    undockAt: (floatingPos) => updateLayout({ mode: 'floating', collapsed: false, floatingPos }),
    dock: () => updateLayout({ mode: 'docked', collapsed: false }),
    reveal: () => updateLayout({ collapsed: false }),

    refreshCloudProjects: async () => {
      if (!CLOUD_ENABLED || useAuthStore.getState().status !== 'signed-in') {
        ++listSeq;
        set({ cloudProjects: [], cloudLoading: false, cloudError: null });
        return;
      }
      const seq = ++listSeq;
      set({ cloudLoading: true, cloudError: null });
      try {
        const items = await listProjects();
        if (seq !== listSeq) return;
        set({ cloudProjects: items, cloudLoading: false, cloudError: null });
      } catch (e) {
        if (seq !== listSeq) return;
        set({
          cloudLoading: false,
          cloudError: e instanceof Error ? e.message : 'Could not load cloud projects',
        });
      }
    },

    patchCloudProject: (id, patch) => {
      set((s) => ({
        cloudProjects: s.cloudProjects.map((p) => (p.id === id ? { ...p, ...patch } : p)),
      }));
    },

    removeCloudProject: (id) => {
      set((s) => {
        const nextCache = { ...s.boxCache };
        delete nextCache[id];
        return {
          cloudProjects: s.cloudProjects.filter((p) => p.id !== id),
          boxCache: nextCache,
        };
      });
    },

    cacheProjectBoxes: (projectId, boxes) => {
      const simplified = boxes.map((b) => ({ id: b.id, name: b.name, quantity: b.quantity }));
      set((s) => ({
        boxCache: { ...s.boxCache, [projectId]: simplified },
      }));
    },

    loadProjectBoxes: async (projectId, ownerId) => {
      const cachedCopy = readCloudCopy(projectId);
      if (cachedCopy && cachedCopy.cloud.ownerId === ownerId) {
        get().cacheProjectBoxes(projectId, cachedCopy.project.boxes);
      }

      const existing = inFlightBoxLoads.get(projectId);
      if (existing) return existing;

      const task = (async () => {
        set((s) => {
          const nextError = { ...s.boxError };
          delete nextError[projectId];
          return {
            boxLoading: { ...s.boxLoading, [projectId]: true },
            boxError: nextError,
          };
        });
        try {
          const loaded = await loadProject(projectId);
          // Only apply if the same user is still signed in.
          if (useAuthStore.getState().user?.id !== ownerId) return;
          if (!loaded) {
            set((s) => ({
              boxError: { ...s.boxError, [projectId]: 'Project not found' },
            }));
            return;
          }
          get().cacheProjectBoxes(projectId, loaded.project.boxes);
        } catch (e) {
          if (useAuthStore.getState().user?.id !== ownerId) return;
          set((s) => ({
            boxError: {
              ...s.boxError,
              [projectId]: e instanceof Error ? e.message : 'Could not load boxes',
            },
          }));
        } finally {
          inFlightBoxLoads.delete(projectId);
          set((s) => {
            const nextLoading = { ...s.boxLoading };
            delete nextLoading[projectId];
            return { boxLoading: nextLoading };
          });
        }
      })();

      inFlightBoxLoads.set(projectId, task);
      return task;
    },

    resetCloudData: () => {
      ++listSeq;
      inFlightBoxLoads.clear();
      set({
        cloudProjects: [],
        cloudLoading: false,
        cloudError: null,
        boxCache: {},
        boxLoading: {},
        boxError: {},
      });
    },
  };
});
