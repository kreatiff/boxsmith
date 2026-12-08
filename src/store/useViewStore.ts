import { create } from 'zustand';
import { applyTheme, storeThemeId, storedThemeId } from '../ui/themes';

/** Viewer-only settings (not part of the design, not undoable, not shared). */
type ViewState = {
  display: 'solid' | 'wire';
  dims: boolean;
  /** Extra dimensions: wall heights, compartment widths, divider height, wall and floor thickness. */
  dimsDetail: boolean;
  section: { axis: 'x' | 'y' | null; pos: number };
  /** Where the lid is drawn: beside the box (print layout) or on it. */
  lidView: 'print' | 'closed';
  /** Hinge opening angle in degrees when `lidView` is closed. */
  lidAngle: number;
  /** Colour theme id (see ui/themes.ts); remembered between visits. */
  themeId: string;
  set: (patch: Partial<Omit<ViewState, 'set'>>) => void;
};

const initialTheme = storedThemeId();
applyTheme(initialTheme);

export const useViewStore = create<ViewState>((set) => ({
  display: 'solid',
  dims: true,
  dimsDetail: false,
  section: { axis: null, pos: 0 },
  lidView: 'closed',
  lidAngle: 0,
  themeId: initialTheme,
  set: (patch) => {
    if (patch.themeId) {
      applyTheme(patch.themeId);
      storeThemeId(patch.themeId);
    }
    set(patch);
  },
}));
