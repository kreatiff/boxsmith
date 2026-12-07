import { useBoxStore } from './store/useBoxStore';
import { Panel } from './ui/panel/Panel';
import { Viewport } from './ui/viewer/Viewport';
import { encodeStl } from './export/stl';
import { downloadBlob, exportFilename } from './export/download';

function Toolbar() {
  const result = useBoxStore((s) => s.build.result);
  const params = useBoxStore((s) => s.params);
  const reset = useBoxStore((s) => s.reset);

  const exportStl = () => {
    if (!result) return;
    downloadBlob(encodeStl(result.positions, result.indices), exportFilename(params, 'stl'), 'model/stl');
  };

  return (
    <header className="toolbar">
      <div className="brand">
        <span className="logo" aria-hidden>▢</span> Box Designer
      </div>
      <div className="toolbar-actions">
        <button className="ghost" onClick={reset}>Reset to defaults</button>
        <button className="primary" onClick={exportStl} disabled={!result}>Export STL</button>
      </div>
    </header>
  );
}

function StatusBar() {
  const build = useBoxStore((s) => s.build);
  const s = build.result?.stats;
  const warnings = build.result?.warnings ?? [];
  const f = (n: number) => n.toFixed(1);
  return (
    <footer className="statusbar" aria-live="polite">
      {s ? (
        <>
          <span><b>Outside</b> {f(s.outer.w)} × {f(s.outer.d)} × {f(s.outer.h)} mm</span>
          <span><b>Inside</b> {f(s.inner.w)} × {f(s.inner.d)} mm</span>
          <span title="Solid-model volume. Actual filament use depends on slicer settings."><b>Material</b> {(s.volume / 1000).toFixed(1)} cm³ ≈ {((s.volume / 1000) * 1.24).toFixed(0)} g PLA</span>
          <span className="muted">{s.triangles.toLocaleString()} triangles</span>
        </>
      ) : (
        <span className="muted">Loading geometry engine…</span>
      )}
      <span className="spacer" />
      {build.status === 'building' && <span className="muted">Updating…</span>}
      {build.status === 'error' && <span className="error">⚠ {build.error}</span>}
      {warnings.map((w) => (
        <span key={w.id} className="warning" title={w.message}>⚠ {w.message}</span>
      ))}
    </footer>
  );
}

export function App() {
  return (
    <div className="app">
      <Toolbar />
      <Panel />
      <Viewport />
      <StatusBar />
    </div>
  );
}
