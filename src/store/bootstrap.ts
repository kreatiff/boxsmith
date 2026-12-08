// Decides what the app opens with. Imported once from main.tsx, before the first render. Exports nothing on purpose:
// importing this module runs the start-up code below.
import { CLOUD_ENABLED, shouldInitAtStartup } from '../cloud/auth';
import { startCloudSync } from '../cloud/sync';
import { startHistoryRecorder } from '../history/recorder';
import { projectFromHash } from '../model/urlState';
import { currentRoute, navigate } from '../router';
import { PROJECT_BACKUP_KEY, PROJECT_BACKUP_LOCAL_ID_KEY } from './storageKeys';
import { useAuthStore } from './useAuthStore';
import { useProjectStore } from './useProjectStore';

if (typeof location !== 'undefined') {
  // `/p/…` and `/s/…` paths that are not projects (or cloud projects while cloud saving is off) are the local project.
  const route = currentRoute();
  if ((route.kind === 'local' && /^\/[ps]\//.test(location.pathname)) || (route.kind === 'cloud' && !CLOUD_ENABLED)) {
    history.replaceState(null, '', `/${location.search}${location.hash}`);
  }
}

const shared = typeof location !== 'undefined' ? projectFromHash(location.hash) : null;
if (shared) {
  // A share link always opens into the local project, even when it was opened at a cloud project's address.
  if (currentRoute().kind === 'cloud') navigate(`/${location.search}${location.hash}`, { replace: true });
  const { project, localId, openedFromLink } = useProjectStore.getState();
  // A share link replaces the local project, as before; keep that project so it can be restored. When it is itself
  // an unedited link, the backup already holds what the user had before following links: keep that one instead.
  if (!openedFromLink) {
    try {
      localStorage.setItem(PROJECT_BACKUP_KEY, JSON.stringify(project));
      if (localId) localStorage.setItem(PROJECT_BACKUP_LOCAL_ID_KEY, localId);
      else localStorage.removeItem(PROJECT_BACKUP_LOCAL_ID_KEY);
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

// Also true at `/p/<id>`, which needs to know who is signed in.
if (shouldInitAtStartup()) {
  void useAuthStore.getState().init();
}

if (CLOUD_ENABLED && typeof window !== 'undefined') startCloudSync();
startHistoryRecorder();
