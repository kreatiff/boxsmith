import { useBoxStore } from '../../store/useBoxStore';
import { useViewStore } from '../../store/useViewStore';
import { NumberField } from './NumberField';

const MODES = [
  ['none', 'No lid'],
  ['friction', 'Friction'],
  ['hinged', 'Hinged'],
] as const;

export function LidSection() {
  const lid = useBoxStore((s) => s.params.lid);
  const set = useBoxStore((s) => s.set);
  const result = useBoxStore((s) => s.build.result);
  const warnings = result?.warnings ?? [];
  const built = result?.lid ?? null;
  const setView = useViewStore((s) => s.set);
  const patch = (p: Partial<typeof lid>) => set('lid', { ...lid, ...p });
  const notes = warnings.filter((w) => w.id.startsWith('lid-') || w.id.startsWith('hinge-'));

  return (
    <>
      <div className="segmented" role="radiogroup" aria-label="Lid type">
        {MODES.map(([m, label]) => (
          <button
            key={m}
            role="radio"
            aria-checked={lid.mode === m}
            className={lid.mode === m ? 'on' : ''}
            onClick={() => {
              patch({ mode: m });
              if (m !== 'none') setView({ lidView: 'closed' });
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {lid.mode === 'none' && <p className="hint">Add a lid that is printed as a separate part. Needs equal wall heights and a flat, rounded, chamfered or stacking-lip rim.</p>}
      {lid.mode !== 'none' && (
        <>
          <NumberField label="Lid thickness" value={lid.thickness} onChange={(v) => patch({ thickness: v })} min={1} max={6} step={0.1} />
          <NumberField label="Rib clearance" value={lid.clearance} onChange={(v) => patch({ clearance: v })} min={0} max={1} step={0.05} hint="Gap between the lid's locating rib and the inside walls. 0.2 suits most printers." />
        </>
      )}
      {lid.mode === 'hinged' && (
        <>
          <div className="subhead">Hinge pin</div>
          <NumberField label="Filament diameter" value={lid.pinDiameter} onChange={(v) => patch({ pinDiameter: v })} min={1} max={4} step={0.05} hint="A piece of filament is the pivot — no printed pin needed." />
          <NumberField label="Pin hole clearance" value={lid.pinClearance} onChange={(v) => patch({ pinClearance: v })} min={0} max={0.8} step={0.05} hint="Extra width of the hole so the lid turns freely. 0.2–0.3 works for most printers." />
          <NumberField label="Hinge segments" unit="" value={lid.knuckles} onChange={(v) => patch({ knuckles: v })} min={3} max={7} step={2} hint="Odd numbers only; more segments make a stronger, wider hinge." />
        </>
      )}
      {built && (
        <p className="hint">
          Lid is exported upside-down next to the box so it prints without supports.
          {lid.mode === 'hinged' && ' Print the box with 3+ perimeters; the pin hole runs sideways.'}
        </p>
      )}
      {notes.map((n) => (
        <p key={n.id} className="hint warning">⚠ {n.message}</p>
      ))}
    </>
  );
}
