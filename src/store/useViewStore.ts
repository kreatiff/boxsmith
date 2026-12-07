import { create } from 'zustand';

/** Viewer-only settings (not part of the design, not undoable, not shared). */
type ViewState = {
  display: 'solid' | 'wire';
  dims: boolean;
  section: { axis: 'x' | 'y' | null; pos: number };
  /** Where the lid is drawn: beside the box (print layout) or on it. */
  lidView: 'print' | 'closed';
  /** Hinge opening angle in degrees when `lidView` is closed. */
  lidAngle: number;
  set: (patch: Partial<Omit<ViewState, 'set'>>) => void;
};

export const useViewStore = create<ViewState>((set) => ({
  display: 'solid',
  dims: true,
  section: { axis: null, pos: 0 },
  lidView: 'closed',
  lidAngle: 0,
  set: (patch) => set(patch),
}));
