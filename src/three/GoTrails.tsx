import { useMemo } from 'react';
import * as THREE from 'three';
import { useLastGo, useShowLastGo } from '../ui/lastGo';
import { COLORS, TILE_SURFACE, cellToWorld } from './coords';
import type { GoMove } from '../ui/lastGo';

/** One move of the previous go, painted flat on the board: a faded ring where
 *  the unit started and an arrow to where it stopped. */
function Trail({ move }: { move: GoMove }) {
  const { mid, len, yaw, head, from } = useMemo(() => {
    const a = new THREE.Vector3(...cellToWorld(move.from, 0));
    const b = new THREE.Vector3(...cellToWorld(move.to, 0));
    const dir = b.clone().sub(a);
    const full = dir.length();
    dir.normalize();
    // Start just outside the origin ring, stop short of the unit's base.
    const s = a.clone().add(dir.clone().multiplyScalar(0.3));
    const e = b.clone().add(dir.clone().multiplyScalar(-0.55));
    return {
      mid: s.clone().add(e).multiplyScalar(0.5),
      len: Math.max(0.05, full - 0.85),
      yaw: Math.atan2(dir.x, dir.z),
      head: e,
      from: a,
    };
  }, [move.from, move.to]);
  const color = COLORS[move.owner];
  const y = TILE_SURFACE + 0.012;
  const mat = (
    <meshBasicMaterial color={color} transparent opacity={0.65} depthWrite={false} toneMapped={false} />
  );
  return (
    <group>
      <mesh position={[from.x, y, from.z]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
        <ringGeometry args={[0.2, 0.28, 28]} />
        {mat}
      </mesh>
      <group position={[mid.x, y, mid.z]} rotation={[0, yaw, 0]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
          <planeGeometry args={[0.09, len]} />
          {mat}
        </mesh>
      </group>
      <group position={[head.x, y, head.z]} rotation={[0, yaw, 0]}>
        <mesh rotation={[-Math.PI / 2, 0, Math.PI]} renderOrder={3}>
          <circleGeometry args={[0.16, 3]} />
          {mat}
        </mesh>
      </group>
    </group>
  );
}

/** Trails for every unit that moved in the go that just ended, shown until the
 *  next player makes their first move. */
export function GoTrails() {
  const last = useLastGo((s) => s.last);
  const show = useShowLastGo();
  if (!show || !last) return null;
  return (
    <group>
      {last.moves.map((m) => (
        <Trail key={m.id} move={m} />
      ))}
    </group>
  );
}
