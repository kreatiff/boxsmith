import { retryLoad, useSyncStore } from '../../cloud/sync';
import { navigate } from '../../router';

/**
 * Covers the editor while a cloud project with no copy on this device loads, so nothing can be edited (and saved)
 * before the real project is there.
 */
export function ProjectGate() {
  const gate = useSyncStore((s) => s.gate);
  if (!gate) return null;
  return (
    <div className="auth-backdrop project-gate">
      <div className="auth-dialog" role={gate.kind === 'failed' ? 'alert' : 'status'} aria-live="polite">
        <p className="sync-text">{gate.kind === 'loading' ? 'Loading project…' : gate.message}</p>
        <div className="sync-actions">
          <button type="button" className="ghost" onClick={() => navigate('/')}>
            Open the local project
          </button>
          {gate.kind === 'failed' && gate.retry && (
            <button type="button" className="primary" onClick={retryLoad}>
              Try again
            </button>
          )}
          {gate.kind === 'failed' && !gate.retry && (
            <button type="button" className="primary" onClick={() => location.reload()}>
              Reload
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
