import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_PARAMS, parseParams, type BoxParams, type WallHeight, type WallId } from '../model/schema';
import type { BuildResult } from '../geometry/assemble';
import { geometryWorker } from '../worker/client';
import { paramsFromHash } from '../model/urlState';

type BuildState =
  | { status: 'idle' | 'building'; result: BuildResult | null; error: null }
  | { status: 'error'; result: BuildResult | null; error: string };

type Store = {
  params: BoxParams;
  build: BuildState;
  /** True while the user is dragging a slider — rebuilds use coarser corner tessellation. */
  interacting: boolean;
  set: <K extends keyof BoxParams>(key: K, value: BoxParams[K]) => void;
  setWall: (id: WallId, value: WallHeight) => void;
  setAllHeights: (height: number) => void;
  setWalls: (walls: BoxParams['walls'], transition?: BoxParams['cornerTransition']) => void;
  setDividers: (patch: Partial<BoxParams['dividers']>) => void;
  setInteracting: (v: boolean) => void;
  /** Replace all params (presets, file load, share link) as one undoable step. */
  load: (p: BoxParams) => void;
  undo: () => void;
  redo: () => void;
  history: { past: BoxParams[]; future: BoxParams[] };
  reset: () => void;
};

export const useBoxStore = create<Store>()(
  persist(
    (set, get) => ({
      params: DEFAULT_PARAMS,
      build: { status: 'idle', result: null, error: null },
      interacting: false,
      set: (key, value) => set({ params: { ...get().params, [key]: value } }),
      setWall: (id, value) => set({ params: { ...get().params, walls: { ...get().params.walls, [id]: value } } }),
      setAllHeights: (height) =>
        set({
          params: {
            ...get().params,
            walls: {
              front: { mode: 'flat', height },
              right: { mode: 'flat', height },
              back: { mode: 'flat', height },
              left: { mode: 'flat', height },
            },
          },
        }),
      setWalls: (walls, transition) =>
        set({ params: { ...get().params, walls, cornerTransition: transition ?? get().params.cornerTransition } }),
      setDividers: (patch) => set({ params: { ...get().params, dividers: { ...get().params.dividers, ...patch } } }),
      setInteracting: (interacting) => set({ interacting }),
      history: { past: [], future: [] },
      load: (p) => set({ params: p }),
      undo: () => {
        const { history, params } = get();
        const prev = history.past[history.past.length - 1];
        if (!prev) return;
        skipHistory = true;
        lastEdit = 0;
        set({ params: prev, history: { past: history.past.slice(0, -1), future: [params, ...history.future] } });
      },
      redo: () => {
        const { history, params } = get();
        const next = history.future[0];
        if (!next) return;
        skipHistory = true;
        lastEdit = 0;
        set({ params: next, history: { past: [...history.past, params], future: history.future.slice(1) } });
      },
      reset: () => set({ params: DEFAULT_PARAMS }),
    }),
    {
      name: 'box-designer:v1',
      partialize: (s) => ({ params: s.params }),
      merge: (persisted, current) => ({
        ...current,
        params: parseParams((persisted as { params?: unknown } | undefined)?.params),
      }),
    },
  ),
);

// ---- Undo history: edits within 600 ms of each other (slider drags, typing) collapse into one step ----
let skipHistory = false;
let lastEdit = 0;
const HISTORY_LIMIT = 100;

useBoxStore.subscribe((s, prev) => {
  if (s.params === prev.params) return;
  if (skipHistory) {
    skipHistory = false;
    return;
  }
  const now = Date.now();
  const coalesce = now - lastEdit < 600 && s.history.past.length > 0;
  lastEdit = now;
  if (coalesce && s.history.future.length === 0) return;
  useBoxStore.setState({
    history: { past: [...s.history.past, prev.params].slice(-HISTORY_LIMIT), future: [] },
  });
});

// ---- Rebuild loop: debounce param changes, drop stale results ----
let requestId = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function scheduleBuild() {
  clearTimeout(timer);
  timer = setTimeout(runBuild, 40);
}

async function runBuild() {
  const id = ++requestId;
  const { params, interacting, build } = useBoxStore.getState();
  useBoxStore.setState({ build: { ...build, status: 'building', error: null } as BuildState });
  try {
    const result = await geometryWorker().build(params, interacting ? 'preview' : 'full');
    if (id !== requestId) return;
    useBoxStore.setState({ build: { status: 'idle', result, error: null } });
  } catch (e) {
    if (id !== requestId) return;
    const prev = useBoxStore.getState().build.result;
    useBoxStore.setState({ build: { status: 'error', result: prev, error: e instanceof Error ? e.message : String(e) } });
  }
}

useBoxStore.subscribe((s, prev) => {
  if (s.params !== prev.params || s.interacting !== prev.interacting) scheduleBuild();
});
scheduleBuild();

// Once the design changes (or the share link has been loaded) the `#p=` hash is stale; drop it so a reload keeps the autosave.
useBoxStore.subscribe((s, prev) => {
  if (s.params !== prev.params && typeof location !== 'undefined' && /[#&]p=/.test(location.hash)) {
    history.replaceState(null, '', location.pathname + location.search);
  }
});

// A share link in the URL wins over the autosaved design.
{
  const shared = typeof location !== 'undefined' ? paramsFromHash(location.hash) : null;
  if (shared) useBoxStore.setState({ params: shared });
}
