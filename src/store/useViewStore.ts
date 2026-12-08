import { create } from 'zustand';
import type { BuildResult } from '../geometry/assemble';
import type { BoxVersion } from '../history/rules';
import type { BoxParams } from '../model/schema';
import { applyTheme, storeThemeId, storedThemeId } from '../ui/themes';

export type VersionPreview = {
  version: BoxVersion;
  params: BoxParams;
  result: BuildResult | null;
  building: boolean;
  error: string | null;
};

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
  historyOpen: boolean;
  preview: VersionPreview | null;
  set: (patch: Partial<Omit<ViewState, 'set' | 'setHistoryOpen' | 'setPreview'>>) => void;
  setHistoryOpen: (open: boolean) => void;
  setPreview: (preview: VersionPreview | null) => void;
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
  historyOpen: false,
  preview: null,
  set: (patch) => {
    if (patch.themeId) {
      applyTheme(patch.themeId);
      storeThemeId(patch.themeId);
    }
    set(patch);
  },
  setHistoryOpen: (historyOpen) => set((s) => ({ historyOpen, preview: historyOpen ? s.preview : null })),
  setPreview: (preview) => set({ preview }),
}));
