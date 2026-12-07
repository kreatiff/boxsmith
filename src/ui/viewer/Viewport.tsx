import { Canvas } from '@react-three/fiber';
import { Edges, GizmoHelper, GizmoViewport, Grid, OrbitControls } from '@react-three/drei';
import { useMemo, useRef, type ComponentRef } from 'react';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { useBoxStore } from '../../store/useBoxStore';

type OrbitControlsImpl = ComponentRef<typeof OrbitControls>;

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

const BED = 256;

function BoxMesh() {
  const result = useBoxStore((s) => s.build.result);
  const geometry = useMemo(() => {
    if (!result) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(result.positions, 3));
    g.setIndex(new THREE.BufferAttribute(result.indices, 1));
    return toCreasedNormals(g, THREE.MathUtils.degToRad(35));
  }, [result]);

  if (!geometry) return null;
  return (
    <mesh geometry={geometry} castShadow receiveShadow>
      <meshStandardMaterial color="#8b8a84" roughness={0.72} metalness={0.02} />
      <Edges threshold={35} color="#2a2a28" lineWidth={1} />
    </mesh>
  );
}

export function Viewport() {
  const controls = useRef<OrbitControlsImpl>(null);
  const h = useBoxStore((s) => s.build.result?.stats.outer.h ?? 50);

  const resetView = () => {
    const c = controls.current;
    if (!c) return;
    c.object.position.set(170, -230, 170);
    c.target.set(0, 0, h / 2);
    c.update();
  };

  return (
    <div className="viewport">
      <Canvas shadows camera={{ position: [170, -230, 170], fov: 35, near: 1, far: 5000 }} dpr={[1, 2]}>
        <color attach="background" args={['#ecebe7']} />
        <hemisphereLight args={['#ffffff', '#b9b6ad', 1.1]} />
        <directionalLight position={[120, -160, 260]} intensity={1.6} castShadow shadow-mapSize={[2048, 2048]}>
          <orthographicCamera attach="shadow-camera" args={[-200, 200, 200, -200, 1, 800]} />
        </directionalLight>
        <directionalLight position={[-200, 150, 80]} intensity={0.5} />

        <BoxMesh />

        <Grid
          rotation={[Math.PI / 2, 0, 0]}
          position={[0, 0, -0.01]}
          args={[BED, BED]}
          cellSize={10}
          cellThickness={0.6}
          cellColor="#c9c6bd"
          sectionSize={50}
          sectionThickness={1}
          sectionColor="#a9a59a"
          fadeDistance={900}
          infiniteGrid={false}
        />
        <mesh position={[0, 0, -0.05]} receiveShadow>
          <planeGeometry args={[BED, BED]} />
          <shadowMaterial opacity={0.12} />
        </mesh>

        <OrbitControls ref={controls} makeDefault target={[0, 0, 25]} />
        <GizmoHelper alignment="bottom-right" margin={[64, 64]}>
          <GizmoViewport axisColors={['#d0533c', '#3f9a52', '#3a6fd0']} labelColor="white" />
        </GizmoHelper>
      </Canvas>
      <button className="view-reset" onClick={resetView}>Reset view</button>
    </div>
  );
}
