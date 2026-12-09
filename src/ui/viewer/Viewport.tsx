import { Canvas } from '@react-three/fiber';
import { GizmoHelper, GizmoViewport, Grid, Html, OrbitControls } from '@react-three/drei';
import { useEffect, useMemo, useRef, type ComponentRef, type ReactNode } from 'react';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Gap, Measurements } from '../../geometry/measure';
import { useBoxStore } from '../../store/useBoxStore';
import { useViewStore } from '../../store/useViewStore';
import { HistoryPanel } from '../history/HistoryPanel';
import { VersionBanner } from '../history/VersionBanner';
import { findTheme, resolveTheme } from '../themes';

type OrbitControlsImpl = ComponentRef<typeof OrbitControls>;

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

/** Viewport colours for the active theme. */
function useColors() {
  const id = useViewStore((s) => s.themeId);
  return useMemo(() => resolveTheme(findTheme(id)), [id]);
}

/** Section-view plane shared by the box and the lid (clipping planes work in world space). */
function useClipping() {
  const axis = useViewStore((s) => s.section.axis);
  const pos = useViewStore((s) => s.section.pos);
  return useMemo(() => {
    if (!axis) return [];
    // Keep the half with the smaller coordinate; the cut face is what you inspect.
    const n = axis === 'x' ? new THREE.Vector3(-1, 0, 0) : new THREE.Vector3(0, 1, 0);
    return [new THREE.Plane(n, axis === 'x' ? pos : -pos)];
  }, [axis, pos]);
}

