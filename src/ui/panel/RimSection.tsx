import { useBoxStore } from '../../store/useBoxStore';
import { NumberField } from './NumberField';

const STYLES = [
  ['flat', 'Flat'],
  ['rounded', 'Rounded'],
  ['chamfer', 'Chamfer'],
  ['bead', 'Bead'],
] as const;

export function RimSection() {
  const rim = useBoxStore((s) => s.params.rim);
  const set = useBoxStore((s) => s.set);
  const printer = useBoxStore((s) => s.params.printer);
  return (
    <>
      <div className="segmented" role="radiogroup" aria-label="Rim style">
        {STYLES.map(([m, label]) => (
          <button key={m} role="radio" aria-checked={rim.style === m} className={rim.style === m ? 'on' : ''} onClick={() => set('rim', { ...rim, style: m, size: m === 'bead' && rim.size < 2 ? 3.2 : rim.size })}>
            {label}
          </button>
        ))}
      </div>
      {rim.style !== 'flat' && (
        <NumberField
          label={rim.style === 'bead' ? 'Bead diameter' : rim.style === 'chamfer' ? 'Bevel size' : 'Rounding radius'}
          value={rim.size}
          onChange={(v) => set('rim', { ...rim, size: v })}
          min={0.2}
          max={rim.style === 'bead' ? 12 : 4}
          step={0.1}
          hint={rim.style === 'bead' ? 'A rolled lip that overhangs both faces. Bigger than ~2× the wall may need supports.' : 'Limited to half the wall thickness.'}
        />
      )}

      <div className="subhead">Printer bed</div>
      <NumberField label="Bed width (X)" value={printer.bedX} onChange={(v) => set('printer', { ...printer, bedX: v })} min={50} max={600} step={1} />
      <NumberField label="Bed depth (Y)" value={printer.bedY} onChange={(v) => set('printer', { ...printer, bedY: v })} min={50} max={600} step={1} />
      <NumberField label="Max height (Z)" value={printer.bedZ} onChange={(v) => set('printer', { ...printer, bedZ: v })} min={50} max={600} step={1} />
    </>
  );
}
