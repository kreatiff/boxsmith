import type { ReactNode } from 'react';
import { useBoxStore } from '../../store/useBoxStore';
import { NumberField } from './NumberField';
import { WALL_IDS } from '../../model/schema';
import { WallHeightsSection } from './WallHeightsSection';
import { DividersSection } from './DividersSection';
import { RimSection } from './RimSection';
import { LidSection } from './LidSection';
import { NotchSection } from './NotchSection';

function Section({ title, children, open = true }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="section" open={open}>
      <summary>{title}</summary>
      <div className="section-body">{children}</div>
    </details>
  );
}

export function Panel() {
  const p = useBoxStore((s) => s.params);
  const set = useBoxStore((s) => s.set);
  const setAllHeights = useBoxStore((s) => s.setAllHeights);

  const walls = WALL_IDS.map((id) => p.walls[id]);
  const uniform = walls.every((w) => w.mode === 'flat' && w.height === (walls[0].mode === 'flat' ? walls[0].height : NaN));
  const height = walls.reduce((m, w) => Math.max(m, w.mode === 'flat' ? w.height : w.mode === 'slope' ? Math.max(w.start, w.end) : 0), 0);

  return (
    <aside className="panel">
      <Section title="Dimensions">
        <div className="segmented" role="radiogroup" aria-label="Dimensions measure">
          {(['outer', 'inner'] as const).map((m) => (
            <button key={m} role="radio" aria-checked={p.dimensionMode === m} className={p.dimensionMode === m ? 'on' : ''} onClick={() => set('dimensionMode', m)}>
              {m === 'outer' ? 'Outside' : 'Inside'}
            </button>
          ))}
        </div>
        <NumberField label="Width (X)" value={p.width} onChange={(v) => set('width', v)} min={5} max={400} step={0.5} />
        <NumberField label="Depth (Y)" value={p.depth} onChange={(v) => set('depth', v)} min={5} max={400} step={0.5} />
        <NumberField
          label="Height"
          value={height || 50}
          onChange={setAllHeights}
          min={2}
          max={300}
          step={0.5}
          hint={uniform ? 'Outside height, including the floor.' : 'Walls have individual heights — moving this makes them all flat again.'}
        />
      </Section>

      <Section title="Wall heights">
        <WallHeightsSection />
      </Section>

      <Section title="Dividers">
        <DividersSection />
      </Section>

      <Section title="Lid">
        <LidSection />
      </Section>

      <Section title="Thumb notches">
        <NotchSection />
      </Section>

      <Section title="Rim & printer">
        <RimSection />
      </Section>

      <Section title="Walls & corners">
        <NumberField label="Wall thickness" value={p.wallThickness} onChange={(v) => set('wallThickness', v)} min={0.4} max={10} step={0.05} hint="Tip: use a multiple of your nozzle width, e.g. 1.6 = 4 × 0.4." />
        <NumberField label="Floor thickness" value={p.floorThickness} onChange={(v) => set('floorThickness', v)} min={0.4} max={10} step={0.05} />
        <NumberField label="Corner radius" value={p.cornerRadius} onChange={(v) => set('cornerRadius', v)} min={0} max={100} step={0.5} />
        <NumberField label="Bottom chamfer" value={p.bottomChamfer} onChange={(v) => set('bottomChamfer', v)} min={0} max={3} step={0.05} hint="Small bevel on the bottom edge to hide the squashed first layer (elephant's foot)." />
      </Section>
    </aside>
  );
}
