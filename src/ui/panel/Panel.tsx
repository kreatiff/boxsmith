import { useState, type ReactNode } from 'react';
import { useSyncStore } from '../../cloud/sync';
import { useBoxStore } from '../../store/useBoxStore';
import { useViewStore } from '../../store/useViewStore';
import { NumberField } from './NumberField';
import { WALL_IDS } from '../../model/schema';
import { WallHeightsSection } from './WallHeightsSection';
import { DividersSection } from './DividersSection';
import { RimSection } from './RimSection';
import { LidSection } from './LidSection';
import { ProjectBar } from '../project/ProjectBar';

const ICONS = {
  dimensions: 'M4 6v12M20 6v12M4 12h16M7.5 8.5 4 12l3.5 3.5M16.5 8.5 20 12l-3.5 3.5',
  heights: 'M3 20h5v-6h5V9h4V4h4',
  dividers: 'M4 4h16v16H4zM12 4v16M4 12h16',
  lid: 'M3 8h18v3.5H3zM5 11.5V20h14v-8.5M10 15h4',
  rim: 'M4 7c0-2.2 16-2.2 16 0v10c0 2.2-16 2.2-16 0zM4 7c0 2.2 16 2.2 16 0',
  corners: 'M4 20v-7a9 9 0 0 1 9-9h7',
} as const;
type IconName = keyof typeof ICONS;
/** Which theme hue (--tone-N, see ui/themes.ts) each section's icon uses. */
const TONES: Record<IconName, string> = {
  dimensions: 'var(--tone-0)',
  heights: 'var(--tone-1)',
  dividers: 'var(--tone-2)',
  lid: 'var(--tone-3)',
  rim: 'var(--tone-4)',
  corners: 'var(--tone-5)',
};

function Section({ id, title, summary, icon, open, onToggle, children }: { id: string; title: string; summary: string; icon: IconName; open: boolean; onToggle: (id: string) => void; children: ReactNode }) {
  return (
    <details className="section" open={open}>
      <summary
        onClick={(e) => {
          e.preventDefault();
          onToggle(id);
        }}
      >
        <span className="section-icon" aria-hidden style={{ ['--tone' as string]: TONES[icon] }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d={ICONS[icon]} />
          </svg>
        </span>
        <span className="section-text">
          <span className="section-title">{title}</span>
          {!open && <span className="section-sub">{summary}</span>}
        </span>
      </summary>
      <div className="section-body">{children}</div>
    </details>
  );
}

const mm = (v: number) => `${+v.toFixed(2)}`;
const count = (d: { mode: string; count?: number; positions?: number[] }) => (d.mode === 'count' ? d.count ?? 0 : d.positions?.length ?? 0);

export function Panel() {
  const p = useBoxStore((s) => s.params);
  const set = useBoxStore((s) => s.set);
  const setAllHeights = useBoxStore((s) => s.setAllHeights);
  const readOnly = useSyncStore((s) => s.shared !== null) || useViewStore((s) => s.preview !== null);

  // Accordion: one section open at a time; clicking the open one closes it.
  const [openId, setOpenId] = useState<string | null>('dimensions');
  const toggle = (id: string) => setOpenId((cur) => (cur === id ? null : id));

  const walls = WALL_IDS.map((id) => p.walls[id]);
  const uniform = walls.every((w) => w.mode === 'flat' && w.height === (walls[0].mode === 'flat' ? walls[0].height : NaN));
  const height = walls.reduce((m, w) => Math.max(m, w.mode === 'flat' ? w.height : w.mode === 'slope' ? Math.max(w.start, w.end) : 0), 0);

  const nx = count(p.dividers.x);
  const ny = count(p.dividers.y);
  const sums = {
    dimensions: `${mm(p.width)} × ${mm(p.depth)} × ${mm(height || 50)} mm`,
    heights: uniform ? `Flat, ${mm(height)} mm` : 'Custom per wall',
    dividers: nx + ny === 0 ? 'None' : `${nx} across, ${ny} along`,
    lid:
      p.lid.mode === 'none'
        ? 'No lid'
        : [p.lid.mode === 'hinged' ? 'Hinged' : 'Friction fit', p.lid.latch.mode !== 'none' && 'latches', p.lid.magnet.mode !== 'none' && 'magnets'].filter(Boolean).join(', '),
    rim: `${
      p.rim.style === 'lip'
        ? p.rim.size === 0
          ? p.rim.recess !== undefined
            ? `Recess only ${mm(p.rim.recess)} mm`
            : 'Flat rim'
          : `Stack lip ${mm(p.rim.size)}${p.rim.recess !== undefined ? `, recess ${mm(p.rim.recess)}` : ''} mm`
        : `${p.rim.style[0].toUpperCase()}${p.rim.style.slice(1)} rim`
    }, ${p.printer.bedX}×${p.printer.bedY} bed`,
    corners: `${mm(p.wallThickness)} mm walls, ${mm(p.cornerRadius)} mm corners`,
  };
  const sec = (id: keyof typeof sums, title: string) => ({ id, title, icon: id as IconName, summary: sums[id], open: openId === id, onToggle: toggle });

  return (
    <aside className="panel">
      <ProjectBar />
      <fieldset className="panel-fields" disabled={readOnly}>
        <Section {...sec('dimensions', 'Dimensions')}>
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

      <Section {...sec('heights', 'Wall heights')}>
        <WallHeightsSection />
      </Section>

      <Section {...sec('dividers', 'Dividers')}>
        <DividersSection />
      </Section>

      <Section {...sec('lid', 'Lid')}>
        <LidSection />
      </Section>

      <Section {...sec('rim', 'Rim & printer')}>
        <RimSection />
      </Section>

      <Section {...sec('corners', 'Walls & corners')}>
        <NumberField label="Wall thickness" value={p.wallThickness} onChange={(v) => set('wallThickness', v)} min={0.4} max={10} step={0.05} hint="Tip: use a multiple of your nozzle width, e.g. 1.6 = 4 × 0.4." />
        <NumberField label="Floor thickness" value={p.floorThickness} onChange={(v) => set('floorThickness', v)} min={0.4} max={10} step={0.05} />
        <NumberField label="Corner radius" value={p.cornerRadius} onChange={(v) => set('cornerRadius', v)} min={0} max={100} step={0.5} />
        <NumberField label="Bottom chamfer" value={p.bottomChamfer} onChange={(v) => set('bottomChamfer', v)} min={0} max={3} step={0.05} hint="Small bevel on the bottom edge to hide the squashed first layer (elephant's foot)." />
      </Section>
      </fieldset>
    </aside>
  );
}
