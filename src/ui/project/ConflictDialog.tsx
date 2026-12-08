import { useEffect } from 'react';
import { keepMine, loadOtherVersion, saveMineAsCopy, setConflictOpen, useSyncStore } from '../../cloud/sync';
import { useProjectStore } from '../../store/useProjectStore';

/** Both this device's copy and the cloud changed: the user picks which version wins. */
export function ConflictDialog() {
  const conflict = useSyncStore((s) => s.conflict);
  const busy = useSyncStore((s) => s.busy);
  const error = useSyncStore((s) => s.error);
  const name = useProjectStore((s) => s.project.name);
  const open = conflict?.open === true;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConflictOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  return (
    <div className="auth-backdrop">
      <div className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="conflict-title" aria-describedby="conflict-text">
        <div className="auth-head">
          <h2 id="conflict-title">Changed somewhere else</h2>
          <button type="button" className="auth-close" aria-label="Decide later" title="Decide later" onClick={() => setConflictOpen(false)}>
            ×
          </button>
        </div>
        <p id="conflict-text" className="sync-text">
          ‘{name}’ was saved from another tab or device while this one had changes that were not saved yet. Which version
          do you want?
        </p>
        <div className="sync-choices">
          <button type="button" className="sync-choice main" disabled={busy} onClick={() => void keepMine()}>
            <b>Keep mine</b>
            <span>Save this version over the other one</span>
          </button>
          <button type="button" className="sync-choice" disabled={busy} onClick={() => void loadOtherVersion()}>
            <b>Load the other version</b>
            <span>The changes made here are dropped</span>
          </button>
          <button type="button" className="sync-choice" disabled={busy} onClick={() => void saveMineAsCopy()}>
            <b>Save mine as a copy</b>
            <span>Both versions stay in your account</span>
          </button>
        </div>
        {error && (
          <div className="auth-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
