import { create } from 'zustand';

/** Viewer-only settings (not part of the design, not undoable, not shared). */
type ViewState = {
  display: 'solid' | 'wire';
  dims: boolean;
  section: { axis: 'x' | 'y' | null; pos: number };
  set: (patch: Partial<Omit<ViewState, 'set'>>) => void;
};

export const useViewStore = create<ViewState>((set) => ({
  display: 'solid',
  dims: true,
  section: { axis: null, pos: 0 },
  set: (patch) => set(patch),
}));
