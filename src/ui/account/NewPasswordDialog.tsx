import { useEffect, useState, type FormEvent } from 'react';
import { useAuthStore } from '../../store/useAuthStore';

const hasStrongPassword = (p: string) => p.length >= 10 && /[A-Za-z]/.test(p) && /\d/.test(p);

export function NewPasswordDialog({
  open,
  mode,
  title,
  onClose,
}: {
  open: boolean;
  mode: 'recover' | 'change';
  title: string;
  onClose: () => void;
}) {
  const resetPasswordWithToken = useAuthStore((s) => s.resetPasswordWithToken);
  const changePassword = useAuthStore((s) => s.changePassword);

  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!open) {
      setCurrentPassword('');
      setPassword('');
      setConfirm('');
      setError(null);
      setSaved(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'change' && !currentPassword) {
      setError('Enter your current password');
      return;
    }
    if (!hasStrongPassword(password)) {
      setError('Use at least 10 characters with both letters and numbers');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match');
      return;
    }
    setBusy(true);
    try {
      const res =
        mode === 'recover'
          ? await resetPasswordWithToken(password)
          : await changePassword(currentPassword, password);
      if (res.ok) setSaved(true);
      else setError(res.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="auth-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="new-password-title">
        <div className="auth-head">
          <h2 id="new-password-title">{title}</h2>
          <button type="button" className="auth-close" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>

        {saved ? (
          <div className="auth-success">
            <p>Your password has been updated.</p>
            <div className="auth-links">
              <button type="button" className="primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <form className="auth-form" onSubmit={onSubmit}>
            {mode === 'change' && (
              <label className="auth-field">
                <span>Current password</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  disabled={busy}
                />
              </label>
            )}
            <label className="auth-field">
              <span>New password</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
            </label>
            <p className={`auth-hint${password.length > 0 && hasStrongPassword(password) ? ' ok' : ''}`}>
              At least 10 characters, with both letters and numbers.
            </p>
            <label className="auth-field">
              <span>Confirm new password</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                disabled={busy}
              />
            </label>
            {error && (
              <div className="auth-error" role="alert">
                <span>{error}</span>
              </div>
            )}
            <button type="submit" className="primary auth-submit" disabled={busy}>
              Save password
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
