import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { copySharedProject, useSyncStore } from '../../cloud/sync';
import { BOX_NAME_MAX, MAX_BOXES, MAX_QUANTITY, PROJECT_NAME_MAX } from '../../model/project';
import { navigate } from '../../router';
import { useProjectStore } from '../../store/useProjectStore';
import { useViewStore } from '../../store/useViewStore';
import { SaveStatus } from './SaveStatus';

type OpenMenu = 'box' | 'add' | null;

export function ProjectBar() {
  const project = useProjectStore((s) => s.project);
  const activeId = useProjectStore((s) => s.activeId);
  const notice = useProjectStore((s) => s.notice);
  const dismissNotice = useProjectStore((s) => s.dismissNotice);
  const setName = useProjectStore((s) => s.setName);
  const setActive = useProjectStore((s) => s.setActive);
  const addBox = useProjectStore((s) => s.addBox);
  const removeBox = useProjectStore((s) => s.removeBox);
  const renameBox = useProjectStore((s) => s.renameBox);
  const setQuantity = useProjectStore((s) => s.setQuantity);
  const shared = useSyncStore((s) => s.shared);
  const preview = useViewStore((s) => s.preview);
  const historyOpen = useViewStore((s) => s.historyOpen);
  const setHistoryOpen = useViewStore((s) => s.setHistoryOpen);
  const syncBusy = useSyncStore((s) => s.busy);
  const syncError = useSyncStore((s) => s.error);
  const isShared = shared !== null;
  const readOnly = isShared || preview !== null;

  const [nameDraft, setNameDraft] = useState(project.name);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [alignRight, setAlignRight] = useState(false);

  const barRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNameDraft(project.name);
  }, [project.name]);

  useEffect(() => {
    if (!editingId) return;
    editInputRef.current?.focus();
    editInputRef.current?.select();
  }, [editingId]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpenMenu(null);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  useEffect(() => {
    setOpenMenu(null);
  }, [activeId]);

  useEffect(() => {
    if (editingId && !project.boxes.some((b) => b.id === editingId)) {
      setEditingId(null);
    }
  }, [editingId, project.boxes]);

  const startRename = (id: string, currentName: string) => {
    setOpenMenu(null);
    setEditDraft(currentName);
    setEditingId(id);
  };

  const commitRename = (id: string) => {
    renameBox(id, editDraft);
    setEditingId(null);
  };

  const toggleMenu = (kind: Exclude<OpenMenu, null>, trigger: HTMLElement) => {
    if (openMenu === kind) {
      setOpenMenu(null);
      return;
    }
    const barRect = barRef.current?.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    if (barRect) {
      const mid = barRect.left + barRect.width / 2;
      setAlignRight(triggerRect.left + triggerRect.width / 2 > mid);
    } else {
      setAlignRight(false);
    }
    setOpenMenu(kind);
  };

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const boxes = project.boxes;
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIndex = (index + 1) % boxes.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIndex = (index - 1 + boxes.length) % boxes.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = boxes.length - 1;
    else if (e.key === 'F2') {
      if (readOnly) return;
      e.preventDefault();
      startRename(boxes[index].id, boxes[index].name);
      return;
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!readOnly && boxes.length > 1) {
        e.preventDefault();
        if (confirm(`Delete "${boxes[index].name}"?`)) removeBox(boxes[index].id);
      }
      return;
    }
    if (nextIndex !== null) {
      e.preventDefault();
      const target = boxes[nextIndex];
      setActive(target.id);
      tabRefs.current.get(target.id)?.focus();
    }
  };

  const atLimit = project.boxes.length >= MAX_BOXES;

  return (
    <div className="projectbar" ref={barRef}>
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
      <div role="tablist" aria-label="Boxes in this project" className="box-chips">
        {project.boxes.map((b, i) => {
          const isActive = b.id === activeId;
          const isEditing = editingId === b.id;
          return (
            <div key={b.id} className={`box-chip-wrap${isActive ? ' active' : ''}`} ref={isActive && openMenu === 'box' ? menuRef : undefined}>
              {isEditing ? (
                <input
                  ref={editInputRef}
                  className="box-chip-input"
                  aria-label="Box name"
                  maxLength={BOX_NAME_MAX}
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  onBlur={() => commitRename(b.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitRename(b.id);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditingId(null);
                    }
                  }}
                />
              ) : (
                <>
                  <button
                    ref={(el) => {
                      if (el) tabRefs.current.set(b.id, el);
                      else tabRefs.current.delete(b.id);
                    }}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    tabIndex={isActive ? 0 : -1}
                    className={`box-chip${readOnly ? ' readonly' : ''}`}
                    title={b.name}
                    onClick={() => setActive(b.id)}
                    onDoubleClick={() => {
                      if (!readOnly) startRename(b.id, b.name);
                    }}
                    onKeyDown={(e) => onTabKeyDown(e, i)}
                  >
                    <span className="box-chip-label">{b.name}</span>
                    {b.quantity > 1 && <span className="qty">×{b.quantity}</span>}
                  </button>
                  {isActive && !readOnly && (
                    <button
                      type="button"
                      className="box-chip-more"
                      aria-label={`Actions for ${b.name}`}
                      aria-haspopup="menu"
                      aria-expanded={openMenu === 'box'}
                      onClick={(e) => toggleMenu('box', e.currentTarget)}
                    >
                      ⋯
                    </button>
                  )}
                  {isActive && openMenu === 'box' && (
                    <div className={`chip-menu${alignRight ? ' right' : ''}`} role="menu">
                      <button type="button" role="menuitem" onClick={() => startRename(b.id, b.name)}>
                        Rename
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={atLimit}
                        onClick={() => {
                          addBox('duplicate');
                          setOpenMenu(null);
                        }}
                      >
                        Duplicate
                      </button>
                      <div className="chip-menu-qty">
                        <span>Quantity</span>
                        <div className="chip-menu-qty-ctrl">
                          <button
                            type="button"
                            aria-label="Decrease quantity"
                            disabled={b.quantity <= 1}
                            onClick={() => setQuantity(b.id, b.quantity - 1)}
                          >
                            −
                          </button>
                          <span>{b.quantity}</span>
                          <button
                            type="button"
                            aria-label="Increase quantity"
                            disabled={b.quantity >= MAX_QUANTITY}
                            onClick={() => setQuantity(b.id, b.quantity + 1)}
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        role="menuitem"
                        className="chip-menu-danger"
                        disabled={project.boxes.length <= 1}
                        onClick={() => {
                          setOpenMenu(null);
                          if (confirm(`Delete "${b.name}"?`)) removeBox(b.id);
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
        {!readOnly && (
          <div className="add-box-wrap" ref={openMenu === 'add' ? menuRef : undefined}>
            <button
              type="button"
              className="add-box-btn"
              aria-label="Add a box"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'add'}
              disabled={atLimit}
              title={atLimit ? `Maximum ${MAX_BOXES} boxes per project` : 'Add a box'}
              onClick={(e) => toggleMenu('add', e.currentTarget)}
            >
              +
            </button>
            {openMenu === 'add' && (
              <div className={`chip-menu${alignRight ? ' right' : ''}`} role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    addBox('blank');
                    setOpenMenu(null);
                  }}
                >
                  Blank box
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    addBox('duplicate');
                    setOpenMenu(null);
                  }}
                >
                  Duplicate this box
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
