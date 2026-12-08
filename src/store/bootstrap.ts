// Decides what the app opens with. Imported once from main.tsx, before the first render. Exports nothing on purpose:
// importing this module runs the start-up code below.
import { shouldInitAtStartup } from '../cloud/supabase';
import { projectFromHash } from '../model/urlState';
import { PROJECT_BACKUP_KEY } from './storageKeys';
import { useAuthStore } from './useAuthStore';
import { useProjectStore } from './useProjectStore';

const shared = typeof location !== 'undefined' ? projectFromHash(location.hash) : null;
if (shared) {
  const { project, openedFromLink } = useProjectStore.getState();
  // A share link replaces the local project, as before; keep that project so it can be restored. When it is itself
  // an unedited link, the backup already holds what the user had before following links: keep that one instead.
  if (!openedFromLink) {
    try {
      localStorage.setItem(PROJECT_BACKUP_KEY, JSON.stringify(project));
    } catch (e) {
      // Storage full or blocked: still open the link, as the app did before projects had a backup.
      console.warn('Boxsmith: could not back up the local project', e);
    }
  }
  useProjectStore.getState().openProject(shared);
  useProjectStore.setState({ openedFromLink: true });
  // The link has been used; drop it so a reload keeps the autosave instead of opening the link again.
  history.replaceState(null, '', location.pathname + location.search);
}

if (shouldInitAtStartup()) {
  void useAuthStore.getState().init();
}
