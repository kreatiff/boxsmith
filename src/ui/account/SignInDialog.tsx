import { useEffect, useState, type FormEvent } from 'react';
import { useAuthStore } from '../../store/useAuthStore';
import { TurnstileWidget } from './TurnstileWidget';

type View = 'signin' | 'signup' | 'reset';

const hasStrongPassword = (p: string) => p.length >= 10 && /[A-Za-z]/.test(p) && /\d/.test(p);

/** `message`: why the user is asked to sign in (e.g. to open a cloud project), shown above the form. */
export function SignInDialog({
  open,
  onClose,
  message,
  initialError,
}: {
  open: boolean;
  onClose: () => void;
  message?: string;
  initialError?: string | null;
}) {
  const status = useAuthStore((s) => s.status);
  const capabilitiesLoaded = useAuthStore((s) => s.capabilitiesLoaded);
  const googleEnabled = useAuthStore((s) => s.googleEnabled);
  const emailEnabled = useAuthStore((s) => s.emailEnabled);
  const signUpEnabled = useAuthStore((s) => s.signUpEnabled);
  const turnstileSiteKey = useAuthStore((s) => s.turnstileSiteKey);
  const loadCapabilities = useAuthStore((s) => s.loadCapabilities);
  const signInWithGoogle = useAuthStore((s) => s.signInWithGoogle);
  const signInWithPassword = useAuthStore((s) => s.signInWithPassword);
  const sendMagicLink = useAuthStore((s) => s.sendMagicLink);
  const signUp = useAuthStore((s) => s.signUp);
  const resendConfirmation = useAuthStore((s) => s.resendConfirmation);
  const sendPasswordReset = useAuthStore((s) => s.sendPasswordReset);

  const [view, setView] = useState<View>('signin');
  const [magicLink, setMagicLink] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setView('signin');
      setMagicLink(false);
      setPassword('');
      setConfirm('');
      setBusy(false);
      setError(null);
      setNeedsConfirmation(false);
      setNotice(null);
      setCaptchaToken(null);
      return;
    }
    if (initialError) setError(initialError);
    void loadCapabilities();
    if (status === 'signed-in') onClose();
  }, [open, status, onClose, loadCapabilities, initialError]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const switchView = (next: View, nextMagic = false) => {
    setView(next);
    setMagicLink(nextMagic);
    setError(null);
    setNeedsConfirmation(false);
    setNotice(null);
    setCaptchaToken(null);
    setResetKey((k) => k + 1);
  };

  const needsCaptcha = Boolean(turnstileSiteKey);
  const captchaBlocked = needsCaptcha && !captchaToken;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNeedsConfirmation(false);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Enter your email address');
      return;
    }

    if (view === 'signup') {
      if (!hasStrongPassword(password)) {
        setError('Use at least 10 characters with both letters and numbers');
        return;
      }
      if (password !== confirm) {
        setError('Passwords do not match');
        return;
      }
    }

    setBusy(true);
    try {
      const token = captchaToken ?? undefined;
      if (view === 'signin' && magicLink) {
        const res = await sendMagicLink(trimmedEmail, token);
        if (res.ok) setNotice('Check your email for your sign-in link.');
        else setError(res.message);
      } else if (view === 'signin') {
        const res = await signInWithPassword(trimmedEmail, password, token);
        if (res.ok) {
          onClose();
        } else {
          setError(res.message);
          setNeedsConfirmation(Boolean(res.needsConfirmation));
        }
      } else if (view === 'signup') {
        const res = await signUp(trimmedEmail, password, token);
        if (res.ok) {
          if (useAuthStore.getState().status === 'signed-in') onClose();
          else setNotice('Check your email to confirm your account.');
        } else {
          setError(res.message);
        }
      } else {
        const res = await sendPasswordReset(trimmedEmail, token);
        if (res.ok) setNotice('Check your email for a password reset link.');
        else setError(res.message);
      }
    } finally {
      setBusy(false);
      setResetKey((k) => k + 1);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setBusy(true);
    const res = await signInWithGoogle();
    if (!res.ok) {
      setError(res.message);
      setBusy(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await resendConfirmation(email.trim(), captchaToken ?? undefined);
      if (res.ok) {
        setNeedsConfirmation(false);
        setNotice('Confirmation email sent. Check your inbox.');
      } else {
        setError(res.message);
      }
    } finally {
      setBusy(false);
      setResetKey((k) => k + 1);
    }
  };

  const title =
    view === 'signup' ? 'Create account' : view === 'reset' ? 'Reset password' : 'Sign in to Boxsmith';

  return (
    <div
      className="auth-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-dialog-title">
        <div className="auth-head">
          <h2 id="auth-dialog-title">{title}</h2>
          <button type="button" className="auth-close" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>

        {message && !notice && <p className="auth-message">{message}</p>}

        {notice ? (
          <div className="auth-success">
            <p>{notice}</p>
            <div className="auth-links">
              <button type="button" className="ghost" onClick={() => switchView('signin')}>
                Back to sign in
              </button>
              <button type="button" className="primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : !capabilitiesLoaded ? (
          <>
            {error && (
              <div className="auth-error" role="alert">
                <span>{error}</span>
              </div>
            )}
            <p className="auth-hint">Loading sign-in options…</p>
          </>
        ) : (
          <>
            {(() => {
              const googleOnly = view === 'signin' && googleEnabled && !emailEnabled && !signUpEnabled;
              return (
                <>
                  {view === 'signin' && googleEnabled && (
                    <>
                      <button type="button" className="auth-google" disabled={busy} onClick={handleGoogle}>
                        <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden>
                          <path
                            fill="#4285F4"
                            d="M17.64 9.2c0-.63-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.71v2.26h2.92a8.78 8.78 0 0 0 2.68-6.61Z"
                          />
                          <path
                            fill="#34A853"
                            d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.83.86-3.04.86-2.34 0-4.33-1.58-5.04-3.71H.96v2.33A9 9 0 0 0 9 18Z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M3.96 10.71A5.41 5.41 0 0 1 3.68 9c0-.59.1-1.17.28-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.82.96 4.04l3-2.33Z"
                          />
                          <path
                            fill="#EA4335"
                            d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3 2.33C4.67 5.16 6.66 3.58 9 3.58Z"
                          />
                        </svg>
                        Continue with Google
                      </button>
                      {!googleOnly && (
                        <div className="auth-divider">
                          <span>or</span>
                        </div>
                      )}
                    </>
                  )}

                  {googleOnly ? (
                    error && (
                      <div className="auth-error" role="alert">
                        <span>{error}</span>
                      </div>
                    )
                  ) : (
                    <>
                      <form className="auth-form" onSubmit={onSubmit}>
                        <label className="auth-field">
                          <span>Email</span>
                          <input
                            type="email"
                            autoComplete="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            disabled={busy}
                          />
                        </label>

                        {((view === 'signin' && !magicLink) || view === 'signup') && (
                          <label className="auth-field">
                            <span>Password</span>
                            <input
                              type="password"
                              autoComplete={view === 'signup' ? 'new-password' : 'current-password'}
                              required
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              disabled={busy}
                            />
                          </label>
                        )}

                        {view === 'signup' && (
                          <>
                            <p className={`auth-hint${password.length > 0 && hasStrongPassword(password) ? ' ok' : ''}`}>
                              At least 10 characters, with both letters and numbers.
                            </p>
                            <label className="auth-field">
                              <span>Confirm password</span>
                              <input
                                type="password"
                                autoComplete="new-password"
                                required
                                value={confirm}
                                onChange={(e) => setConfirm(e.target.value)}
                                disabled={busy}
                              />
                            </label>
                          </>
                        )}

                        <TurnstileWidget action={view} resetKey={resetKey} onToken={setCaptchaToken} />

                        {error && (
                          <div className="auth-error" role="alert">
                            <span>{error}</span>
                            {needsConfirmation && emailEnabled && (
                              <button type="button" className="auth-link" disabled={busy || captchaBlocked} onClick={handleResend}>
                                Resend confirmation email
                              </button>
                            )}
                          </div>
                        )}

                        <button type="submit" className="primary auth-submit" disabled={busy || captchaBlocked}>
                          {view === 'signup'
                            ? 'Create account'
                            : view === 'reset'
                              ? 'Send reset link'
                              : magicLink
                                ? 'Send sign-in link'
                                : 'Sign in'}
                        </button>
                      </form>

                      <div className="auth-links">
                        {view === 'signin' && (
                          <>
                            {/* Without email, only the way back to the password form stays. */}
                            {(emailEnabled || magicLink) && (
                              <button type="button" className="auth-link" onClick={() => switchView('signin', !magicLink)}>
                                {magicLink ? 'Use password instead' : 'Email me a sign-in link instead'}
                              </button>
                            )}
                            {emailEnabled && (
                              <button type="button" className="auth-link" onClick={() => switchView('reset')}>
                                Forgot password?
                              </button>
                            )}
                            {signUpEnabled && (
                              <button type="button" className="auth-link" onClick={() => switchView('signup')}>
                                Create account
                              </button>
                            )}
                          </>
                        )}
                        {view === 'signin' && !signUpEnabled && !googleEnabled && (
                          <p className="auth-hint">New email sign-ups are temporarily unavailable while email delivery is unconfigured.</p>
                        )}
                        {view === 'signup' && (
                          <button type="button" className="auth-link" onClick={() => switchView('signin')}>
                            Already have an account? Sign in
                          </button>
                        )}
                        {view === 'reset' && (
                          <button type="button" className="auth-link" onClick={() => switchView('signin')}>
                            Back to sign in
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </>
              );
            })()}
          </>
        )}
      </div>
    </div>
  );
}
