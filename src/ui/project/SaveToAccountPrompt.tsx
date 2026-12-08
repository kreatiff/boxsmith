import { notNow, saveToAccount, useSyncStore } from '../../cloud/sync';
import { useProjectStore } from '../../store/useProjectStore';

/** After signing in with work in the local project: offer to move it into the account. */
export function SaveToAccountPrompt() {
  const open = useSyncStore((s) => s.offerSave);
  const busy = useSyncStore((s) => s.busy);
  const error = useSyncStore((s) => s.error);
  const name = useProjectStore((s) => s.project.name);

  if (!open) return null;

  return (
    <div
      className="auth-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) notNow();
      }}
    >
      <div className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="save-prompt-title">
        <div className="auth-head">
          <h2 id="save-prompt-title">Save ‘{name}’ to your account?</h2>
        </div>
        <p className="sync-text">
          It is then saved as you work, and you can open it wherever you sign in. This device starts a new project.
        </p>
        {error && (
          <div className="auth-error" role="alert">
            {error}
          </div>
        )}
        <div className="sync-actions">
          <button type="button" className="ghost" disabled={busy} onClick={notNow}>
            Not now
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void saveToAccount()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