/** Build a render geometry from a mesh and free its GPU buffers when it is replaced or unmounted. */
function useMeshGeometry(mesh: { positions: Float32Array; indices: Uint32Array } | null) {
  const geometry = useMemo(() => {
    if (!mesh) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    const creased = toCreasedNormals(g, THREE.MathUtils.degToRad(35));
    g.dispose();
    return creased;
  }, [mesh]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  return geometry;
}

/** Crease outline of a mesh; its geometry is freed when the mesh changes (drei's <Edges> keeps its own copy alive). */
function EdgeLines({ geometry }: { geometry: THREE.BufferGeometry }) {
  const color = useColors().edge;
  const edges = useMemo(() => new THREE.EdgesGeometry(geometry, 35), [geometry]);
  useEffect(() => () => edges.dispose(), [edges]);
  return (
    <lineSegments geometry={edges}>
      <lineBasicMaterial color={color} />
    </lineSegments>
  );
}

function BoxMesh() {
  const liveResult = useBoxStore((s) => s.build.result);
  const preview = useViewStore((s) => s.preview);
  const result = preview ? preview.result : liveResult;
  const tooBig = result?.warnings.some((w) => w.id === 'bed-size' || w.id === 'bed-height') ?? false;
  const display = useViewStore((s) => s.display);
  const clipping = useClipping();
  const colors = useColors();
  const geometry = useMeshGeometry(result);

  if (!geometry) return null;
  return (
    <mesh geometry={geometry} castShadow={!clipping.length} receiveShadow={!clipping.length}>
      <meshStandardMaterial
        color={tooBig ? colors.error : colors.model}
        roughness={0.72}
        metalness={0.02}
        wireframe={display === 'wire'}
        clippingPlanes={clipping}
        side={clipping.length ? THREE.DoubleSide : THREE.FrontSide}
      />
      {display === 'solid' && !clipping.length && <EdgeLines geometry={geometry} />}
    </mesh>
  );
}

function LidMesh() {
  const liveLid = useBoxStore((s) => s.build.result?.lid ?? null);
  const preview = useViewStore((s) => s.preview);
  const lid = preview ? (preview.result?.lid ?? null) : liveLid;
  const { lidView, lidAngle, display, dims } = useViewStore();
  const clipping = useClipping();
  const colors = useColors();
  const geometry = useMeshGeometry(lid);
  if (!lid || !geometry) return null;

  const cut = lidView === 'closed' && clipping.length > 0; // the cut plane only makes sense with the lid on the box
  const mesh = (
    <mesh geometry={geometry} castShadow={!cut} receiveShadow={!cut}>
      <meshStandardMaterial
        color={colors.lid}
        roughness={0.72}
        metalness={0.02}
        wireframe={display === 'wire'}
        clippingPlanes={cut ? clipping : []}
        side={cut ? THREE.DoubleSide : THREE.FrontSide}
      />
      {display === 'solid' && !cut && <EdgeLines geometry={geometry} />}
    </mesh>
  );
  // The label lives in the lid's own frame so it follows the lid into the print layout and as the hinge opens.
  const b = lid.bounds;
  const part = (
    <>
      {mesh}
      {dims && <DimLabel at={[b.max[0] + 6, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]}>Lid H {mm(b.max[2] - b.min[2])}</DimLabel>}
    </>
  );
  if (lidView === 'print') return part;

  // Closed pose is the print layout flipped back over the X axis (see layoutLid), optionally swung about the hinge axis.
  const closed = (
    <group position={[-lid.tx, lid.ty, lid.tz]} rotation={[Math.PI, 0, 0]}>
      {part}
    </group>
  );
  if (!lid.hinge) return closed;
  return (
    <group position={[0, lid.hinge.y, lid.hinge.z]} rotation={[-THREE.MathUtils.degToRad(lidAngle), 0, 0]}>
      <group position={[0, -lid.hinge.y, -lid.hinge.z]}>{closed}</group>
    </group>
  );
}

const mm = (n: number) => `${n.toFixed(1)} mm`;
const num = (n: number) => n.toFixed(1);

function DimLabel({ at, minor, children }: { at: [number, number, number]; minor?: boolean; children: ReactNode }) {
  return (
    <Html position={at} center zIndexRange={[10, 0]}>
      <div className={minor ? 'dim-label minor' : 'dim-label'}>{children}</div>
    </Html>
  );
}

function DimLabels() {
  const liveResult = useBoxStore((s) => s.build.result);
  const preview = useViewStore((s) => s.preview);
  const r = preview ? preview.result : liveResult;
  const dims = useViewStore((s) => s.dims);
  const detail = useViewStore((s) => s.dimsDetail);
  const lidOn = useViewStore((s) => s.lidView === 'closed');
  if (!r || !dims) return null;
  const o = r.stats.outer;
  const m = r.dims;
  return (
    <>
      <DimLabel at={[0, -o.d / 2 - 6, 0]}>W {mm(o.w)}{detail && <span className="dim-sub"> · inner {num(m.inner.w)}</span>}</DimLabel>
      <DimLabel at={[o.w / 2 + 6, 0, 0]}>D {mm(o.d)}{detail && <span className="dim-sub"> · inner {num(m.inner.d)}</span>}</DimLabel>
      <DimLabel at={[-o.w / 2 - 6, o.d / 2 + 6, o.h / 2]}>
        H {mm(o.h)}{r.lid && <span className="dim-sub"> · {num(r.stats.closedHeight)} with lid</span>}
      </DimLabel>
      {detail && <DetailDims m={m} chainZ={(r.lid && lidOn ? r.stats.closedHeight : m.top) + 1.5} />}
    </>
  );
}

const WALL_NAMES = { front: 'Front', right: 'Right', back: 'Back', left: 'Left' } as const;

/** A chain of dimension lines with end ticks, one span per gap, running along `axis` at a fixed offset. */
function chainSegments(axis: 'x' | 'y', gaps: Gap[], offset: number, z: number): Float32Array {
  const pt = (s: number, dz: number) => (axis === 'x' ? [s, offset, z + dz] : [offset, s, z + dz]);
  const out: number[] = [];
  for (const g of gaps) {
    out.push(...pt(g.from, 0), ...pt(g.to, 0));
    for (const s of [g.from, g.to]) out.push(...pt(s, -1.5), ...pt(s, 1.5));
  }
  return new Float32Array(out);
}

function DimLines({ positions }: { positions: Float32Array }) {
  const color = useColors().vars['--accent'];
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return g;
  }, [positions]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    // Drawn over the model and without tone mapping, so the lines read as clearly as the labels.
    <lineSegments geometry={geometry} renderOrder={1}>
      <lineBasicMaterial color={color} toneMapped={false} depthTest={false} transparent />
    </lineSegments>
  );
}

