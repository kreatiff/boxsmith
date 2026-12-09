import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createProject,
  deleteProject,
  listProjects,
  loadProject,
  saveProject,
  setSharing,
  type CloudSummary,
} from '../../cloud/projects';
import { downloadAllProjects } from '../../cloud/exportAll';
import { readThreeMfDesign } from '../../export/threemf';
import { cutName, isNewerFormat, parseProject, PROJECT_NAME_MAX, projectFromParams } from '../../model/project';
import { DEFAULT_PARAMS } from '../../model/schema';
import { currentRoute, navigate } from '../../router';
import { useAuthStore } from '../../store/useAuthStore';
import { useBoxStore } from '../../store/useBoxStore';
import { useExplorerStore } from '../../store/useExplorerStore';
import { dropCloudCopies, seedCloudCopy, useProjectStore } from '../../store/useProjectStore';
import { FootprintThumb } from '../project/FootprintThumb';

function relativeTime(iso: string): string {
  const diffSec = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(diffSec) || diffSec < 45) return 'just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

async function copyShareLink(shareId: string): Promise<'copied' | 'prompted'> {
  const url = `${location.origin}/s/${shareId}`;
  try {
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch {
    prompt('Copy this share link:', url);
    return 'prompted';
  }
}

export function ProjectsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const [items, setItems] = useState<CloudSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [exportingAll, setExportingAll] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const activeCloudId = (() => {
    const r = currentRoute();
    return r.kind === 'cloud' ? r.id : null;
  })();

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await listProjects());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your projects');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setRenamingId(null);
      setExportingAll(false);
      setNotice(null);
      setError(null);
      return;
    }
    void refresh();
  }, [open, refresh]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !renamingId) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, renamingId]);

  useEffect(() => {
    if (!renamingId) return;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [renamingId]);

  if (!open) return null;

  const say = (msg: string) => {
    setNotice(msg);
    setError(null);
  };

  const openCloudProject = (id: string) => {
    onClose();
    navigate(`/p/${id}`);
  };

  const handleNewProject = async () => {
    if (!userId) return;
    setCreating(true);
    setError(null);
    try {
      const printer = useBoxStore.getState().params.printer;
      const fresh = projectFromParams({ ...DEFAULT_PARAMS, printer });
      const created = await createProject(fresh);
      seedCloudCopy(created.id, fresh, created.revision, userId, false);
      void useExplorerStore.getState().refreshCloudProjects();
      onClose();
      navigate(`/p/${created.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create project');
    } finally {
      setCreating(false);
    }
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file || !userId) return;
    setCreating(true);
    setError(null);
    try {
      const name = file.name.toLowerCase();
      if (name.endsWith('.stl')) {
        setError('STL files only hold the shape — import a .boxsmith.json, .json or a 3MF exported from Boxsmith');
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      let imported = null;
      if (name.endsWith('.3mf') || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        const read = readThreeMfDesign(bytes);
        if (!read.ok) {
          setError(
            read.reason === 'no-design'
              ? 'This 3MF has no Boxsmith settings — only 3MFs exported from Boxsmith can be imported'
              : 'That file is not a 3MF',
          );
          return;
        }
        imported = projectFromParams(read.params, cutName(file.name.replace(/\.3mf$/i, ''), PROJECT_NAME_MAX) || 'Untitled project');
      } else {
        const raw = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
        if (isNewerFormat(raw)) {
          setError('That file was saved by a newer version of Boxsmith');
          return;
        }
        imported = parseProject(raw);
        if (!imported) {
          setError('That file is not a Boxsmith project');
          return;
        }
      }
      const created = await createProject(imported);
      seedCloudCopy(created.id, imported, created.revision, userId, false);
      void useExplorerStore.getState().refreshCloudProjects();
      onClose();
      navigate(`/p/${created.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not import that file');
    } finally {
      setCreating(false);
    }
  };

  const commitRename = async (item: CloudSummary) => {
    const next = cutName(renameDraft, PROJECT_NAME_MAX);
    setRenamingId(null);
    if (!next || next === item.name) return;

    setBusyId(item.id);
    setError(null);
    try {
      if (activeCloudId === item.id) {
        useProjectStore.getState().setName(next);
        setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, name: next } : x)));
        return;
      }
      const loaded = await loadProject(item.id);
      if (!loaded) {
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        return;
      }
      const updated = { ...loaded.project, name: next };
      const res = await saveProject(item.id, updated, loaded.revision);
      if (!res.ok) {
        setError(res.message || 'Could not rename project');
        return;
      }
      setItems((prev) =>
        prev.map((x) => (x.id === item.id ? { ...x, name: next, updatedAt: new Date().toISOString() } : x)),
      );
      useExplorerStore.getState().patchCloudProject(item.id, { name: next });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not rename project');
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (item: CloudSummary) => {
    setBusyId(item.id);
    setError(null);
    try {
      const loaded = await loadProject(item.id);
      if (!loaded) {
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        return;
      }
      const copyName = cutName(`${loaded.project.name} (copy)`, PROJECT_NAME_MAX) || 'Untitled project';
      await createProject({ ...loaded.project, name: copyName });
      await refresh();
      void useExplorerStore.getState().refreshCloudProjects();
      say(`Duplicated “${item.name}”`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not duplicate project');
    } finally {
      setBusyId(null);
    }
  };

  const handleShare = async (item: CloudSummary) => {
    setBusyId(item.id);
    setError(null);
    try {
      const shareId = item.shareId ?? (await setSharing(item.id, true));
      if (!shareId) return;
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, shareId } : x)));
      useExplorerStore.getState().patchCloudProject(item.id, { shareId });
      const how = await copyShareLink(shareId);
      if (how === 'copied') say(`Share link copied for “${item.name}”`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update sharing');
    } finally {
      setBusyId(null);
    }
  };

  const handleStopSharing = async (item: CloudSummary) => {
    setBusyId(item.id);
    setError(null);
    try {
      await setSharing(item.id, false);
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, shareId: null } : x)));
      useExplorerStore.getState().patchCloudProject(item.id, { shareId: null });
      say(`Stopped sharing “${item.name}”`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not stop sharing');
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadAll = async () => {
    setExportingAll(true);
    setError(null);
    try {
      const { count } = await downloadAllProjects();
      if (count > 0) say(`Downloaded ${count} project${count === 1 ? '' : 's'} (.zip)`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not download all projects');
    } finally {
      setExportingAll(false);
    }
  };

  const handleDelete = async (item: CloudSummary) => {
    if (!confirm(`Delete "${item.name}"? This cannot be undone.`)) return;
    setBusyId(item.id);
    setError(null);
    try {
      await deleteProject(item.id);
      if (activeCloudId === item.id) navigate('/');
      dropCloudCopies((c) => c.id === item.id);
      useExplorerStore.getState().removeCloudProject(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete project');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="auth-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="auth-dialog projects-dialog" role="dialog" aria-modal="true" aria-labelledby="projects-title">
        <div className="auth-head">
          <h2 id="projects-title">My projects</h2>
          <div className="projects-head-actions">
            <button type="button" className="ghost" disabled={creating} onClick={() => fileRef.current?.click()}>
              Import…
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.3mf,application/json,model/3mf"
              hidden
              onChange={(e) => {
                void handleImportFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            {items.length > 0 && (
              <button
                type="button"
                className="ghost"
                disabled={creating || exportingAll}
                onClick={() => void handleDownloadAll()}
              >
                {exportingAll ? 'Exporting…' : 'Download all (.zip)'}
              </button>
            )}
            <button type="button" className="primary" disabled={creating} onClick={() => void handleNewProject()}>
              New project
            </button>
            <button type="button" className="auth-close" aria-label="Close" onClick={onClose}>
              ×
            </button>
          </div>
        </div>

        {notice && (
          <div className="auth-message" role="status">
            {notice}
          </div>
        )}
        {error && (
          <div className="auth-error" role="alert">
            <span>{error}</span>
            <button type="button" className="auth-link" onClick={() => void refresh()}>
              Try again
            </button>
          </div>
        )}

        <div className="projects-body">
          {loading && items.length === 0 ? (
            <p className="projects-empty">Loading projects…</p>
          ) : items.length === 0 ? (
            <p className="projects-empty">No cloud projects yet. Click New project or Import… to start one.</p>
          ) : (
            <ul className="projects-list">
              {items.map((item) => {
                const isOpen = activeCloudId === item.id;
                const isBusy = busyId === item.id;
                const isRenaming = renamingId === item.id;
                return (
                  <li key={item.id} className={`project-row${isOpen ? ' current' : ''}`}>
                    <FootprintThumb params={item.firstBoxParams} />
                    <div className="project-row-info">
                      {isRenaming ? (
                        <input
                          ref={renameInputRef}
                          className="project-row-rename"
                          aria-label="Project name"
                          maxLength={PROJECT_NAME_MAX}
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => void commitRename(item)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitRename(item);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              setRenamingId(null);
                            }
                          }}
                        />
                      ) : (
                        <div className="project-row-title">
                          <button
                            type="button"
                            className="project-row-open"
                            disabled={isBusy}
                            onClick={() => openCloudProject(item.id)}
                          >
                            {item.name}
                          </button>
                          {isOpen && <span className="project-row-badge current">Open</span>}
                          {item.shareId && <span className="project-row-badge">Shared</span>}
                        </div>
                      )}
                      <div className="project-row-meta">
                        {item.boxCount} {item.boxCount === 1 ? 'box' : 'boxes'} · {relativeTime(item.updatedAt)}
                      </div>
                    </div>
                    <div className="project-row-actions">
                      <button type="button" className="ghost" disabled={isBusy} onClick={() => openCloudProject(item.id)}>
                        Open
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={isBusy}
                        onClick={() => {
                          setRenameDraft(item.name);
                          setRenamingId(item.id);
                        }}
                      >
                        Rename
                      </button>
                      <button type="button" className="ghost" disabled={isBusy} onClick={() => void handleDuplicate(item)}>
                        Duplicate
                      </button>
                      {item.shareId ? (
                        <>
                          <button type="button" className="ghost" disabled={isBusy} onClick={() => void handleShare(item)}>
                            Copy link
                          </button>
                          <button type="button" className="ghost" disabled={isBusy} onClick={() => void handleStopSharing(item)}>
                            Stop sharing
                          </button>
                        </>
                      ) : (
                        <button type="button" className="ghost" disabled={isBusy} onClick={() => void handleShare(item)}>
                          Share
                        </button>
                      )}
                      <button
                        type="button"
                        className="ghost project-row-delete"
                        disabled={isBusy}
                        onClick={() => void handleDelete(item)}
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
