import { useRef, useState } from 'react';
import { useBoxStore } from '../store/useBoxStore';
import { useProjectStore } from '../store/useProjectStore';
import { DEFAULT_PARAMS, parseParams } from '../model/schema';
import { isNewerFormat, parseProject, projectFromParams } from '../model/project';
import { DESIGN_PRESETS } from '../model/presets';
import { projectShareUrl } from '../model/urlState';
import { currentRoute, navigate } from '../router';
import { encodeStl } from '../export/stl';
import { encodeThreeMfObjects, layoutCopiesOnBed, readThreeMfDesign } from '../export/threemf';
import { geometryWorker } from '../worker/client';
import { useViewStore } from '../store/useViewStore';
import { THEMES } from './themes';
import { downloadBlob, exportFilename, projectFilename } from '../export/download';
import { SHARE_ENDPOINT, SLICERS, launchSlicer, uploadForSlicer, type Slicer } from '../export/openInSlicer';
import { OpenInSlicer } from './OpenInSlicer';
import { AccountMenu } from './account/AccountMenu';
import { useSyncStore } from '../cloud/sync';
import { useExplorerStore } from '../store/useExplorerStore';
import type { BuildResult } from '../geometry/assemble';

/**
 * New project and Open replace the local project, never a cloud or shared one: at `/p/<id>` or `/s/<shareId>` they
 * first go back to `/`. Resolves once the local project is on screen, so a question asked next is about what the user sees.
 */
async function toLocalProject(): Promise<void> {
  if (currentRoute().kind === 'local') return;
  navigate('/');
  // After the next paint; the timer covers a page that is not painting (hidden).
  await new Promise<void>((done) => {
    setTimeout(done, 100);
    requestAnimationFrame(() => setTimeout(done, 0));
  });
}

