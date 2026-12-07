import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_PARAMS, parseParams, type BoxParams, type WallHeight, type WallId } from '../model/schema';
import type { BuildResult } from '../geometry/assemble';
import { geometryWorker } from '../worker/client';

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
