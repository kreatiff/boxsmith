import { CLOUD_ENABLED } from '../../cloud/http';
import { saveMineAsCopy, saveToAccount, setConflictOpen, signInAgain, useSyncStore, type SyncStatus } from '../../cloud/sync';
import { useAuthStore } from '../../store/useAuthStore';
import { useProjectStore } from '../../store/useProjectStore';

type Tone = 'ok' | 'muted' | 'warn' | 'bad';

const TEXT: Record<SyncStatus['kind'], [string, Tone]> = {
  loading: ['Loading…', 'muted'],
  saved: ['Saved', 'ok'],
  pending: ['Saving…', 'muted'],
  saving: ['Saving…', 'muted'],
  offline: ['Offline, changes kept on this device', 'warn'],
  error: ['Couldn’t save · retrying', 'warn'],
  'too-large': ['Too large to save to your account', 'bad'],
  conflict: ['Conflict', 'bad'],
  'signed-out': ['Signed out · changes kept on this device', 'warn'],
  missing: ['No longer in your account', 'bad'],
};

/** The project bar's cloud line: save status on a cloud project, "Save to account" on the local one. */
export function SaveStatus() {
  const status = useSyncStore((s) => s.status);
  const conflict = useSyncStore((s) => s.conflict);
  const offerSave = useSyncStore((s) => s.offerSave);
  const busy = useSyncStore((s) => s.busy);
  const error = useSyncStore((s) => s.error);
  const savedAt = useProjectStore((s) => s.cloud?.savedAt);
  const signedIn = useAuthStore((s) => s.status === 'signed-in');

  if (!CLOUD_ENABLED) return null;
  // The dialogs show their own errors.
  const barError = error && !offerSave && !conflict?.open ? <span className="project-sync-error" role="alert">{error}</span> : null;

  if (!status) {
    if (!signedIn) return null;
    return (
      <div className="project-sync muted">
        <span className="project-sync-state">On this device only</span>
        <button type="button" className="project-sync-action" disabled={busy} onClick={() => void saveToAccount()}>
          {busy ? 'Saving…' : 'Save to account'}
        </button>
        {barError}
      </div>
    );
  }

  const [text, tone] = TEXT[status.kind];
  const title = status.kind === 'saved' && savedAt ? `Saved to your account at ${new Date(savedAt).toLocaleTimeString()}` : undefined;
  return (
    <div className={`project-sync ${tone}`}>
      <span className="project-sync-state" role="status" title={title}>
        {text}
      </span>
      {status.kind === 'conflict' && conflict && !conflict.open && (
        <button type="button" className="project-sync-action" onClick={() => setConflictOpen(true)}>
          Resolve…
        </button>
      )}
      {status.kind === 'signed-out' && !signedIn && (
        <button type="button" className="project-sync-action" onClick={signInAgain}>
          Sign in
        </button>
      )}
      {status.kind === 'missing' && (
        <button type="button" className="project-sync-action" disabled={busy} onClick={() => void saveMineAsCopy()}>
          Save mine as a copy
        </button>
      )}
      {barError}
    </div>
  );
}
