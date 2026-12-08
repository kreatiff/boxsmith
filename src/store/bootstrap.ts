// Decides what the app opens with. Imported once from main.tsx, before the first render.
import { projectFromHash } from '../model/urlState';
import { useProjectStore } from './useProjectStore';

/** The local project a share link replaced, so it can be restored. */
export const BACKUP_KEY = 'boxsmith:project:previous';

const shared = typeof location !== 'undefined' ? projectFromHash(location.hash) : null;
if (shared) {
  // A share link replaces the local project, as before. Keep the old one so it can be restored.
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify(useProjectStore.getState().project));
  } catch {
    // Storage full or blocked: still open the link, as the app did before projects had a backup.
  }
  useProjectStore.getState().openProject(shared);
  // The link has been used; drop it so a reload keeps the autosave instead of opening the link again.
  history.replaceState(null, '', location.pathname + location.search);
}