/** Wall heights, compartment widths, divider height, wall and floor thickness. */
function DetailDims({ m, chainZ }: { m: Measurements; chainZ: number }) {
  const hw = m.outer.w / 2;
  const hd = m.outer.d / 2;
  // Compartment chains sit just outside the front and left walls; a single gap is the inner size, already on W / D.
  const { xs, ys, lines } = useMemo(() => {
    const xs = m.gaps.x.length > 1 ? m.gaps.x : [];
    const ys = m.gaps.y.length > 1 ? m.gaps.y : [];
    const a = chainSegments('x', xs, -m.outer.d / 2 - 4, chainZ);
    const b = chainSegments('y', ys, -m.outer.w / 2 - 4, chainZ);
    const lines = new Float32Array(a.length + b.length);
    lines.set(a);
    lines.set(b, a.length);
    return { xs, ys, lines };
  }, [m, chainZ]);
  const wallAt = (id: keyof typeof WALL_NAMES, h: number): [number, number, number] =>
    id === 'front' ? [0, -hd - 1, h / 2] : id === 'right' ? [hw + 1, 0, h / 2] : id === 'back' ? [0, hd + 1, h / 2] : [-hw - 1, 0, h / 2];
  const dv = m.dividers;
  return (
    <>
      {m.walls.map((w) => (
        <DimLabel key={w.id} minor at={wallAt(w.id, (w.start + w.end) / 2)}>
          {WALL_NAMES[w.id]} {Math.abs(w.start - w.end) < 0.05 ? num(w.start) : `${num(w.start)}–${num(w.end)}`}
        </DimLabel>
      ))}
      {lines.length > 0 && <DimLines positions={lines} />}
      {xs.map((g, i) => (
        <DimLabel key={`x${i}`} minor at={[(g.from + g.to) / 2, -hd - 4, chainZ + 5]}>{num(g.to - g.from)}</DimLabel>
      ))}
      {ys.map((g, i) => (
        <DimLabel key={`y${i}`} minor at={[-hw - 4, (g.from + g.to) / 2, chainZ + 5]}>{num(g.to - g.from)}</DimLabel>
      ))}
      {dv && (
        <DimLabel minor at={[dv.at[0], dv.at[1], dv.at[2] + 5]}>
          Divider {dv.max - dv.min < 0.05 ? mm(dv.max) : `${num(dv.min)}–${mm(dv.max)}`}
        </DimLabel>
      )}
      <DimLabel minor at={[hw + 4, -hd - 4, 0]}>
        Wall {num(m.wall)} · Floor {num(m.floor)}
        {m.lip && (
          <>
            {m.lip.height > 0 && <> · Lip {num(m.lip.height)}</>}
            {m.lip.recess > 0 && <> · Recess {num(m.lip.recess)}</>}
          </>
        )} mm
      </DimLabel>
    </>
  );
}

