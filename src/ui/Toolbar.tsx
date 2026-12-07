import { useRef, useState } from 'react';
import { useBoxStore } from '../store/useBoxStore';
import { DEFAULT_PARAMS, parseParams } from '../model/schema';
import { DESIGN_PRESETS } from '../model/presets';
import { shareUrl } from '../model/urlState';
import { encodeStl } from '../export/stl';
import { encodeThreeMfObjects } from '../export/threemf';
import { downloadBlob, exportFilename } from '../export/download';

export function Toolbar() {
  const result = useBoxStore((s) => s.build.result);
  const params = useBoxStore((s) => s.params);
  const load = useBoxStore((s) => s.load);
  const undo = useBoxStore((s) => s.undo);
  const redo = useBoxStore((s) => s.redo);
  const canUndo = useBoxStore((s) => s.history.past.length > 0);
  const canRedo = useBoxStore((s) => s.history.future.length > 0);
  const fileRef = useRef<HTMLInputElement>(null);
  const [toast, setToast] = useState<string | null>(null);
  const say = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2500);
  };

  const exportStl = () => result && downloadBlob(encodeStl(result.positions, result.indices), exportFilename(params, 'stl'), 'model/stl');
  const exportLidStl = () => result?.lid && downloadBlob(encodeStl(result.lid.positions, result.lid.indices), exportFilename(params, 'lid.stl'), 'model/stl');
  const export3mf = () => {
    if (!result) return;
    const place = { x: params.printer.bedX / 2, y: params.printer.bedY / 2 };
    const title = exportFilename(params, '').slice(0, -1);
    const objects = [{ name: title, positions: result.positions, indices: result.indices }];
    if (result.lid) objects.push({ name: `${title} lid`, positions: result.lid.positions, indices: result.lid.indices });
    const data = encodeThreeMfObjects(objects, { title, place });
    downloadBlob(data as BlobPart, exportFilename(params, '3mf'), 'model/3mf');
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
  const openJson = async (f: File | undefined) => {
    if (!f) return;
    try {
      const raw = JSON.parse(await f.text());
      load(parseParams(raw));
      say(`Loaded ${f.name}`);
    } catch {
      say('That file is not a box design');
    }
  };

  return (
    <header className="toolbar">
      <div className="brand">
        <span className="logo" aria-hidden>▢</span> Box Designer
      </div>
      <div className="toolbar-actions">
        <select
          aria-label="Presets"
          value=""
          onChange={(e) => {
            const pr = DESIGN_PRESETS.find((x) => x.id === e.target.value);
            if (pr) load(parseParams({ ...DEFAULT_PARAMS, ...pr.params }));
          }}
        >
          <option value="" disabled>Presets…</option>
          {DESIGN_PRESETS.map((pr) => (
            <option key={pr.id} value={pr.id}>{pr.label}</option>
          ))}
        </select>
        <button className="ghost" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
        <button className="ghost" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷</button>
        <button className="ghost" onClick={() => fileRef.current?.click()}>Open</button>
        <button className="ghost" onClick={saveJson}>Save</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { void openJson(e.target.files?.[0]); e.target.value = ''; }} />
        <button className="ghost" onClick={share}>Share</button>
        <button className="ghost" onClick={() => load(DEFAULT_PARAMS)}>Reset</button>
        <button className="ghost" onClick={exportStl} disabled={!result}>{result?.lid ? 'Box STL' : 'STL'}</button>
        {result?.lid && <button className="ghost" onClick={exportLidStl}>Lid STL</button>}
        <button className="primary" onClick={export3mf} disabled={!result}>Export 3MF</button>
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </header>
  );
}