export function Toolbar() {
  const result = useBoxStore((s) => s.build.result);
  const params = useBoxStore((s) => s.params);
  const load = useBoxStore((s) => s.load);
  const undo = useBoxStore((s) => s.undo);
  const redo = useBoxStore((s) => s.redo);
  const canUndo = useBoxStore((s) => s.history.past.length > 0);
  const canRedo = useBoxStore((s) => s.history.future.length > 0);
  const project = useProjectStore((s) => s.project);
  const activeId = useProjectStore((s) => s.activeId);
  const openProject = useProjectStore((s) => s.openProject);
  const readOnly = useSyncStore((s) => s.shared !== null) || useViewStore((s) => s.preview !== null);
  const themeId = useViewStore((s) => s.themeId);
  const setView = useViewStore((s) => s.set);
  const explorerCollapsed = useExplorerStore((s) => s.collapsed);
  const toggleExplorer = useExplorerStore((s) => s.toggleCollapsed);
  const fileRef = useRef<HTMLInputElement>(null);
  const [toast, setToast] = useState<string | null>(null);
  const say = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2500);
  };

  const activeBox = project.boxes.find((b) => b.id === activeId);
  const activeQty = activeBox?.quantity ?? 1;
  const boxPrefix = project.boxes.length > 1 ? activeBox?.name : undefined;

  const [busy, setBusy] = useState(false);
  /** Exports always rebuild at full quality from the current parameters, never from a preview or stale result. */
  const withFresh = async (fn: (r: BuildResult) => void) => {
    setBusy(true);
    try {
      fn(await geometryWorker().build(params, 'full'));
    } catch (e) {
      say(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const exportStl = () => withFresh((r) => downloadBlob(encodeStl(r.positions, r.indices), exportFilename(params, 'stl', boxPrefix), 'model/stl'));
  const exportLidStl = () => withFresh((r) => r.lid && downloadBlob(encodeStl(r.lid.positions, r.lid.indices), exportFilename(params, 'lid.stl', boxPrefix), 'model/stl'));
  const build3mf = (r: BuildResult) => {
    const title = exportFilename(params, '', boxPrefix).slice(0, -1);
    const objects = [{ name: title, positions: r.positions, indices: r.indices }];
    if (r.lid) objects.push({ name: `${title} lid`, positions: r.lid.positions, indices: r.lid.indices });
    const placements = layoutCopiesOnBed(objects, { x: params.printer.bedX, y: params.printer.bedY }, activeQty);
    return encodeThreeMfObjects(objects, { title, placements, design: params });
  };
  const export3mf = () => withFresh((r) => downloadBlob(build3mf(r) as BlobPart, exportFilename(params, '3mf', boxPrefix), 'model/3mf'));
  const openInSlicer = async (slicer: Slicer) => {
    const label = SLICERS.find((x) => x.id === slicer)?.label ?? slicer;
    setBusy(true);
    try {
      const r = await geometryWorker().build(params, 'full');
      const url = await uploadForSlicer(build3mf(r), exportFilename(params, '3mf', boxPrefix));
      launchSlicer(slicer, url);
      say(`Opening ${label}... if nothing happens, check it is installed`);
    } catch (e) {
      say(`Could not open ${label}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const saveJson = () => downloadBlob(JSON.stringify(project, null, 2), projectFilename(project.name), 'application/json');
  const share = async () => {
    const route = currentRoute();
    if (route.kind === 'shared') {
      const url = location.href;
      try {
        await navigator.clipboard.writeText(url);
        say('Share link copied');
      } catch {
        prompt('Copy this share link:', url);
      }
      return;
    }
    // A link to `/`: the design travels in the link itself, whichever project it came from.
    const onCloud = route.kind === 'cloud';
    const url = projectShareUrl(project, onCloud ? `${location.origin}/` : undefined);
    // At `/` the address bar holds the link too; a cloud project's address stays as it is.
    if (!onCloud) history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      say('Share link copied');
    } catch {
      if (!onCloud) say('Share link is in the address bar');
      else prompt('Copy this share link:', url);
    }
  };
  /** Open a saved project (.boxsmith.json / .json) or a 3MF exported from Boxsmith, which carries its design settings. */
  const openFile = async (f: File | undefined) => {
    if (!f) return;
    const name = f.name.toLowerCase();
    if (name.endsWith('.stl')) {
      say('STL files only hold the shape — open a saved .boxsmith.json, .json or a 3MF exported from Boxsmith');
      return;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    // A zip (3MF) starts with "PK"; anything else is treated as JSON.
    if (name.endsWith('.3mf') || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
      const read = readThreeMfDesign(bytes);
      if (read.ok) {
        await toLocalProject();
        openProject(projectFromParams(read.params));
        say(`Loaded ${f.name}`);
      } else {
        say(read.reason === 'no-design' ? 'This 3MF has no Boxsmith settings — only 3MFs exported from Boxsmith can be reopened' : 'That file is not a 3MF');
      }
      return;
    }
    try {
      const raw = JSON.parse(new TextDecoder().decode(bytes));
      if (isNewerFormat(raw)) {
        say('That file was saved by a newer version of Boxsmith');
        return;
      }
      const parsed = parseProject(raw);
      if (!parsed) throw new Error('not a design');
      await toLocalProject();
      openProject(parsed);
      say(`Loaded ${f.name}`);
    } catch {
      say('That file is not a box design');
    }
  };

  return (
    <header className="toolbar">
      <div className="brand">
        <svg className="logo" viewBox="0 0 24 24" aria-hidden>
          <path d="M3 8.5 12 4l9 4.5v9L12 22l-9-4.5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M3 8.5 12 13l9-4.5M12 13v9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
        Boxsmith
      </div>
      <div className="toolbar-actions">
        <select
          aria-label="Presets"
          value=""
          disabled={readOnly}
          onChange={(e) => {
            if (e.target.value === '__new__') {
              void (async () => {
                await toLocalProject();
                if (useProjectStore.getState().project.boxes.length > 1 && !confirm('Start a new project? Your current boxes will be replaced.')) return;
                openProject(projectFromParams({ ...DEFAULT_PARAMS, printer: useBoxStore.getState().params.printer }));
              })();
              return;
            }
            const pr = DESIGN_PRESETS.find((x) => x.id === e.target.value);
            if (pr) load(parseParams({ ...DEFAULT_PARAMS, ...pr.params, printer: params.printer }));
          }}
        >
          <option value="" disabled>Presets…</option>
          <option value="__new__">New project</option>
          <optgroup label="Box presets">
            {DESIGN_PRESETS.map((pr) => (
              <option key={pr.id} value={pr.id}>{pr.label}</option>
            ))}
          </optgroup>
        </select>
        <select aria-label="Colour theme" className="theme-select" value={themeId} onChange={(e) => setView({ themeId: e.target.value })}>
          {THEMES.map((t) => (
            <option key={t.id} value={t.id}>{t.label}</option>
          ))}
        </select>
        <button className="ghost" onClick={undo} disabled={readOnly || !canUndo} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
        <button className="ghost" onClick={redo} disabled={readOnly || !canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷</button>
        <button className="ghost" onClick={() => fileRef.current?.click()} title="Open a saved project (.boxsmith.json), box (.json) or a 3MF exported from Boxsmith">Open</button>
        <button className="ghost" onClick={saveJson} title="Save project as .boxsmith.json">Save</button>
        <input ref={fileRef} type="file" accept=".json,.3mf,application/json,model/3mf" hidden onChange={(e) => { void openFile(e.target.files?.[0]); e.target.value = ''; }} />
        <button className="ghost" onClick={share} title="Copy a share link for the whole project">Share</button>
        <button className="ghost" disabled={readOnly} onClick={() => load({ ...DEFAULT_PARAMS, printer: params.printer })} title="Reset the active box to defaults">Reset</button>
        <button className="ghost" onClick={exportStl} disabled={!result || busy}>{result?.lid ? 'Box STL' : 'STL'}</button>
        {result?.lid && <button className="ghost" onClick={exportLidStl} disabled={busy}>Lid STL</button>}
        {SHARE_ENDPOINT && <OpenInSlicer onOpen={openInSlicer} disabled={!result || busy} quantity={activeQty} />}
        <button
          className="primary"
          onClick={export3mf}
          disabled={!result || busy}
          title={
            activeQty > 1
              ? `Export ${activeQty} print copies laid out on the build plate as 3MF`
              : 'Export as 3MF (adjust Print copies on the active box to lay out multiple copies)'
          }
        >
          {activeQty > 1 ? `Export 3MF (×${activeQty})` : 'Export 3MF'}
        </button>
        <button
          type="button"
          className={`ghost explorer-toolbar-btn${!explorerCollapsed ? ' on' : ''}`}
          aria-label="Toggle projects panel"
          aria-pressed={!explorerCollapsed}
          title={explorerCollapsed ? 'Show projects panel' : 'Hide projects panel'}
          onClick={toggleExplorer}
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <rect x="2" y="2.8" width="12" height="10.4" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M10 2.8v10.4" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
        <AccountMenu />
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </header>
  );
}