function ViewControls() {
  const v = useViewStore();
  const liveResult = useBoxStore((s) => s.build.result);
  const activeResult = v.preview ? v.preview.result : liveResult;
  const o = activeResult?.stats.outer;
  const lid = activeResult?.lid ?? null;
  const half = v.section.axis === 'y' ? (o?.d ?? 80) / 2 : (o?.w ?? 120) / 2;
  const seg = <T extends string>(label: string, value: T, options: [T, string][], on: (x: T) => void) => (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([k, t]) => (
        <button key={k} role="radio" aria-checked={value === k} className={value === k ? 'on' : ''} onClick={() => on(k)}>{t}</button>
      ))}
    </div>
  );
  return (
    <div className="view-controls">
      {seg('Display', v.display, [['solid', 'Solid'], ['wire', 'Wire']], (display) => v.set({ display }))}
      {seg('Section', v.section.axis ?? 'off', [['off', 'No cut'], ['x', 'Cut X'], ['y', 'Cut Y']], (a) => v.set({ section: { axis: a === 'off' ? null : a, pos: 0 } }))}
      {v.section.axis && (
        <input type="range" aria-label="Section position" min={-half} max={half} step={0.5} value={v.section.pos} onChange={(e) => v.set({ section: { ...v.section, pos: Number(e.target.value) } })} />
      )}
      {lid && (
        <>
          {seg('Lid position', v.lidView, [['closed', 'Lid on'], ['print', 'Print layout']], (lidView) => v.set({ lidView }))}
          {lid.hinge && v.lidView === 'closed' && (
            <label>
              Open {Math.round(v.lidAngle)}°{' '}
              <input type="range" aria-label="Lid opening angle" min={0} max={170} step={1} value={v.lidAngle} onChange={(e) => v.set({ lidAngle: Number(e.target.value) })} />
            </label>
          )}
        </>
      )}
      <label><input type="checkbox" checked={v.dims} onChange={(e) => v.set({ dims: e.target.checked })} /> Dimensions</label>
      <label className={v.dims ? '' : 'off'} title="Wall heights, compartment widths, divider height, wall and floor thickness">
        <input type="checkbox" checked={v.dimsDetail} disabled={!v.dims} onChange={(e) => v.set({ dimsDetail: e.target.checked })} /> Detailed
      </label>
    </div>
  );
}

export function Viewport() {
  const colors = useColors();
  const controls = useRef<OrbitControlsImpl>(null);
  const liveH = useBoxStore((s) => s.build.result?.stats.outer.h ?? 50);
  const liveBedX = useBoxStore((s) => s.params.printer.bedX);
  const liveBedY = useBoxStore((s) => s.params.printer.bedY);
  const preview = useViewStore((s) => s.preview);
  const h = preview?.result?.stats.outer.h ?? liveH;
  const bedX = preview?.params.printer.bedX ?? liveBedX;
  const bedY = preview?.params.printer.bedY ?? liveBedY;

  const resetView = () => {
    const c = controls.current;
    if (!c) return;
    c.object.position.set(170, -230, 170);
    c.target.set(0, 0, h / 2);
    c.update();
  };

  return (
    <div className="viewport">
      <Canvas shadows gl={{ localClippingEnabled: true }} camera={{ position: [170, -230, 170], fov: 35, near: 1, far: 5000 }} dpr={[1, 2]}>
        <color attach="background" args={[colors.mat]} />
        <hemisphereLight args={['#ffffff', '#b9b6ad', 1.1]} />
        <directionalLight position={[120, -160, 260]} intensity={1.6} castShadow shadow-mapSize={[2048, 2048]}>
          <orthographicCamera attach="shadow-camera" args={[-200, 200, 200, -200, 1, 800]} />
        </directionalLight>
        <directionalLight position={[-200, 150, 80]} intensity={0.5} />

        <BoxMesh />
        <LidMesh />
        <DimLabels />

        <Grid
          rotation={[Math.PI / 2, 0, 0]}
          position={[0, 0, -0.01]}
          args={[bedX, bedY]}
          cellSize={10}
          cellThickness={0.6}
          cellColor={colors.gridCell}
          sectionSize={50}
          sectionThickness={1}
          sectionColor={colors.gridSection}
          fadeDistance={900}
          infiniteGrid={false}
        />
        <mesh position={[0, 0, -0.05]} receiveShadow>
          <planeGeometry args={[bedX, bedY]} />
          <shadowMaterial opacity={colors.shadow} />
        </mesh>

        <OrbitControls ref={controls} makeDefault target={[0, 0, 25]} />
        <GizmoHelper alignment="bottom-right" margin={[64, 64]}>
          <GizmoViewport axisColors={['#d0533c', '#3f9a52', '#3a6fd0']} labelColor="white" />
        </GizmoHelper>
      </Canvas>
      <ViewControls />
      <VersionBanner />
      <HistoryPanel />
      <button className="view-reset" onClick={resetView}>Reset view</button>
    </div>
  );
}
