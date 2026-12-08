import { useState } from 'react';
import { copyVersionAsNewBox, exitPreview, formatTimeShort, restoreVersion } from '../../history/recorder';
import { useViewStore } from '../../store/useViewStore';

export function VersionBanner() {
  const preview = useViewStore((s) => s.preview);
  const [busy, setBusy] = useState(false);

  if (!preview) return null;

  const { version, building, error } = preview;
  const time = formatTimeShort(version.createdAt);
  const heading = version.label
    ? `Viewing “${version.label}” from ${time || 'saved version'}`
    : `Viewing the version from ${time || 'saved snapshot'}`;

  const handleRestore = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await restoreVersion(version);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="version-banner" role="status">
      <div className="version-banner-text">
        <span>{heading}</span>
        {building && <span className="version-banner-meta">Building preview…</span>}
        {error && <span className="version-banner-error">⚠ {error}</span>}
      </div>
      <div className="version-banner-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void handleRestore()}>
          {busy ? 'Restoring…' : 'Restore'}
        </button>
        <button type="button" className="ghost" disabled={busy} onClick={() => copyVersionAsNewBox(version)}>
          Copy as new box
        </button>
        <button type="button" className="ghost" disabled={busy} onClick={exitPreview}>
          Back to current
        </button>
      </div>
    </div>
  );
}
