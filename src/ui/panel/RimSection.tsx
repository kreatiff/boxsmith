import { useEffect, useRef } from 'react';
import { useBoxStore } from '../../store/useBoxStore';
import { NumberField } from './NumberField';

const STYLES = [
  ['flat', 'Flat'],
  ['rounded', 'Rounded'],
  ['chamfer', 'Chamfer'],
  ['bead', 'Bead'],
  ['lip', 'Stack lip'],
] as const;

export function RimSection() {
  const rim = useBoxStore((s) => s.params.rim);
  const interacting = useBoxStore((s) => s.interacting);
  const set = useBoxStore((s) => s.set);
  const printer = useBoxStore((s) => s.params.printer);
  const lastLipRef = useRef(rim.size >= 0.2 ? rim.size : 1.2);
  useEffect(() => {
    if (!interacting && rim.size >= 0.2) lastLipRef.current = rim.size;
  }, [interacting, rim.size]);

  const selectStyle = (m: (typeof STYLES)[number][0]) => {
    if (rim.style === m) return;
    let size = rim.size;
    if (m === 'bead') size = rim.size < 2 ? 3.2 : rim.size;
    else if (m === 'lip') size = rim.size === 0 ? (rim.recess !== undefined ? 0 : 1.2) : Math.min(rim.size, 1.2);
    else if (m === 'rounded' || m === 'chamfer') size = rim.size < 0.2 ? 1 : rim.size;
    set('rim', { ...rim, style: m, size });
  };

  return (
    <>
      <div className="segmented" role="radiogroup" aria-label="Rim style">
        {STYLES.map(([m, label]) => (
          <button key={m} role="radio" aria-checked={rim.style === m} className={rim.style === m ? 'on' : ''} onClick={() => selectStyle(m)}>
            {label}
          </button>
        ))}
      </div>
      {rim.style !== 'flat' && rim.style !== 'lip' && (
        <NumberField
          label={rim.style === 'bead' ? 'Bead diameter' : rim.style === 'chamfer' ? 'Bevel size' : 'Rounding radius'}
          value={rim.size}
          onChange={(v) => set('rim', { ...rim, size: v })}
          min={0.2}
          max={rim.style === 'bead' ? 12 : 4}
          step={0.1}
          hint={
            rim.style === 'bead'
              ? 'A rolled lip that overhangs both faces. Bigger than ~2× the wall may need supports.'
              : 'Limited to half the wall thickness.'
          }
        />
      )}
      {rim.style === 'lip' && (
        <>
          <div className="subhead">Top lip</div>
          <div className="segmented" role="radiogroup" aria-label="Top lip">
            <button
              role="radio"
              aria-checked={rim.size > 0}
              className={rim.size > 0 ? 'on' : ''}
              onClick={() => rim.size === 0 && set('rim', { ...rim, size: rim.recess ?? lastLipRef.current })}
            >
              On
            </button>
            <button
              role="radio"
              aria-checked={rim.size === 0}
              className={rim.size === 0 ? 'on' : ''}
              onClick={() =>
                rim.size > 0 &&
                set('rim', {
                  ...rim,
                  size: 0,
                  recess: rim.recess ?? (rim.size >= 0.2 ? rim.size : lastLipRef.current),
                })
              }
            >
              Off (recess only)
            </button>
          </div>
          {rim.size > 0 ? (
            <NumberField
              label="Lip height"
              value={rim.size}
              onChange={(v) =>
                set(
                  'rim',
                  v === 0
                    ? {
                        ...rim,
                        size: 0,
                        recess: rim.recess ?? (!interacting && rim.size >= 0.2 ? rim.size : lastLipRef.current),
                      }
                    : { ...rim, size: v },
                )
              }
              min={0}
              max={6}
              step={0.1}
              hint="Raised tongue on top of each wall; a recess under the walls takes the lip of the box below, so identical boxes stack and stay put. Needs walls of ~2.4 mm or more and a floor over 0.8 mm. Overall height grows by the lip height."
            />
          ) : (
            <p className="hint">No raised lip on top — flat wall tops with a recess underneath so this box stacks on top of one with a lip.</p>
          )}
          <div className="subhead">Recess underneath</div>
          {rim.size > 0 ? (
            <>
              <div className="segmented" role="radiogroup" aria-label="Recess depth">
                <button role="radio" aria-checked={rim.recess === undefined} className={rim.recess === undefined ? 'on' : ''} onClick={() => set('rim', { ...rim, recess: undefined })}>
                  Match lip
                </button>
                <button role="radio" aria-checked={rim.recess !== undefined} className={rim.recess !== undefined ? 'on' : ''} onClick={() => rim.recess === undefined && set('rim', { ...rim, recess: rim.size })}>
                  Custom depth
                </button>
              </div>
              {rim.recess !== undefined && (
                <NumberField
                  label="Recess depth"
                  value={rim.recess}
                  onChange={(v) => set('rim', { ...rim, recess: v })}
                  min={0.2}
                  max={6}
                  step={0.1}
                  hint="How far up the recess under the walls goes. Deeper than the lip gives the lip room to spare; shallower leaves a gap between stacked boxes. Limited by the floor thickness."
                />
              )}
              <NumberField label="Fit clearance" value={rim.clearance} onChange={(v) => set('rim', { ...rim, clearance: v })} min={0} max={0.6} step={0.05} hint="Gap between tongue and groove. 0.2 suits most FDM printers; raise it if boxes bind." />
            </>
          ) : (
            <NumberField
              label="Recess depth"
              value={rim.recess ?? 0}
              onChange={(v) => set('rim', { ...rim, recess: v })}
              min={0.2}
              max={6}
              step={0.1}
              hint="How far up the recess under the walls goes to receive the lip of the box below. Limited by the floor thickness."
            />
          )}
        </>
      )}

      <div className="subhead">Printer bed</div>
      <NumberField label="Bed width (X)" value={printer.bedX} onChange={(v) => set('printer', { ...printer, bedX: v })} min={50} max={600} step={1} />
      <NumberField label="Bed depth (Y)" value={printer.bedY} onChange={(v) => set('printer', { ...printer, bedY: v })} min={50} max={600} step={1} />
      <NumberField label="Max height (Z)" value={printer.bedZ} onChange={(v) => set('printer', { ...printer, bedZ: v })} min={50} max={600} step={1} />
    </>
  );
}
