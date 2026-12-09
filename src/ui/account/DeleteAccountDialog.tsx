import { useEffect, useState, type FormEvent } from 'react';
import { downloadAllProjects } from '../../cloud/exportAll';
import { useAuthStore } from '../../store/useAuthStore';

export function DeleteAccountDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const userEmail = useAuthStore((s) => s.user?.email ?? null);
  const showPassword = useAuthStore((s) => s.emailEnabled || s.signUpEnabled);
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setConfirmed(false);
      setBusy(false);
      setExporting(false);
      setExportNote(null);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const handleDownloadAll = async () => {
    setExporting(true);
    setError(null);
    setExportNote(null);
    try {
      const { count } = await downloadAllProjects();
      setExportNote(count === 0 ? 'You have no cloud projects to download.' : `Downloaded ${count} project${count === 1 ? '' : 's'} (.zip).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not download your projects');
    } finally {
      setExporting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    setError(null);
    const res = await useAuthStore.getState().deleteAccount(password || undefined);
    setBusy(false);
    if (!res.ok) {
      if (!showPassword && (res.code === 'SESSION_EXPIRED' || res.code === 'FRESH_SESSION_REQUIRED')) {
        setError('For security, please sign out and sign back in with Google before deleting your account.');
      } else {
        setError(res.message);
      }
      return;
    }
    onClose();
  };

  return (
    <div
      className="auth-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-account-title">
        <div className="auth-head">
          <h2 id="delete-account-title">Delete account</h2>
          <button type="button" className="auth-close" aria-label="Close" disabled={busy} onClick={onClose}>
            ×
          </button>
        </div>

        <p className="auth-warning-copy">
          This permanently deletes {userEmail ? <strong>{userEmail}</strong> : 'your account'} and all cloud-saved
          projects. Any shared project links will stop working immediately.
        </p>

        <button type="button" className="ghost auth-export-btn" disabled={busy || exporting} onClick={() => void handleDownloadAll()}>
          {exporting ? 'Preparing zip…' : 'Download all my projects (.zip)'}
        </button>

        {exportNote && (
          <p className="auth-hint ok" role="status">
            {exportNote}
          </p>
        )}

        <form className="auth-form" onSubmit={handleSubmit}>
          {showPassword && (
            <label className="auth-field">
              <span>Password (if you use one)</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                disabled={busy}
              />
            </label>
          )}

          <label className="auth-check">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} disabled={busy} />
            <span>I understand this permanently deletes my account and all cloud projects.</span>
          </label>

          {error && (
            <div className="auth-error" role="alert">
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="auth-submit auth-danger" disabled={!confirmed || busy}>
            {busy ? 'Deleting…' : 'Delete account'}
          </button>
        </form>
      </div>
    </div>
  );
}
