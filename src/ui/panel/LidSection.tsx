import { useBoxStore } from '../../store/useBoxStore';
import { useViewStore } from '../../store/useViewStore';
import { NumberField } from './NumberField';

const LATCH_MODES = [
  ['none', 'No latch'],
  ['one', 'One'],
  ['two', 'Two'],
] as const;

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
  const notes = warnings.filter((w) => w.id.startsWith('lid-') || w.id.startsWith('hinge-') || w.id.startsWith('latch-'));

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
      {lid.mode !== 'none' && (
        <>
          <div className="subhead">Latch (front wall)</div>
          <div className="segmented" role="radiogroup" aria-label="Latch">
            {LATCH_MODES.map(([m, label]) => (
              <button
                key={m}
                role="radio"
                aria-checked={lid.latch.mode === m}
                className={lid.latch.mode === m ? 'on' : ''}
                onClick={() => patch({ latch: { ...lid.latch, mode: m } })}
              >
                {label}
              </button>
            ))}
          </div>
          {lid.latch.mode === 'none' && <p className="hint">Snap latches hold the lid shut: a flexing arm on the lid hooks under a small ridge on the front wall.</p>}
          {lid.latch.mode !== 'none' && (
            <>
              <NumberField label="Latch width" value={lid.latch.width} onChange={(v) => patch({ latch: { ...lid.latch, width: v } })} min={5} max={40} step={1} />
              {lid.latch.mode === 'two' && (
                <NumberField label="Distance from middle" value={lid.latch.offset} onChange={(v) => patch({ latch: { ...lid.latch, offset: v } })} min={5} max={300} step={1} hint="How far each latch sits from the centre of the front wall." />
              )}
              <NumberField label="Arm length" value={lid.latch.armLength} onChange={(v) => patch({ latch: { ...lid.latch, armLength: v } })} min={5} max={30} step={1} hint="Longer arms flex more easily and last longer. Pull the tab out to release." />
            </>
          )}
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
