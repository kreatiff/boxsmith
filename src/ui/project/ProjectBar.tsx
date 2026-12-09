import { useEffect, useRef, useState } from 'react';
import { copySharedProject, useSyncStore } from '../../cloud/sync';
import { BOX_NAME_MAX, MAX_QUANTITY, PROJECT_NAME_MAX } from '../../model/project';
import { navigate } from '../../router';
import { useExplorerStore } from '../../store/useExplorerStore';
import { useProjectStore } from '../../store/useProjectStore';
import { useViewStore } from '../../store/useViewStore';
import { SaveStatus } from './SaveStatus';

export function ProjectBar() {
  const project = useProjectStore((s) => s.project);
  const activeId = useProjectStore((s) => s.activeId);
  const notice = useProjectStore((s) => s.notice);
  const dismissNotice = useProjectStore((s) => s.dismissNotice);
  const setName = useProjectStore((s) => s.setName);
  const renameBox = useProjectStore((s) => s.renameBox);
  const setQuantity = useProjectStore((s) => s.setQuantity);
  const shared = useSyncStore((s) => s.shared);
  const preview = useViewStore((s) => s.preview);
  const historyOpen = useViewStore((s) => s.historyOpen);
  const setHistoryOpen = useViewStore((s) => s.setHistoryOpen);
  const explorerCollapsed = useExplorerStore((s) => s.collapsed);
  const revealExplorer = useExplorerStore((s) => s.reveal);
  const syncBusy = useSyncStore((s) => s.busy);
  const syncError = useSyncStore((s) => s.error);
  const isShared = shared !== null;
  const readOnly = isShared || preview !== null;

  const [nameDraft, setNameDraft] = useState(project.name);
  const [editingBox, setEditingBox] = useState(false);
  const [boxDraft, setBoxDraft] = useState('');
  const boxInputRef = useRef<HTMLInputElement>(null);

  const activeIndex = Math.max(
    0,
    project.boxes.findIndex((b) => b.id === activeId),
  );
  const activeBox = project.boxes[activeIndex] ?? project.boxes[0];

  useEffect(() => {
    setNameDraft(project.name);
  }, [project.name]);

  useEffect(() => {
    setEditingBox(false);
  }, [activeId]);

  useEffect(() => {
    if (!editingBox) return;
    boxInputRef.current?.focus();
    boxInputRef.current?.select();
  }, [editingBox]);

  const commitBoxRename = () => {
    if (activeBox) renameBox(activeBox.id, boxDraft);
    setEditingBox(false);
  };

  return (
    <div className="projectbar">
      {isShared && (
        <div className="shared-banner" role="status">
          <div className="shared-banner-head">
            <span>Shared by its owner</span>
            <div className="shared-banner-actions">
              <button type="button" className="ghost" onClick={() => navigate('/')}>
                Local
              </button>
              <button type="button" className="primary" disabled={syncBusy} onClick={() => void copySharedProject()}>
                {syncBusy ? 'Copying…' : 'Make a copy'}
              </button>
            </div>
          </div>
          {syncError && (
            <div className="project-sync-error" role="alert">
              {syncError}
            </div>
          )}
        </div>
      )}
      {notice && (
        <div className="project-notice" role="status">
          <span>{notice}</span>
          <button type="button" className="project-notice-close" aria-label="Dismiss notice" onClick={dismissNotice}>
            ×
          </button>
        </div>
      )}
      <div className="project-top-row">
        {readOnly ? (
          <div className="project-name readonly" title={project.name}>
            {project.name}
          </div>
        ) : (
          <input
            className="project-name"
            aria-label="Project name"
            maxLength={PROJECT_NAME_MAX}
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => {
              setName(nameDraft);
              setNameDraft(useProjectStore.getState().project.name);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                setNameDraft(project.name);
                e.currentTarget.blur();
              }
            }}
          />
        )}
        {!isShared && (
          <button
            type="button"
            className={`ghost history-btn${historyOpen ? ' on' : ''}`}
            aria-pressed={historyOpen}
            onClick={() => setHistoryOpen(!historyOpen)}
          >
            History
          </button>
        )}
      </div>
      {!isShared && <SaveStatus />}
      {activeBox && (
        <div className="active-box-card">
          <div className="active-box-row">
            <svg className="active-box-icon" viewBox="0 0 16 16" aria-hidden>
              <path
                d="M2.4 5.5 8 2.7l5.6 2.8v5L8 13.3l-5.6-2.8v-5Zm0 0L8 8.3l5.6-2.8M8 8.3v5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
            {editingBox ? (
              <input
                ref={boxInputRef}
                className="active-box-input"
                aria-label="Box name"
                maxLength={BOX_NAME_MAX}
                value={boxDraft}
                onChange={(e) => setBoxDraft(e.target.value)}
                onBlur={commitBoxRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitBoxRename();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditingBox(false);
                  }
                }}
              />
            ) : (
              <span
                className="active-box-name"
                title={readOnly ? activeBox.name : `${activeBox.name} (double-click to rename)`}
                onDoubleClick={() => {
                  if (readOnly) return;
                  setBoxDraft(activeBox.name);
                  setEditingBox(true);
                }}
              >
                {activeBox.name}
              </span>
            )}
            {project.boxes.length > 1 && (
              <span className="active-box-index">
                {activeIndex + 1}/{project.boxes.length}
              </span>
            )}
            {explorerCollapsed && (
              <button
                type="button"
                className="ghost active-box-files-btn"
                title="Show Projects & Boxes panel"
                onClick={revealExplorer}
              >
                Files
              </button>
            )}
          </div>
          <div
            className="active-box-copies"
            title="Number of copies laid out on the build plate when exporting 3MF or opening in your slicer."
          >
            <div className="active-box-copies-label">
              <span>Print copies</span>
              {activeBox.quantity > 1 && <span className="active-box-copies-hint">in 3MF / slicer</span>}
            </div>
            {readOnly ? (
              <span className="active-box-copies-readonly">{activeBox.quantity}</span>
            ) : (
              <div className="copies-stepper">
                <button
                  type="button"
                  aria-label="Decrease print copies"
                  disabled={activeBox.quantity <= 1}
                  onClick={() => setQuantity(activeBox.id, activeBox.quantity - 1)}
                >
                  −
                </button>
                <span>{activeBox.quantity}</span>
                <button
                  type="button"
                  aria-label="Increase print copies"
                  disabled={activeBox.quantity >= MAX_QUANTITY}
                  onClick={() => setQuantity(activeBox.id, activeBox.quantity + 1)}
                >
                  +
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
