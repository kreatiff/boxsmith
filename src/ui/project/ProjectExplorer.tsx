import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { downloadAllProjects } from '../../cloud/exportAll';
import { CLOUD_ENABLED } from '../../cloud/http';
import {
  createProject,
  deleteProject,
  loadProject,
  saveProject,
  setSharing,
} from '../../cloud/projects';
import { saveToAccount, useSyncStore } from '../../cloud/sync';
import { downloadBlob, projectFilename } from '../../export/download';
import { readThreeMfDesign } from '../../export/threemf';
import {
  BOX_NAME_MAX,
  MAX_BOXES,
  MAX_QUANTITY,
  PROJECT_NAME_MAX,
  cutName,
  isBlankProject,
  isNewerFormat,
  parseProject,
  projectFromParams,
  type Project,
} from '../../model/project';
import { DEFAULT_PARAMS } from '../../model/schema';
import { currentRoute, navigate, onRouteChange, type Route } from '../../router';
import { PROJECT_AUTOSAVE_KEY, cloudProjectKey } from '../../store/storageKeys';
import { useAuthStore } from '../../store/useAuthStore';
import { useBoxStore } from '../../store/useBoxStore';
import { useExplorerStore, type CachedBox } from '../../store/useExplorerStore';
import { readLocalProject, seedCloudCopy, selectBoxOnOpen, dropCloudCopies, useProjectStore } from '../../store/useProjectStore';
import { useViewStore } from '../../store/useViewStore';
import {
  clampDockedWidth,
  clampFloatingPos,
  clampFloatingSize,
  defaultFloatingPos,
  shouldSnapToRightDock,
} from './explorerLayout';

function useRoute(): Route {
  const [route, setRoute] = useState<Route>(currentRoute);
  useEffect(() => onRouteChange(setRoute), []);
  return route;
}

type FolderItem =
  | {
      key: string;
      kind: 'local';
      name: string;
      boxCount: number;
      isActive: boolean;
      readOnly: boolean;
    }
  | {
      key: string;
      kind: 'shared';
      id: string;
      name: string;
      boxCount: number;
      isActive: boolean;
      readOnly: true;
    }
  | {
      key: string;
      kind: 'cloud';
      id: string;
      name: string;
      boxCount: number;
      shareId: string | null;
      isActive: boolean;
      readOnly: boolean;
      loadingStandIn: boolean;
    };

type MenuTarget =
  | { kind: 'folder'; key: string; top: number; left: number; alignRight: boolean }
  | { kind: 'add-box'; key: string; top: number; left: number; alignRight: boolean }
  | { kind: 'box'; projectKey: string; boxId: string; top: number; left: number; alignRight: boolean };

type RenameTarget =
  | { kind: 'project'; key: string; id?: string }
  | { kind: 'box'; id: string };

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

function menuPosition(trigger: HTMLElement, menuWidth = 188, estHeight = 200) {
  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const openUp = rect.bottom + estHeight > vh - 12 && rect.top > estHeight;
  const top = openUp ? Math.max(8, rect.top - estHeight - 4) : Math.min(vh - 8, rect.bottom + 4);
  const left = Math.max(8, Math.min(vw - menuWidth - 8, rect.right - menuWidth));
  return { top, left, alignRight: true };
}

