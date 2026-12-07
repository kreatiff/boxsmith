import { useBoxStore } from '../../store/useBoxStore';
import { NumberField } from './NumberField';

const MODES = [
  ['none', 'None'],
  ['one', 'One, middle'],
  ['two', 'Two, spread'],
] as const;

export function NotchSection() {
  const notch = useBoxStore((s) => s.params.notch);
  const set = useBoxStore((s) => s.set);
  const result = useBoxStore((s) => s.build.result);
  const notes = (result?.warnings ?? []).filter((w) => w.id.startsWith('notch-'));
  const patch = (p: Partial<typeof notch>) => set('notch', { ...notch, ...p });

  return (
    <>
      <div className="segmented" role="radiogroup" aria-label="Thumb notches">
        {MODES.map(([m, label]) => (
          <button key={m} role="radio" aria-checked={notch.mode === m} className={notch.mode === m ? 'on' : ''} onClick={() => patch({ mode: m })}>
            {label}
          </button>
        ))}
      </div>
      {notch.mode === 'none' && <p className="hint">Scooped cut-outs in the front wall so a thumb can get under the lid. Works with or without a lid.</p>}
      {notch.mode !== 'none' && (
        <>
          <NumberField label="Notch width" value={notch.width} onChange={(v) => patch({ width: v })} min={6} max={60} step={1} />
          <NumberField label="Notch depth" value={notch.depth} onChange={(v) => patch({ depth: v })} min={1.5} max={30} step={0.5} hint="How far it dips below the wall top. Limited to half the width." />
        </>
      )}
      {notch.mode === 'two' && (
        <NumberField label="Distance from middle" value={notch.offset} onChange={(v) => patch({ offset: v })} min={5} max={200} step={1} hint="Each notch is this far from the centre of the front wall, left and right." />
      )}
      {notes.map((n) => (
        <p key={n.id} className="hint warning">⚠ {n.message}</p>
      ))}
    </>
  );
}
