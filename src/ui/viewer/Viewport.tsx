import { Canvas } from '@react-three/fiber';
import { GizmoHelper, GizmoViewport, Grid, Html, OrbitControls } from '@react-three/drei';
import { useEffect, useMemo, useRef, type ComponentRef } from 'react';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { useBoxStore } from '../../store/useBoxStore';
import { useViewStore } from '../../store/useViewStore';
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
  const result = useBoxStore((s) => s.build.result);
  const tooBig = useBoxStore((s) => s.build.result?.warnings.some((w) => w.id === 'bed-size' || w.id === 'bed-height') ?? false);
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
  const lid = useBoxStore((s) => s.build.result?.lid ?? null);
  const { lidView, lidAngle, display } = useViewStore();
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
  if (lidView === 'print') return mesh;

  // Closed pose is the print layout flipped back over the X axis (see layoutLid), optionally swung about the hinge axis.
  const closed = (
    <group position={[-lid.tx, lid.ty, lid.tz]} rotation={[Math.PI, 0, 0]}>
      {mesh}
    </group>
  );
  if (!lid.hinge) return closed;
  return (
    <group position={[0, lid.hinge.y, lid.hinge.z]} rotation={[-THREE.MathUtils.degToRad(lidAngle), 0, 0]}>
      <group position={[0, -lid.hinge.y, -lid.hinge.z]}>{closed}</group>
    </group>
  );
}

function DimLabels() {
  const o = useBoxStore((s) => s.build.result?.stats.outer);
  const dims = useViewStore((s) => s.dims);
  if (!o || !dims) return null;
  const f = (n: number) => `${n.toFixed(1)} mm`;
  return (
    <>
      <Html position={[0, -o.d / 2 - 6, 0]} center zIndexRange={[10, 0]}><div className="dim-label">W {f(o.w)}</div></Html>
      <Html position={[o.w / 2 + 6, 0, 0]} center zIndexRange={[10, 0]}><div className="dim-label">D {f(o.d)}</div></Html>
      <Html position={[-o.w / 2 - 6, o.d / 2 + 6, o.h / 2]} center zIndexRange={[10, 0]}><div className="dim-label">H {f(o.h)}</div></Html>
    </>
  );
}

function ViewControls() {
  const v = useViewStore();
  const o = useBoxStore((s) => s.build.result?.stats.outer);
  const lid = useBoxStore((s) => s.build.result?.lid ?? null);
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
    </div>
  );
}

export function Viewport() {
  const colors = useColors();
  const controls = useRef<OrbitControlsImpl>(null);
  const h = useBoxStore((s) => s.build.result?.stats.outer.h ?? 50);
  const bedX = useBoxStore((s) => s.params.printer.bedX);
  const bedY = useBoxStore((s) => s.params.printer.bedY);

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
      <button className="view-reset" onClick={resetView}>Reset view</button>
    </div>
  );
}
