import { useBoxStore } from './store/useBoxStore';
import { useSyncStore } from './cloud/sync';
import { Panel } from './ui/panel/Panel';
import { Viewport } from './ui/viewer/Viewport';
import { Toolbar } from './ui/Toolbar';
import { CloudLayer } from './ui/project/CloudLayer';
import { useEffect } from 'react';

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
          <span title="Solid-model volume of the box and lid. Actual filament use depends on slicer settings."><b>Material</b> {((s.volume + s.lidVolume) / 1000).toFixed(1)} cm³ ≈ {(((s.volume + s.lidVolume) / 1000) * 1.24).toFixed(0)} g PLA{s.lidVolume > 0 && ` (lid ${(s.lidVolume / 1000).toFixed(1)} cm³)`}</span>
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
  const undo = useBoxStore((s) => s.undo);
  const redo = useBoxStore((s) => s.redo);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range') return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (useSyncStore.getState().shared !== null) return;
      const k = e.key.toLowerCase();
      if (k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (k === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);
  return (
    <div className="app">
      <Toolbar />
      <Panel />
      <Viewport />
      <StatusBar />
      <CloudLayer />
    </div>
  );
}