export function ProjectExplorer() {
  const route = useRoute();
  const authStatus = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const signedIn = CLOUD_ENABLED && authStatus === 'signed-in' && user !== null;

  const project = useProjectStore((s) => s.project);
  const activeId = useProjectStore((s) => s.activeId);
  const cloudLink = useProjectStore((s) => s.cloud);
  const setName = useProjectStore((s) => s.setName);
  const setActive = useProjectStore((s) => s.setActive);
  const addBox = useProjectStore((s) => s.addBox);
  const addBoxWithParams = useProjectStore((s) => s.addBoxWithParams);
  const removeBox = useProjectStore((s) => s.removeBox);
  const renameBox = useProjectStore((s) => s.renameBox);
  const setQuantity = useProjectStore((s) => s.setQuantity);
  const openProject = useProjectStore((s) => s.openProject);

  const shared = useSyncStore((s) => s.shared);
  const gate = useSyncStore((s) => s.gate);
  const preview = useViewStore((s) => s.preview);
  const readOnly = shared !== null || preview !== null;

  const mode = useExplorerStore((s) => s.mode);
  const collapsed = useExplorerStore((s) => s.collapsed);
  const floatingPos = useExplorerStore((s) => s.floatingPos);
  const floatingSize = useExplorerStore((s) => s.floatingSize);
  const setCollapsed = useExplorerStore((s) => s.setCollapsed);
  const toggleCollapsed = useExplorerStore((s) => s.toggleCollapsed);
  const setDockedWidth = useExplorerStore((s) => s.setDockedWidth);
  const setFloatingSize = useExplorerStore((s) => s.setFloatingSize);
  const undockAt = useExplorerStore((s) => s.undockAt);
  const dock = useExplorerStore((s) => s.dock);

  const cloudProjects = useExplorerStore((s) => s.cloudProjects);
  const cloudLoading = useExplorerStore((s) => s.cloudLoading);
  const cloudError = useExplorerStore((s) => s.cloudError);
  const boxCache = useExplorerStore((s) => s.boxCache);
  const boxLoading = useExplorerStore((s) => s.boxLoading);
  const boxError = useExplorerStore((s) => s.boxError);
  const refreshCloudProjects = useExplorerStore((s) => s.refreshCloudProjects);
  const patchCloudProject = useExplorerStore((s) => s.patchCloudProject);
  const removeCloudProject = useExplorerStore((s) => s.removeCloudProject);
  const cacheProjectBoxes = useExplorerStore((s) => s.cacheProjectBoxes);
  const loadProjectBoxes = useExplorerStore((s) => s.loadProjectBoxes);
  const resetCloudData = useExplorerStore((s) => s.resetCloudData);

  const activeProjectKey =
    route.kind === 'shared' ? 'shared' : route.kind === 'cloud' ? `cloud:${route.id}` : 'local';

  const isCloudStandIn =
    route.kind === 'cloud' && (gate?.kind === 'loading' || cloudLink?.id !== route.id);

  // Only the active project's folder is expanded by default.
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set([activeProjectKey]));
  useEffect(() => {
    setExpandedKeys(new Set([activeProjectKey]));
  }, [activeProjectKey]);

  // Snapshot the previous active cloud project's boxes when switching away so its tree stays populated.
  const prevCloudSnapshotRef = useRef<{ id: string; project: Project } | null>(null);
  useEffect(() => {
    const prev = prevCloudSnapshotRef.current;
    if (prev && (route.kind !== 'cloud' || route.id !== prev.id)) {
      cacheProjectBoxes(prev.id, prev.project.boxes);
      patchCloudProject(prev.id, { name: prev.project.name, boxCount: prev.project.boxes.length });
    }
    if (route.kind === 'cloud' && cloudLink?.id === route.id) {
      prevCloudSnapshotRef.current = { id: route.id, project };
    } else {
      prevCloudSnapshotRef.current = null;
    }
  }, [route, cloudLink?.id, project, cacheProjectBoxes, patchCloudProject]);

  // Keep active cloud project metadata in sync in the list.
  useEffect(() => {
    if (route.kind === 'cloud' && cloudLink?.id === route.id) {
      patchCloudProject(route.id, { name: project.name, boxCount: project.boxes.length });
      cacheProjectBoxes(route.id, project.boxes);
    }
  }, [route, cloudLink?.id, project.name, project.boxes, patchCloudProject, cacheProjectBoxes]);

  // Fetch cloud project list when signed in; reset on sign-out.
  useEffect(() => {
    if (signedIn) {
      void refreshCloudProjects();
    } else {
      resetCloudData();
    }
  }, [signedIn, user?.id, refreshCloudProjects, resetCloudData]);

  // If navigating to a cloud project not yet in the list (e.g. saved from AccountMenu), refresh.
  useEffect(() => {
    if (signedIn && route.kind === 'cloud' && !cloudLoading && !cloudProjects.some((c) => c.id === route.id)) {
      void refreshCloudProjects();
    }
  }, [signedIn, route, cloudLoading, cloudProjects, refreshCloudProjects]);

  const [viewport, setViewport] = useState(() =>
    typeof window === 'undefined'
      ? { width: 1280, height: 800 }
      : { width: window.innerWidth, height: window.innerHeight },
  );

  useEffect(() => {
    const onResize = () => {
      const next = { width: window.innerWidth, height: window.innerHeight };
      setViewport(next);
      const state = useExplorerStore.getState();
      if (state.mode === 'floating') {
        const clampedSize = clampFloatingSize(state.floatingSize, next);
        if (clampedSize.width !== state.floatingSize.width || clampedSize.height !== state.floatingSize.height) {
          state.setFloatingSize(clampedSize);
        }
        if (state.floatingPos) {
          const clampedPos = clampFloatingPos(state.floatingPos, clampedSize, next, state.collapsed);
          if (clampedPos.x !== state.floatingPos.x || clampedPos.y !== state.floatingPos.y) {
            state.setFloatingPos(clampedPos);
          }
        }
      } else {
        const clampedDock = clampDockedWidth(state.dockedWidth, next.width);
        if (clampedDock !== state.dockedWidth) {
          state.setDockedWidth(clampedDock);
        }
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const [isDragging, setIsDragging] = useState(false);
  const [dockSnapPreview, setDockSnapPreview] = useState(false);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [exportingAll, setExportingAll] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  const panelRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const snapRef = useRef(false);

  useEffect(() => {
    if (!renameTarget) return;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [renameTarget]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  useEffect(() => {
    setMenu(null);
  }, [activeProjectKey, activeId, mode, collapsed]);

  useEffect(() => {
    if (!actionMsg) return;
    const t = setTimeout(() => setActionMsg(null), 4000);
    return () => clearTimeout(t);
  }, [actionMsg]);

  const localProjectSnapshot = useMemo(() => {
    if (route.kind === 'local') return project;
    return readLocalProject();
  }, [route.kind, project]);

  const folders = useMemo<FolderItem[]>(() => {
    const items: FolderItem[] = [];
    if (route.kind === 'shared') {
      items.push({
        key: 'shared',
        kind: 'shared',
        id: route.id,
        name: shared?.project.name ?? project.name,
        boxCount: shared?.project.boxes.length ?? project.boxes.length,
        isActive: true,
        readOnly: true,
      });
    }

    const showLocal =
      !signedIn ||
      route.kind === 'local' ||
      (localProjectSnapshot !== null && !isBlankProject(localProjectSnapshot));

    if (showLocal) {
      const lp = route.kind === 'local' ? project : localProjectSnapshot;
      items.push({
        key: 'local',
        kind: 'local',
        name: lp?.name ?? 'Untitled project',
        boxCount: lp?.boxes.length ?? 1,
        isActive: route.kind === 'local',
        readOnly: route.kind === 'local' && readOnly,
      });
    }

    if (signedIn) {
      const seenActive = route.kind === 'cloud' && cloudProjects.some((c) => c.id === route.id);
      if (route.kind === 'cloud' && !seenActive) {
        items.push({
          key: `cloud:${route.id}`,
          kind: 'cloud',
          id: route.id,
          name: isCloudStandIn ? 'Loading project…' : project.name,
          boxCount: isCloudStandIn ? 0 : project.boxes.length,
          shareId: null,
          isActive: true,
          readOnly,
          loadingStandIn: isCloudStandIn,
        });
      }
      for (const c of cloudProjects) {
        const isActive = route.kind === 'cloud' && route.id === c.id;
        items.push({
          key: `cloud:${c.id}`,
          kind: 'cloud',
          id: c.id,
          name: isActive && !isCloudStandIn ? project.name : c.name,
          boxCount: isActive && !isCloudStandIn ? project.boxes.length : c.boxCount,
          shareId: c.shareId,
          isActive,
          readOnly: isActive && readOnly,
          loadingStandIn: isActive && isCloudStandIn,
        });
      }
    }

    return items;
  }, [
    route,
    shared,
    project,
    signedIn,
    localProjectSnapshot,
    readOnly,
    cloudProjects,
    isCloudStandIn,
  ]);

  const toggleExpand = useCallback(
    (folder: FolderItem) => {
      setExpandedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(folder.key)) {
          next.delete(folder.key);
        } else {
          next.add(folder.key);
          if (folder.kind === 'cloud' && !folder.isActive && user?.id) {
            void loadProjectBoxes(folder.id, user.id);
          }
        }
        return next;
      });
    },
    [user?.id, loadProjectBoxes],
  );

  const openFolder = useCallback(
    (folder: FolderItem) => {
      if (folder.isActive) {
        toggleExpand(folder);
        return;
      }
      if (folder.kind === 'local') navigate('/');
      else if (folder.kind === 'cloud') navigate(`/p/${folder.id}`);
    },
    [toggleExpand],
  );

  const openBoxInFolder = useCallback(
    (folder: FolderItem, boxId: string) => {
      if (folder.isActive) {
        setActive(boxId);
        return;
      }
      if (folder.kind === 'cloud') {
        selectBoxOnOpen(cloudProjectKey(folder.id), boxId);
        navigate(`/p/${folder.id}`);
      } else if (folder.kind === 'local') {
        selectBoxOnOpen(PROJECT_AUTOSAVE_KEY, boxId);
        navigate('/');
      }
    },
    [setActive],
  );

  const handleNewProject = async () => {
    const printer = useBoxStore.getState().params.printer;
    if (signedIn && user) {
      setBusyKey('__new__');
      setActionMsg(null);
      try {
        const fresh = projectFromParams({ ...DEFAULT_PARAMS, printer });
        const created = await createProject(fresh);
        seedCloudCopy(created.id, fresh, created.revision, user.id, false);
        await refreshCloudProjects();
        navigate(`/p/${created.id}`);
      } catch (e) {
        setActionMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not create project' });
      } finally {
        setBusyKey(null);
      }
      return;
    }

    if (route.kind !== 'local') navigate('/');
    if (
      route.kind === 'local' &&
      project.boxes.length > 1 &&
      !confirm('Start a new local project? Your current boxes will be replaced.')
    ) {
      return;
    }
    openProject(projectFromParams({ ...DEFAULT_PARAMS, printer }));
  };

  const handleImportCloudFile = async (file: File | undefined) => {
    if (!file || !signedIn || !user) return;
    setBusyKey('__import__');
    setActionMsg(null);
    try {
      const name = file.name.toLowerCase();
      if (name.endsWith('.stl')) {
        setActionMsg({
          tone: 'error',
          text: 'STL files only hold the shape — import a .boxsmith.json, .json or a Boxsmith 3MF',
        });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      let imported: Project | null = null;
      if (name.endsWith('.3mf') || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        const read = readThreeMfDesign(bytes);
        if (!read.ok) {
          setActionMsg({
            tone: 'error',
            text:
              read.reason === 'no-design'
                ? 'This 3MF has no Boxsmith settings — only 3MFs exported from Boxsmith can be imported'
                : 'That file is not a 3MF',
          });
          return;
        }
        imported = projectFromParams(
          read.params,
          cutName(file.name.replace(/\.3mf$/i, ''), PROJECT_NAME_MAX) || 'Untitled project',
        );
      } else {
        const raw = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
        if (isNewerFormat(raw)) {
          setActionMsg({ tone: 'error', text: 'That file was saved by a newer version of Boxsmith' });
          return;
        }
        imported = parseProject(raw);
        if (!imported) {
          setActionMsg({ tone: 'error', text: 'That file is not a Boxsmith project' });
          return;
        }
      }
      const created = await createProject(imported);
      seedCloudCopy(created.id, imported, created.revision, user.id, false);
      await refreshCloudProjects();
      navigate(`/p/${created.id}`);
    } catch (e) {
      setActionMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not import that file' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDownloadAll = async () => {
    setExportingAll(true);
    setActionMsg(null);
    try {
      const { count } = await downloadAllProjects();
      if (count > 0) {
        setActionMsg({ tone: 'info', text: `Downloaded ${count} project${count === 1 ? '' : 's'} (.zip)` });
      }
    } catch (e) {
      setActionMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not export projects' });
    } finally {
      setExportingAll(false);
    }
  };

  const commitRename = async () => {
    const target = renameTarget;
    if (!target) return;
    setRenameTarget(null);

    if (target.kind === 'box') {
      renameBox(target.id, renameDraft);
      return;
    }

    const next = cutName(renameDraft, PROJECT_NAME_MAX);
    if (!next) return;

    if (target.key === activeProjectKey) {
      setName(next);
      if (target.id) patchCloudProject(target.id, { name: next });
      return;
    }

    if (target.id) {
      setBusyKey(target.key);
      setActionMsg(null);
      try {
        const loaded = await loadProject(target.id);
        if (!loaded) {
          removeCloudProject(target.id);
          return;
        }
        if (loaded.project.name === next) return;
        const res = await saveProject(target.id, { ...loaded.project, name: next }, loaded.revision);
        if (!res.ok) {
          setActionMsg({ tone: 'error', text: res.message || 'Could not rename project' });
          return;
        }
        patchCloudProject(target.id, { name: next, updatedAt: new Date().toISOString() });
      } catch (e) {
        setActionMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not rename project' });
      } finally {
        setBusyKey(null);
      }
    }
  };

  const handleDuplicateCloud = async (id: string, name: string) => {
    const key = `cloud:${id}`;
    setBusyKey(key);
    setActionMsg(null);
    try {
      let source: Project | null = null;
      if (route.kind === 'cloud' && route.id === id && !isCloudStandIn) {
        source = project;
      } else {
        const loaded = await loadProject(id);
        if (!loaded) {
          removeCloudProject(id);
          return;
        }
        source = loaded.project;
      }
      const copyName = cutName(`${source.name} (copy)`, PROJECT_NAME_MAX) || 'Untitled project';
      await createProject({ ...source, name: copyName });
      await refreshCloudProjects();
      setActionMsg({ tone: 'info', text: `Duplicated “${name}”` });
    } catch (e) {
      setActionMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not duplicate project' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleShareCloud = async (id: string, name: string, currentShareId: string | null) => {
    const key = `cloud:${id}`;
    setBusyKey(key);
    setActionMsg(null);
    try {
      const shareId = currentShareId ?? (await setSharing(id, true));
      if (!shareId) return;
      patchCloudProject(id, { shareId });
      const how = await copyShareLink(shareId);
      if (how === 'copied') setActionMsg({ tone: 'info', text: `Share link copied for “${name}”` });
    } catch (e) {
      setActionMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not update sharing' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleStopShareCloud = async (id: string, name: string) => {
    const key = `cloud:${id}`;
    setBusyKey(key);
    setActionMsg(null);
    try {
      await setSharing(id, false);
      patchCloudProject(id, { shareId: null });
      setActionMsg({ tone: 'info', text: `Stopped sharing “${name}”` });
    } catch (e) {
      setActionMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not stop sharing' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteCloud = async (id: string, name: string) => {
    if (!confirm(`Delete "${name}"? This cannot be undone.`)) return;
    const key = `cloud:${id}`;
    setBusyKey(key);
    setActionMsg(null);
    try {
      await deleteProject(id);
      if (route.kind === 'cloud' && route.id === id) navigate('/');
      dropCloudCopies((c) => c.id === id);
      removeCloudProject(id);
    } catch (e) {
      setActionMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not delete project' });
    } finally {
      setBusyKey(null);
    }
  };

  // Dragging the header bar (undocks from right dock into floating, or moves floating, and snaps back to right dock).
  const onHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, a, select')) return;
    const el = panelRef.current;
    if (!el) return;

    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = el.getBoundingClientRect();
    let currentMode = mode;
    let hasMoved = false;
    let canSnapBack = currentMode === 'floating';

    const curViewport = { width: window.innerWidth, height: window.innerHeight };
    const size = clampFloatingSize(useExplorerStore.getState().floatingSize, curViewport);
    const pointerOffsetX =
      currentMode === 'docked' ? Math.min(size.width - 40, Math.max(24, e.clientX - startRect.left)) : e.clientX - startRect.left;
    const pointerOffsetY = Math.min(36, Math.max(8, e.clientY - startRect.top));

    const onMove = (ev: PointerEvent) => {
      if (!hasMoved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      const vp = { width: window.innerWidth, height: window.innerHeight };
      const curSize = clampFloatingSize(useExplorerStore.getState().floatingSize, vp);

      if (!hasMoved) {
        hasMoved = true;
        setIsDragging(true);
        setMenu(null);
        if (currentMode === 'docked') {
          const initialPos = clampFloatingPos(
            { x: ev.clientX - pointerOffsetX, y: ev.clientY - pointerOffsetY },
            curSize,
            vp,
            false,
          );
          useExplorerStore.getState().undockAt(initialPos);
          currentMode = 'floating';
          canSnapBack = false;
          return;
        }
      }

      if (!canSnapBack && ev.clientX < vp.width - 72) {
        canSnapBack = true;
      }

      const nextPos = clampFloatingPos(
        { x: ev.clientX - pointerOffsetX, y: ev.clientY - pointerOffsetY },
        curSize,
        vp,
        useExplorerStore.getState().collapsed,
      );
      useExplorerStore.getState().setFloatingPos(nextPos);

      const shouldSnap = canSnapBack && shouldSnapToRightDock(ev.clientX, nextPos.x + curSize.width, vp.width);
      snapRef.current = shouldSnap;
      setDockSnapPreview(shouldSnap);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (snapRef.current) {
        useExplorerStore.getState().dock();
      }
      snapRef.current = false;
      setDockSnapPreview(false);
      setIsDragging(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const onDockResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setIsDragging(true);
    const onMove = (ev: PointerEvent) => {
      const w = clampDockedWidth(window.innerWidth - ev.clientX, window.innerWidth);
      setDockedWidth(w);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setIsDragging(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const onFloatResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
    const startX = e.clientX;
    const startY = e.clientY;
    const vp = { width: window.innerWidth, height: window.innerHeight };
    const startSize = clampFloatingSize(floatingSize, vp);
    const anchorPos = floatingPos
      ? clampFloatingPos(floatingPos, startSize, vp, false)
      : defaultFloatingPos(startSize, vp);

    const onMove = (ev: PointerEvent) => {
      const curVp = { width: window.innerWidth, height: window.innerHeight };
      const nextSize = clampFloatingSize(
        {
          width: Math.min(startSize.width + (ev.clientX - startX), curVp.width - anchorPos.x - 8),
          height: Math.min(startSize.height + (ev.clientY - startY), curVp.height - anchorPos.y - 38 - 8),
        },
        curVp,
      );
      setFloatingSize(nextSize);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setIsDragging(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const toggleDockFloat = () => {
    if (mode === 'docked') {
      const size = clampFloatingSize(floatingSize, viewport);
      const pos = floatingPos ? clampFloatingPos(floatingPos, size, viewport, false) : defaultFloatingPos(size, viewport);
      undockAt(pos);
    } else {
      dock();
    }
  };

  // Docked + Collapsed renders a slim right-edge rail so the user can always reopen it.
  if (mode === 'docked' && collapsed) {
    return (
      <aside className="explorer-rail" aria-label="Projects file manager (collapsed)">
        <button
          type="button"
          className="explorer-rail-btn"
          title="Expand Projects & Boxes panel"
          aria-label="Expand Projects & Boxes panel"
          onClick={() => setCollapsed(false)}
        >
          <svg className="explorer-rail-chevron" viewBox="0 0 16 16" aria-hidden>
            <path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <svg className="explorer-rail-folder" viewBox="0 0 16 16" aria-hidden>
            <path d="M1.8 4.2A1.2 1.2 0 0 1 3 3h3.2l1.2 1.4H13a1.2 1.2 0 0 1 1.2 1.2v6.6a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          </svg>
          <span className="explorer-rail-label">Projects</span>
        </button>
      </aside>
    );
  }

  const effectiveFloatSize = clampFloatingSize(floatingSize, viewport);
  const effectiveFloatPos = floatingPos
    ? clampFloatingPos(floatingPos, effectiveFloatSize, viewport, collapsed)
    : defaultFloatingPos(effectiveFloatSize, viewport);

  const floatingStyle: CSSProperties | undefined =
    mode === 'floating'
      ? {
          left: effectiveFloatPos.x,
          top: effectiveFloatPos.y,
          width: effectiveFloatSize.width,
          height: collapsed ? 'auto' : effectiveFloatSize.height,
        }
      : undefined;

  const activeFolderForMenu = menu ? folders.find((f) => f.key === (menu.kind === 'box' ? menu.projectKey : menu.key)) : null;

  return (
    <>
      {dockSnapPreview && <div className="explorer-dock-preview" aria-hidden />}
      <aside
        ref={panelRef}
        className={`explorer-panel ${mode}${collapsed ? ' collapsed' : ''}${isDragging ? ' dragging' : ''}`}
        style={floatingStyle}
        aria-label="Projects and boxes file manager"
      >
        {mode === 'docked' && (
          <div
            className="explorer-resize-dock"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize projects panel"
            onPointerDown={onDockResizePointerDown}
          />
        )}

        <div
          className="explorer-header"
          onPointerDown={onHeaderPointerDown}
          title="Drag to undock or reposition"
        >
          <svg className="explorer-drag-grip" viewBox="0 0 12 16" aria-hidden>
            <circle cx="3.5" cy="4" r="1.1" />
            <circle cx="8.5" cy="4" r="1.1" />
            <circle cx="3.5" cy="8" r="1.1" />
            <circle cx="8.5" cy="8" r="1.1" />
            <circle cx="3.5" cy="12" r="1.1" />
            <circle cx="8.5" cy="12" r="1.1" />
          </svg>
          <span className="explorer-title">Projects</span>
          <div className="explorer-header-actions">
            <button
              type="button"
              className="explorer-icon-btn"
              title={signedIn ? 'New cloud project' : 'New local project'}
              aria-label="New project"
              disabled={busyKey === '__new__'}
              onClick={() => void handleNewProject()}
            >
              <svg viewBox="0 0 16 16" aria-hidden>
                <path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
            {signedIn && (
              <button
                type="button"
                className="explorer-icon-btn"
                title="Refresh projects"
                aria-label="Refresh projects"
                disabled={cloudLoading}
                onClick={() => void refreshCloudProjects()}
              >
                <svg viewBox="0 0 16 16" aria-hidden className={cloudLoading ? 'spin' : undefined}>
                  <path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.5M13.2 2.8v2.6h-2.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className="explorer-icon-btn"
              title={mode === 'docked' ? 'Undock into floating window' : 'Dock to right side'}
              aria-label={mode === 'docked' ? 'Float panel' : 'Dock panel'}
              onClick={toggleDockFloat}
            >
              {mode === 'docked' ? (
                <svg viewBox="0 0 16 16" aria-hidden>
                  <rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M6.2 6.8h4.2v4.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" aria-hidden>
                  <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M9.8 2.8v10.4" stroke="currentColor" strokeWidth="1.4" />
                </svg>
              )}
            </button>
            <button
              type="button"
              className="explorer-icon-btn"
              title={collapsed ? 'Expand panel' : 'Collapse panel'}
              aria-label={collapsed ? 'Expand panel' : 'Collapse panel'}
              aria-expanded={!collapsed}
              onClick={toggleCollapsed}
            >
              {mode === 'docked' ? (
                <svg viewBox="0 0 16 16" aria-hidden>
                  <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : collapsed ? (
                <svg viewBox="0 0 16 16" aria-hidden>
                  <path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" aria-hidden>
                  <path d="M3.5 10 8 5.5 12.5 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          </div>
        </div>

        {!collapsed && (
          <>
            {actionMsg && (
              <div className={`explorer-banner ${actionMsg.tone}`} role={actionMsg.tone === 'error' ? 'alert' : 'status'}>
                <span>{actionMsg.text}</span>
              </div>
            )}

            {cloudError && signedIn && (
              <div className="explorer-banner error" role="alert">
                <span>{cloudError}</span>
                <button type="button" className="explorer-banner-link" onClick={() => void refreshCloudProjects()}>
                  Retry
                </button>
              </div>
            )}

            <div className="explorer-tree" role="tree" aria-label="Projects and boxes">
              {folders.map((folder) => {
                const isExpanded = expandedKeys.has(folder.key);
                const isBusy = busyKey === folder.key;
                const isRenamingFolder = renameTarget?.kind === 'project' && renameTarget.key === folder.key;

                let boxes: CachedBox[] = [];
                let isBoxesLoading = false;
                let boxesErrorMsg: string | undefined;

                if (folder.isActive) {
                  if (folder.kind === 'cloud' && folder.loadingStandIn) {
                    isBoxesLoading = true;
                  } else if (folder.kind === 'shared') {
                    boxes = (shared?.project.boxes ?? project.boxes).map((b) => ({
                      id: b.id,
                      name: b.name,
                      quantity: b.quantity,
                    }));
                  } else {
                    boxes = project.boxes.map((b) => ({ id: b.id, name: b.name, quantity: b.quantity }));
                  }
                } else if (folder.kind === 'local') {
                  boxes = (localProjectSnapshot?.boxes ?? []).map((b) => ({
                    id: b.id,
                    name: b.name,
                    quantity: b.quantity,
                  }));
                } else if (folder.kind === 'cloud') {
                  boxes = boxCache[folder.id] ?? [];
                  isBoxesLoading = boxLoading[folder.id] === true;
                  boxesErrorMsg = boxError[folder.id];
                }

                const onFolderKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
                  if (isRenamingFolder) return;
                  if (e.key === 'ArrowRight' && !isExpanded) {
                    e.preventDefault();
                    toggleExpand(folder);
                  } else if (e.key === 'ArrowLeft' && isExpanded) {
                    e.preventDefault();
                    toggleExpand(folder);
                  } else if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openFolder(folder);
                  } else if (e.key === 'F2' && folder.kind !== 'shared' && !folder.readOnly) {
                    e.preventDefault();
                    setRenameDraft(folder.name);
                    setRenameTarget({
                      kind: 'project',
                      key: folder.key,
                      id: folder.kind === 'cloud' ? folder.id : undefined,
                    });
                  }
                };

                const atBoxLimit = folder.isActive && project.boxes.length >= MAX_BOXES;

                return (
                  <div key={folder.key} className={`explorer-folder${folder.isActive ? ' active' : ''}`}>
                    <div
                      className={`explorer-folder-row${folder.isActive ? ' active' : ''}`}
                      role="treeitem"
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      aria-selected={folder.isActive}
                      onClick={() => openFolder(folder)}
                      onKeyDown={onFolderKeyDown}
                    >
                      <button
                        type="button"
                        className={`explorer-chevron${isExpanded ? ' open' : ''}`}
                        aria-label={isExpanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleExpand(folder);
                        }}
                      >
                        <svg viewBox="0 0 12 12" aria-hidden>
                          <path d="M4.2 2.5 7.8 6l-3.6 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>

                      <svg className="explorer-folder-icon" viewBox="0 0 16 16" aria-hidden>
                        {isExpanded ? (
                          <path d="M1.6 4.2A1.2 1.2 0 0 1 2.8 3h3l1.1 1.3h5.3a1.1 1.1 0 0 1 1.1 1.1v.9H3.5l-1.4 5.5H1.6V4.2Zm1.9 3.1h11l-1.4 5.5a1 1 0 0 1-1 .7H2.1Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                        ) : (
                          <path d="M1.8 4.2A1.2 1.2 0 0 1 3 3h3.2l1.2 1.4H13a1.2 1.2 0 0 1 1.2 1.2v6.6a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                        )}
                      </svg>

                      {isRenamingFolder ? (
                        <input
                          ref={renameInputRef}
                          className="explorer-inline-input"
                          aria-label="Project name"
                          maxLength={PROJECT_NAME_MAX}
                          value={renameDraft}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => void commitRename()}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitRename();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setRenameTarget(null);
                            }
                          }}
                        />
                      ) : (
                        <span
                          className="explorer-folder-name"
                          title={folder.name}
                          onDoubleClick={(e) => {
                            if (folder.kind === 'shared' || folder.readOnly) return;
                            e.stopPropagation();
                            setRenameDraft(folder.name);
                            setRenameTarget({
                              kind: 'project',
                              key: folder.key,
                              id: folder.kind === 'cloud' ? folder.id : undefined,
                            });
                          }}
                        >
                          {folder.name}
                        </span>
                      )}

                      {folder.kind === 'local' && signedIn && (
                        <span className="explorer-badge" title="Kept on this device only">
                          Local
                        </span>
                      )}
                      {folder.kind === 'shared' && <span className="explorer-badge">Shared</span>}
                      {folder.kind === 'cloud' && folder.shareId && (
                        <span className="explorer-badge" title="Shared via link">
                          Shared
                        </span>
                      )}

                      <span className="explorer-count" title={`${folder.boxCount} ${folder.boxCount === 1 ? 'box' : 'boxes'}`}>
                        {folder.boxCount}
                      </span>

                      <div className="explorer-row-actions" onClick={(e) => e.stopPropagation()}>
                        {folder.isActive && !folder.readOnly && (
                          <button
                            type="button"
                            className="explorer-row-btn"
                            title={atBoxLimit ? `Maximum ${MAX_BOXES} boxes` : 'Add box'}
                            aria-label={`Add box to ${folder.name}`}
                            disabled={atBoxLimit || isBusy}
                            onClick={(e) => {
                              const pos = menuPosition(e.currentTarget, 178, 84);
                              setMenu((cur) =>
                                cur?.kind === 'add-box' && cur.key === folder.key
                                  ? null
                                  : { kind: 'add-box', key: folder.key, ...pos },
                              );
                            }}
                          >
                            +
                          </button>
                        )}
                        {folder.kind !== 'shared' && (
                          <button
                            type="button"
                            className="explorer-row-btn"
                            title="Project actions"
                            aria-label={`Actions for ${folder.name}`}
                            disabled={isBusy}
                            onClick={(e) => {
                              const pos = menuPosition(e.currentTarget, 196, 220);
                              setMenu((cur) =>
                                cur?.kind === 'folder' && cur.key === folder.key
                                  ? null
                                  : { kind: 'folder', key: folder.key, ...pos },
                              );
                            }}
                          >
                            ⋯
                          </button>
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="explorer-children" role="group">
                        {isBoxesLoading && boxes.length === 0 ? (
                          <div className="explorer-child-status">Loading boxes…</div>
                        ) : boxesErrorMsg && boxes.length === 0 ? (
                          <div className="explorer-child-status error">
                            <span>{boxesErrorMsg}</span>
                            {folder.kind === 'cloud' && user?.id && (
                              <button
                                type="button"
                                className="explorer-banner-link"
                                onClick={() => void loadProjectBoxes(folder.id, user.id)}
                              >
                                Retry
                              </button>
                            )}
                          </div>
                        ) : (
                          boxes.map((box) => {
                            const isBoxActive = folder.isActive && box.id === activeId;
                            const isRenamingBox =
                              folder.isActive && renameTarget?.kind === 'box' && renameTarget.id === box.id;

                            return (
                              <div
                                key={box.id}
                                className={`explorer-file-row${isBoxActive ? ' active' : ''}`}
                                role="treeitem"
                                tabIndex={0}
                                aria-selected={isBoxActive}
                                onClick={() => openBoxInFolder(folder, box.id)}
                                onDoubleClick={(e) => {
                                  if (!folder.isActive || folder.readOnly) return;
                                  e.stopPropagation();
                                  setRenameDraft(box.name);
                                  setRenameTarget({ kind: 'box', id: box.id });
                                }}
                                onKeyDown={(e) => {
                                  if (isRenamingBox) return;
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    openBoxInFolder(folder, box.id);
                                  } else if (e.key === 'F2' && folder.isActive && !folder.readOnly) {
                                    e.preventDefault();
                                    setRenameDraft(box.name);
                                    setRenameTarget({ kind: 'box', id: box.id });
                                  } else if (
                                    (e.key === 'Delete' || e.key === 'Backspace') &&
                                    folder.isActive &&
                                    !folder.readOnly &&
                                    project.boxes.length > 1
                                  ) {
                                    e.preventDefault();
                                    if (confirm(`Delete "${box.name}"?`)) removeBox(box.id);
                                  }
                                }}
                              >
                                <svg className="explorer-file-icon" viewBox="0 0 16 16" aria-hidden>
                                  <path d="M2.4 5.5 8 2.7l5.6 2.8v5L8 13.3l-5.6-2.8v-5Zm0 0L8 8.3l5.6-2.8M8 8.3v5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                                </svg>

                                {isRenamingBox ? (
                                  <input
                                    ref={renameInputRef}
                                    className="explorer-inline-input"
                                    aria-label="Box name"
                                    maxLength={BOX_NAME_MAX}
                                    value={renameDraft}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    onBlur={() => void commitRename()}
                                    onKeyDown={(e) => {
                                      e.stopPropagation();
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        void commitRename();
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        setRenameTarget(null);
                                      }
                                    }}
                                  />
                                ) : (
                                  <span className="explorer-file-name" title={box.name}>
                                    {box.name}
                                  </span>
                                )}

                                {box.quantity > 1 && (
                                  <span
                                    className="explorer-qty"
                                    title={`${box.quantity} print copies in 3MF / slicer export`}
                                    aria-label={`${box.quantity} print copies`}
                                  >
                                    ×{box.quantity}
                                  </span>
                                )}

                                {folder.isActive && !folder.readOnly && (
                                  <div className="explorer-row-actions" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      type="button"
                                      className="explorer-row-btn"
                                      title="Box actions"
                                      aria-label={`Actions for ${box.name}`}
                                      onClick={(e) => {
                                        const pos = menuPosition(e.currentTarget, 186, 168);
                                        setMenu((cur) =>
                                          cur?.kind === 'box' && cur.boxId === box.id
                                            ? null
                                            : { kind: 'box', projectKey: folder.key, boxId: box.id, ...pos },
                                        );
                                      }}
                                    >
                                      ⋯
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {signedIn && cloudLoading && cloudProjects.length === 0 && (
                <div className="explorer-empty">Loading cloud projects…</div>
              )}
            </div>

            {CLOUD_ENABLED && (
              <div className="explorer-footer">
                {signedIn ? (
                  <>
                    <button
                      type="button"
                      className="ghost"
                      disabled={busyKey === '__import__'}
                      onClick={() => importInputRef.current?.click()}
                    >
                      {busyKey === '__import__' ? 'Importing…' : 'Import…'}
                    </button>
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".json,.3mf,application/json,model/3mf"
                      hidden
                      onChange={(e) => {
                        void handleImportCloudFile(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    {cloudProjects.length > 0 && (
                      <button
                        type="button"
                        className="ghost"
                        disabled={exportingAll}
                        onClick={() => void handleDownloadAll()}
                      >
                        {exportingAll ? 'Exporting…' : 'Export all (.zip)'}
                      </button>
                    )}
                  </>
                ) : (
                  <span className="explorer-footer-hint">Local device · Sign in for cloud projects</span>
                )}
              </div>
            )}
          </>
        )}

        {mode === 'floating' && !collapsed && (
          <div
            className="explorer-resize-float"
            aria-label="Resize floating panel"
            onPointerDown={onFloatResizePointerDown}
          />
        )}
      </aside>

      {menu && activeFolderForMenu && (
        <div
          ref={menuRef}
          className="chip-menu explorer-menu"
          role="menu"
          style={{ top: menu.top, left: menu.left }}
        >
          {menu.kind === 'add-box' && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  addBox('blank');
                  setMenu(null);
                }}
              >
                Blank box
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  addBox('duplicate');
                  setMenu(null);
                }}
              >
                Duplicate current box
              </button>
            </>
          )}

          {menu.kind === 'folder' && (
            <>
              {!activeFolderForMenu.isActive && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    openFolder(activeFolderForMenu);
                  }}
                >
                  Open project
                </button>
              )}

              {activeFolderForMenu.isActive && !activeFolderForMenu.readOnly && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={project.boxes.length >= MAX_BOXES}
                    onClick={() => {
                      addBox('blank');
                      setMenu(null);
                    }}
                  >
                    New blank box
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={project.boxes.length >= MAX_BOXES}
                    onClick={() => {
                      addBox('duplicate');
                      setMenu(null);
                    }}
                  >
                    Duplicate active box
                  </button>
                </>
              )}

              {activeFolderForMenu.kind !== 'shared' && !activeFolderForMenu.readOnly && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    setRenameDraft(activeFolderForMenu.name);
                    setRenameTarget({
                      kind: 'project',
                      key: activeFolderForMenu.key,
                      id: activeFolderForMenu.kind === 'cloud' ? activeFolderForMenu.id : undefined,
                    });
                  }}
                >
                  Rename project
                </button>
              )}

              {activeFolderForMenu.isActive && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    downloadBlob(
                      JSON.stringify(project, null, 2),
                      projectFilename(project.name),
                      'application/json',
                    );
                  }}
                >
                  Export .boxsmith.json
                </button>
              )}

              {activeFolderForMenu.kind === 'local' && signedIn && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    if (!activeFolderForMenu.isActive) {
                      navigate('/');
                    } else {
                      void saveToAccount();
                    }
                  }}
                >
                  {activeFolderForMenu.isActive ? 'Save to account' : 'Open to save to account'}
                </button>
              )}

              {activeFolderForMenu.kind === 'cloud' && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const { id, name } = activeFolderForMenu;
                      setMenu(null);
                      void handleDuplicateCloud(id, name);
                    }}
                  >
                    Duplicate project
                  </button>
                  {activeFolderForMenu.shareId ? (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const { id, name, shareId } = activeFolderForMenu;
                          setMenu(null);
                          void handleShareCloud(id, name, shareId);
                        }}
                      >
                        Copy share link
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const { id, name } = activeFolderForMenu;
                          setMenu(null);
                          void handleStopShareCloud(id, name);
                        }}
                      >
                        Stop sharing
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const { id, name } = activeFolderForMenu;
                        setMenu(null);
                        void handleShareCloud(id, name, null);
                      }}
                    >
                      Share link…
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="chip-menu-danger"
                    onClick={() => {
                      const { id, name } = activeFolderForMenu;
                      setMenu(null);
                      void handleDeleteCloud(id, name);
                    }}
                  >
                    Delete project
                  </button>
                </>
              )}
            </>
          )}

          {menu.kind === 'box' && (() => {
            const box = project.boxes.find((b) => b.id === menu.boxId);
            if (!box) return null;
            const atLimit = project.boxes.length >= MAX_BOXES;
            return (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    setRenameDraft(box.name);
                    setRenameTarget({ kind: 'box', id: box.id });
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={atLimit}
                  onClick={() => {
                    const copyName = cutName(`${box.name} copy`, BOX_NAME_MAX) || 'Box';
                    const params = box.id === activeId ? useBoxStore.getState().params : box.params;
                    addBoxWithParams(params, copyName);
                    setMenu(null);
                  }}
                >
                  Duplicate
                </button>
                <div className="chip-menu-qty">
                  <div className="chip-menu-qty-label">
                    <span>Print copies</span>
                    <span className="chip-menu-sub">Laid out in 3MF / slicer</span>
                  </div>
                  <div className="chip-menu-qty-ctrl">
                    <button
                      type="button"
                      aria-label="Decrease print copies"
                      disabled={box.quantity <= 1}
                      onClick={() => setQuantity(box.id, box.quantity - 1)}
                    >
                      −
                    </button>
                    <span>{box.quantity}</span>
                    <button
                      type="button"
                      aria-label="Increase print copies"
                      disabled={box.quantity >= MAX_QUANTITY}
                      onClick={() => setQuantity(box.id, box.quantity + 1)}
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
                    setMenu(null);
                    if (confirm(`Delete "${box.name}"?`)) removeBox(box.id);
                  }}
                >
                  Delete
                </button>
              </>
            );
          })()}
        </div>
      )}
    </>
  );
}
