import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSyncStore } from '../../cloud/sync';
import { describeChanges, formatChangeSummary } from '../../history/describe';
import {
  deleteVersion,
  formatTimeShort,
  previewVersion,
  refreshHistory,
  renameVersion,
  saveNamedVersion,
  useHistoryStore,
} from '../../history/recorder';
import { VERSION_LABEL_MAX, type BoxVersion } from '../../history/rules';
import { currentVersionProjectKey, useProjectStore } from '../../store/useProjectStore';
import { useViewStore } from '../../store/useViewStore';

function dayGroupLabel(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'Older';
  const d = new Date(ts);
  const now = new Date();
  const startOf = (dt: Date) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function versionTitle(v: BoxVersion): string {
  if (v.label) return v.label;
  if (v.kind === 'restore') return 'Before restore';
  return 'Auto-saved';
}

export function HistoryPanel() {
  const historyOpen = useViewStore((s) => s.historyOpen);
  const setHistoryOpen = useViewStore((s) => s.setHistoryOpen);
  const preview = useViewStore((s) => s.preview);
  const shared = useSyncStore((s) => s.shared);
  const project = useProjectStore((s) => s.project);
  const activeId = useProjectStore((s) => s.activeId);
  const cloudId = useProjectStore((s) => s.cloud?.id ?? null);
  const localId = useProjectStore((s) => s.localId);

  const versions = useHistoryStore((s) => s.versions);
  const loading = useHistoryStore((s) => s.loading);
  const loadError = useHistoryStore((s) => s.error);

  const [savingOpen, setSavingOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const saveInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const projectKey = currentVersionProjectKey();
  const activeBox = project.boxes.find((b) => b.id === activeId);

  useEffect(() => {
    if (!historyOpen || shared !== null) return;
    setActionError(null);
    void refreshHistory();
  }, [historyOpen, shared, projectKey, activeId, cloudId, localId]);

  useEffect(() => {
    if (savingOpen) {
      saveInputRef.current?.focus();
    }
  }, [savingOpen]);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  const groups = useMemo(() => {
    const rows = versions.map((v, idx) => {
      const older = versions[idx + 1];
      const summary = older
        ? formatChangeSummary(describeChanges(older.params, v.params), 3) || 'No parameter changes'
        : 'Initial snapshot';
      return { v, summary, day: dayGroupLabel(v.createdAt) };
    });

    const out: { day: string; items: { v: BoxVersion; summary: string }[] }[] = [];
    for (const row of rows) {
      const last = out[out.length - 1];
      if (!last || last.day !== row.day) out.push({ day: row.day, items: [{ v: row.v, summary: row.summary }] });
      else last.items.push({ v: row.v, summary: row.summary });
    }
    return out;
  }, [versions]);

  if (!historyOpen || shared !== null) return null;

  const handleSaveNamed = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setActionError(null);
    try {
      await saveNamedVersion(saveName);
      setSaveName('');
      setSavingOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not save version');
    } finally {
      setSaving(false);
    }
  };

  const commitRename = async (id: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    setBusyId(id);
    setActionError(null);
    try {
      await renameVersion(id, trimmed);
      setRenamingId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not rename version');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (v: BoxVersion) => {
    setBusyId(v.id);
    setActionError(null);
    try {
      await deleteVersion(v.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete version');
    } finally {
      setBusyId(null);
    }
  };

  const errorText = actionError || loadError;

  return (
    <aside className="history-panel" aria-label="Box version history">
      <div className="history-head">
        <div className="history-title-wrap">
          <h3>History</h3>
          {activeBox && <span className="history-box-name">{activeBox.name}</span>}
        </div>
        <div className="history-head-actions">
          <button
            type="button"
            className="primary history-save-btn"
            onClick={() => {
              setSavingOpen((o) => !o);
              setActionError(null);
            }}
          >
            Save version…
          </button>
          <button type="button" className="auth-close" aria-label="Close history" onClick={() => setHistoryOpen(false)}>
            ×
          </button>
        </div>
      </div>

      {savingOpen && (
        <form className="history-save-form" onSubmit={(e) => void handleSaveNamed(e)}>
          <input
            ref={saveInputRef}
            type="text"
            aria-label="Version name"
            placeholder="Version name"
            maxLength={VERSION_LABEL_MAX}
            value={saveName}
            disabled={saving}
            onChange={(e) => setSaveName(e.target.value)}
          />
          <button type="submit" className="primary" disabled={saving || !saveName.trim()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            className="ghost"
            disabled={saving}
            onClick={() => {
              setSavingOpen(false);
              setSaveName('');
            }}
          >
            Cancel
          </button>
        </form>
      )}

      {errorText && (
        <div className="auth-error" role="alert">
          <span>{errorText}</span>
        </div>
      )}

      <div className="history-list">
        {loading && versions.length === 0 && <p className="history-empty">Loading history…</p>}
        {!loading && versions.length === 0 && (
          <p className="history-empty">No versions yet. Edits auto-save periodically, or click “Save version…”.</p>
        )}
        {groups.map((g) => (
          <div key={g.day} className="history-day">
            <div className="history-day-label">{g.day}</div>
            {g.items.map(({ v, summary }) => {
              const isSelected = preview?.version.id === v.id;
              const isRenaming = renamingId === v.id;
              const busy = busyId === v.id;
              return (
                <div key={v.id} className={`history-item${isSelected ? ' active' : ''}`}>
                  {isRenaming ? (
                    <form
                      className="history-rename-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void commitRename(v.id);
                      }}
                    >
                      <input
                        ref={renameInputRef}
                        type="text"
                        aria-label="Rename version"
                        maxLength={VERSION_LABEL_MAX}
                        value={renameDraft}
                        disabled={busy}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            setRenamingId(null);
                          }
                        }}
                      />
                      <button type="submit" className="ghost" disabled={busy || !renameDraft.trim()}>
                        Save
                      </button>
                      <button type="button" className="ghost" disabled={busy} onClick={() => setRenamingId(null)}>
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <>
                      <button type="button" className="history-item-main" onClick={() => void previewVersion(v)}>
                        <div className="history-item-head">
                          <span className="history-item-title">{versionTitle(v)}</span>
                          <span className="history-item-time">{formatTimeShort(v.createdAt)}</span>
                        </div>
                        <div className="history-summary">{summary}</div>
                      </button>
                      <div className="history-item-actions">
                        {v.kind === 'named' && (
                          <button
                            type="button"
                            className="ghost"
                            disabled={busy}
                            onClick={() => {
                              setRenamingId(v.id);
                              setRenameDraft(v.label ?? '');
                            }}
                          >
                            Rename
                          </button>
                        )}
                        <button type="button" className="ghost" disabled={busy} onClick={() => void handleDelete(v)}>
                          Delete
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </aside>
  );
}
