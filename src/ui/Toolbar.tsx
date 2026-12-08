import { useRef, useState } from 'react';
import { useBoxStore } from '../store/useBoxStore';
import { DEFAULT_PARAMS, parseParams } from '../model/schema';
import { DESIGN_PRESETS } from '../model/presets';
import { shareUrl } from '../model/urlState';
import { encodeStl } from '../export/stl';
import { centreOnBed, encodeThreeMfObjects, readThreeMfDesign } from '../export/threemf';
import { geometryWorker } from '../worker/client';
import { useViewStore } from '../store/useViewStore';
import { THEMES } from './themes';
import { downloadBlob, exportFilename } from '../export/download';
import { SHARE_ENDPOINT, SLICERS, launchSlicer, uploadForSlicer, type Slicer } from '../export/openInSlicer';
import { OpenInSlicer } from './OpenInSlicer';
import type { BuildResult } from '../geometry/assemble';

export function Toolbar() {
  const result = useBoxStore((s) => s.build.result);
  const params = useBoxStore((s) => s.params);
  const load = useBoxStore((s) => s.load);
  const undo = useBoxStore((s) => s.undo);
  const redo = useBoxStore((s) => s.redo);
  const canUndo = useBoxStore((s) => s.history.past.length > 0);
  const canRedo = useBoxStore((s) => s.history.future.length > 0);
  const themeId = useViewStore((s) => s.themeId);
  const setView = useViewStore((s) => s.set);
  const fileRef = useRef<HTMLInputElement>(null);
  const [toast, setToast] = useState<string | null>(null);
  const say = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2500);
  };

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
  const exportStl = () => withFresh((r) => downloadBlob(encodeStl(r.positions, r.indices), exportFilename(params, 'stl'), 'model/stl'));
  const exportLidStl = () => withFresh((r) => r.lid && downloadBlob(encodeStl(r.lid.positions, r.lid.indices), exportFilename(params, 'lid.stl'), 'model/stl'));
  const build3mf = (r: BuildResult) => {
    const title = exportFilename(params, '').slice(0, -1);
    const objects = [{ name: title, positions: r.positions, indices: r.indices }];
    if (r.lid) objects.push({ name: `${title} lid`, positions: r.lid.positions, indices: r.lid.indices });
    const place = centreOnBed(objects, { x: params.printer.bedX, y: params.printer.bedY });
    return encodeThreeMfObjects(objects, { title, place, design: params });
  };
  const export3mf = () => withFresh((r) => downloadBlob(build3mf(r) as BlobPart, exportFilename(params, '3mf'), 'model/3mf'));
  const openInSlicer = async (slicer: Slicer) => {
    const label = SLICERS.find((x) => x.id === slicer)?.label ?? slicer;
    setBusy(true);
    try {
      const r = await geometryWorker().build(params, 'full');
      const url = await uploadForSlicer(build3mf(r), exportFilename(params, '3mf'));
      launchSlicer(slicer, url);
      say(`Opening ${label}... if nothing happens, check it is installed`);
    } catch (e) {
      say(`Could not open ${label}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const saveJson = () => downloadBlob(JSON.stringify(params, null, 2), exportFilename(params, 'box.json'), 'application/json');
  const share = async () => {
    const url = shareUrl(params);
    history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      say('Share link copied');
    } catch {
      say('Share link is in the address bar');
    }
  };
  /** Open a saved design (.json) or a 3MF exported from Boxsmith, which carries its design settings. */
  const openFile = async (f: File | undefined) => {
    if (!f) return;
    const name = f.name.toLowerCase();
    if (name.endsWith('.stl')) {
      say('STL files only hold the shape — open the saved .json or a 3MF exported from Boxsmith');
      return;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    // A zip (3MF) starts with "PK"; anything else is treated as JSON.
    if (name.endsWith('.3mf') || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
      const read = readThreeMfDesign(bytes);
      if (read.ok) {
        load(read.params);
        say(`Loaded ${f.name}`);
      } else {
        say(read.reason === 'no-design' ? 'This 3MF has no Boxsmith settings — only 3MFs exported from Boxsmith can be reopened' : 'That file is not a 3MF');
      }
      return;
    }
    try {
      const raw = JSON.parse(new TextDecoder().decode(bytes));
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('not a design');
      load(parseParams(raw));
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
          onChange={(e) => {
            const pr = DESIGN_PRESETS.find((x) => x.id === e.target.value);
            if (pr) load(parseParams({ ...DEFAULT_PARAMS, ...pr.params, printer: params.printer }));
          }}
        >
          <option value="" disabled>Presets…</option>
          {DESIGN_PRESETS.map((pr) => (
            <option key={pr.id} value={pr.id}>{pr.label}</option>
          ))}
        </select>
        <select aria-label="Colour theme" className="theme-select" value={themeId} onChange={(e) => setView({ themeId: e.target.value })}>
          {THEMES.map((t) => (
            <option key={t.id} value={t.id}>{t.label}</option>
          ))}
        </select>
        <button className="ghost" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
        <button className="ghost" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷</button>
        <button className="ghost" onClick={() => fileRef.current?.click()} title="Open a saved design (.json) or a 3MF exported from Boxsmith">Open</button>
        <button className="ghost" onClick={saveJson}>Save</button>
        <input ref={fileRef} type="file" accept=".json,.3mf,application/json,model/3mf" hidden onChange={(e) => { void openFile(e.target.files?.[0]); e.target.value = ''; }} />
        <button className="ghost" onClick={share}>Share</button>
        <button className="ghost" onClick={() => load({ ...DEFAULT_PARAMS, printer: params.printer })}>Reset</button>
        <button className="ghost" onClick={exportStl} disabled={!result || busy}>{result?.lid ? 'Box STL' : 'STL'}</button>
        {result?.lid && <button className="ghost" onClick={exportLidStl} disabled={busy}>Lid STL</button>}
        {SHARE_ENDPOINT && <OpenInSlicer onOpen={openInSlicer} disabled={!result || busy} />}
        <button className="primary" onClick={export3mf} disabled={!result || busy}>Export 3MF</button>
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </header>
  );
}
