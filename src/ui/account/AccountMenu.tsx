import { useCallback, useEffect, useRef, useState } from 'react';
import { CLOUD_ENABLED } from '../../cloud/auth';
import { downloadAllProjects } from '../../cloud/exportAll';
import { closeSignIn, useSyncStore } from '../../cloud/sync';
import { useAuthStore } from '../../store/useAuthStore';
import { DeleteAccountDialog } from './DeleteAccountDialog';
import { NewPasswordDialog } from './NewPasswordDialog';
import { ProjectsDialog } from './ProjectsDialog';
import { SignInDialog } from './SignInDialog';

function safeAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function AccountMenu() {
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const authError = useAuthStore((s) => s.authError);
  const clearAuthError = useAuthStore((s) => s.clearAuthError);
  const emailEnabled = useAuthStore((s) => s.emailEnabled);
  const signUpEnabled = useAuthStore((s) => s.signUpEnabled);
  const loadCapabilities = useAuthStore((s) => s.loadCapabilities);
  const signOut = useAuthStore((s) => s.signOut);
  const showPassword = emailEnabled || signUpEnabled;
  /** Sign-in asked for by the app (a cloud project's page, or a session that ran out). */
  const signInRequest = useSyncStore((s) => s.signIn);

  const [menuOpen, setMenuOpen] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [recoverDialogOpen, setRecoverDialogOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!user) setMenuOpen(false);
    else void loadCapabilities();
  }, [user, loadCapabilities]);

  useEffect(() => {
    if (status === 'recovering') setRecoverDialogOpen(true);
  }, [status]);

  const closeSignInDialog = useCallback(() => {
    setSignInOpen(false);
    clearAuthError();
    if (useSyncStore.getState().signIn) closeSignIn();
  }, [clearAuthError]);

  if (!CLOUD_ENABLED) return null;

  const recovering = status === 'recovering';
  const avatarUrl = safeAvatarUrl(user?.image);
  const label = (user?.email || user?.name || '?').trim();
  const initial = (label[0] || '?').toUpperCase();

  return (
    <>
      {user ? (
        <div className="account-wrap" ref={wrapRef}>
          <button
            type="button"
            className="ghost account-btn"
            aria-label="Account menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            {avatarUrl ? (
              <img className="account-avatar" src={avatarUrl} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span className="account-initial" aria-hidden>
                {initial}
              </span>
            )}
          </button>
          {menuOpen && (
            <div className="split-menu account-menu" role="menu">
              {user.email && <div className="account-email">{user.email}</div>}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setProjectsOpen(true);
                }}
              >
                My projects
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={exporting}
                onClick={() => {
                  setMenuOpen(false);
                  setActionError(null);
                  setExporting(true);
                  void downloadAllProjects()
                    .catch((e) => setActionError(e instanceof Error ? e.message : 'Could not export projects'))
                    .finally(() => setExporting(false));
                }}
              >
                {exporting ? 'Exporting projects…' : 'Download all projects'}
              </button>
              {showPassword && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setChangePasswordOpen(true);
                  }}
                >
                  Change password
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setActionError(null);
                  void signOut().then((res) => {
                    if (!res.ok && res.code !== 'CANCELLED') setActionError(res.message);
                  });
                }}
              >
                Sign out
              </button>
              <button
                type="button"
                role="menuitem"
                className="chip-menu-danger"
                onClick={() => {
                  setMenuOpen(false);
                  setDeleteOpen(true);
                }}
              >
                Delete account
              </button>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="ghost"
          onMouseEnter={() => void loadCapabilities()}
          onFocus={() => void loadCapabilities()}
          onClick={() => setSignInOpen(true)}
        >
          Sign in
        </button>
      )}

      <SignInDialog
        open={signInOpen || signInRequest !== null || authError !== null}
        message={signInRequest?.message}
        initialError={authError}
        onClose={closeSignInDialog}
      />
      <ProjectsDialog open={projectsOpen} onClose={() => setProjectsOpen(false)} />
      <DeleteAccountDialog open={deleteOpen} onClose={() => setDeleteOpen(false)} />
      {actionError && (
        <div className="auth-error" role="alert">
          <span>{actionError}</span>
          <button type="button" className="auth-link" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      )}
      <NewPasswordDialog
        open={recoverDialogOpen || changePasswordOpen}
        mode={recoverDialogOpen ? 'recover' : 'change'}
        title={recoverDialogOpen ? 'Set a new password' : 'Change password'}
        onClose={() => {
          setRecoverDialogOpen(false);
          setChangePasswordOpen(false);
          if (recovering) {
            useAuthStore.setState((s) => ({ status: s.user ? 'signed-in' : 'signed-out', resetToken: null }));
          }
        }}
      />
    </>
  );
}
