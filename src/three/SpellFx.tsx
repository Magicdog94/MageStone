import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import type { PlayerColor } from '../game/types';
import { NEXUS_CELLS } from '../game/board';
import { useGame } from '../store';
import { COLORS, TILE_SURFACE, cellToWorld } from './coords';
import { FX_LIFE, fxFromChange, type FxSpec } from './spellFxLogic';

/* The effect meshes are built once per effect (useMemo) and animated in place
   from useFrame, the usual three.js pattern for short-lived visuals; the React
   compiler's immutability rule doesn't model that. */
/* eslint-disable react-hooks/immutability */

// ---- Spell & big-moment effects -------------------------------------------
// Bolt arcs, the Nova shockwave, the light of a raised Warrior, and the beam
// over the Nexus while a Rite runs. See spellFxLogic.ts for what triggers them.

type Fx = FxSpec & { id: number };
let fxSeq = 0;

const Y = TILE_SURFACE;

const additive = (color: THREE.Color, opacity: number, doubleSided = false) =>
  new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

function BoltFx({ fx }: { fx: Extract<FxSpec, { kind: 'bolt' }> }) {
  const age = useRef(0);
  const parts = useMemo(() => {
    const a = new THREE.Vector3(...cellToWorld(fx.from, Y + 0.95));
    const b = new THREE.Vector3(...cellToWorld(fx.to, Y + 0.55));
    const tint = new THREE.Color(fx.color).lerp(new THREE.Color('#ffffff'), 0.55);
    const core = new THREE.Mesh(new THREE.BufferGeometry(), additive(new THREE.Color('#ffffff'), 1));
    const glow = new THREE.Mesh(new THREE.BufferGeometry(), additive(tint, 0.45));
    const burst = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12), additive(tint, 0));
    burst.position.copy(b);
    return { a, b, core, glow, burst };
  }, [fx.from, fx.to, fx.color]);
  useFrame((_, dt) => {
    age.current += dt;
    const t = age.current;
    const { a, b, core, glow, burst } = parts;
    const SEG = 12;
    const fly = Math.min(1, t / 0.18); // reaches the target in 0.18 s
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= SEG; i++) {
      const k = (i / SEG) * fly;
      const v = a.clone().lerp(b, k);
      if (i > 0 && i < SEG) {
        v.x += (Math.random() - 0.5) * 0.16;
        v.y += (Math.random() - 0.5) * 0.16 + Math.sin(k * Math.PI) * 0.35;
        v.z += (Math.random() - 0.5) * 0.16;
      }
      pts.push(v);
    }
    // A jagged arc, re-jittered every frame while it crackles.
    const path = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.1);
    core.geometry.dispose();
    glow.geometry.dispose();
    core.geometry = new THREE.TubeGeometry(path, 40, 0.022, 5, false);
    glow.geometry = new THREE.TubeGeometry(path, 40, 0.075, 6, false);
    const fade = t < 0.45 ? 1 : Math.max(0, 1 - (t - 0.45) / 0.4);
    (core.material as THREE.MeshBasicMaterial).opacity = fade;
    (glow.material as THREE.MeshBasicMaterial).opacity = 0.45 * fade;
    (burst.material as THREE.MeshBasicMaterial).opacity = fly >= 1 ? 0.5 * fade : 0;
    burst.scale.setScalar(0.25 + t * 0.8);
  });
  return (
    <group>
      <primitive object={parts.glow} />
      <primitive object={parts.core} />
      <primitive object={parts.burst} />
    </group>
  );
}

function NovaFx({ fx }: { fx: Extract<FxSpec, { kind: 'nova' }> }) {
  const age = useRef(0);
  const parts = useMemo(() => {
    const tint = new THREE.Color(fx.color).lerp(new THREE.Color('#ffe6a8'), 0.5);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 64), additive(tint, 0.9, true));
    ring.rotation.x = -Math.PI / 2;
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      additive(tint, 0.12, true),
    );
    return { ring, dome };
  }, [fx.color]);
  const pos = cellToWorld(fx.at, Y + 0.03);
  useFrame((_, dt) => {
    age.current += dt;
    const t = age.current;
    const k = Math.min(1, t / 0.7);
    const r = 0.4 + k * 1.9; // sweeps out past the 8 neighbouring squares
    const fade = 1 - Math.min(1, t / FX_LIFE.nova);
    parts.ring.scale.set(r, r, r);
    (parts.ring.material as THREE.MeshBasicMaterial).opacity = 0.9 * fade;
    parts.dome.scale.set(r, 0.6 + k, r);
    (parts.dome.material as THREE.MeshBasicMaterial).opacity = 0.12 * fade;
  });
  return (
    <group position={pos}>
      <primitive object={parts.ring} />
      <primitive object={parts.dome} />
    </group>
  );
}

function RaiseFx({ fx }: { fx: Extract<FxSpec, { kind: 'raise' }> }) {
  const age = useRef(0);
  const parts = useMemo(() => {
    const tint = new THREE.Color(fx.color).lerp(new THREE.Color('#e8fff4'), 0.6);
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.46, 1.8, 24, 1, true), additive(tint, 0, true));
    const moteMat = new THREE.MeshBasicMaterial({ color: tint, transparent: true, toneMapped: false });
    const motes = Array.from({ length: 6 }, () => new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), moteMat));
    return { pillar, motes, moteMat };
  }, [fx.color]);
  const pos = cellToWorld(fx.at, Y);
  useFrame((_, dt) => {
    age.current += dt;
    const t = age.current;
    const fade = t < 0.3 ? t / 0.3 : Math.max(0, 1 - (t - 0.3) / 1.3);
    parts.pillar.position.y = 0.9 + t * 0.4;
    (parts.pillar.material as THREE.MeshBasicMaterial).opacity = 0.35 * fade;
    parts.moteMat.opacity = fade;
    parts.motes.forEach((m, i) => {
      const a = (i / 6) * Math.PI * 2 + t * 2.5;
      m.position.set(Math.cos(a) * 0.38, 0.15 + ((t * 1.1 + i * 0.17) % 1.4), Math.sin(a) * 0.38);
    });
  });
  return (
    <group position={pos}>
      <primitive object={parts.pillar} />
      {parts.motes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </group>
  );
}

/** A beam of light rising from the Nexus while a Rite is running, in the
 *  ritualist's colour, so everyone at the table sees the clock is ticking. */
function RiteBeam({ player }: { player: PlayerColor }) {
  const centre = useMemo(() => {
    const sum = NEXUS_CELLS.reduce(
      (acc, c) => {
        const w = cellToWorld(c, 0);
        return [acc[0] + w[0] / 4, 0, acc[2] + w[2] / 4];
      },
      [0, 0, 0],
    );
    return sum as [number, number, number];
  }, []);
  const beam = useRef<THREE.Mesh>(null);
  const motes = useRef<THREE.Group>(null);
  const tint = useMemo(() => new THREE.Color(COLORS[player]).lerp(new THREE.Color('#fff4d0'), 0.35), [player]);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    if (beam.current) (beam.current.material as THREE.MeshBasicMaterial).opacity = 0.13 + 0.05 * Math.sin(t * 1.7);
    if (motes.current) motes.current.rotation.y = t * 0.5;
  });
  return (
    <group position={[centre[0], Y, centre[2]]}>
      <mesh ref={beam} position={[0, 3, 0]}>
        <cylinderGeometry args={[0.55, 0.95, 6, 32, 1, true]} />
        <meshBasicMaterial
          color={tint}
          transparent
          opacity={0.15}
          side={THREE.DoubleSide}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
      <group ref={motes}>
        {Array.from({ length: 10 }, (_, i) => {
          const a = (i / 10) * Math.PI * 2;
          return (
            <mesh key={i} position={[Math.cos(a) * 0.8, 0.4 + (i % 5) * 0.55, Math.sin(a) * 0.8]}>
              <sphereGeometry args={[0.04, 8, 6]} />
              <meshBasicMaterial color={tint} toneMapped={false} />
            </mesh>
          );
        })}
      </group>
    </group>
  );
}

/** One of each effect, parked under the table for the whole game: the GPU
 *  builds their shaders up front, so the first Bolt or Nova of a game plays at
 *  once instead of hitching (or being missed on a slow machine). */
function Prewarm() {
  return (
    <group position={[0, -2, 0]} scale={0.01}>
      <BoltFx fx={{ kind: 'bolt', from: { r: 7, c: 7 }, to: { r: 7, c: 8 }, color: '#ffffff' }} />
      <NovaFx fx={{ kind: 'nova', at: { r: 7, c: 7 }, color: '#ffffff' }} />
      <RaiseFx fx={{ kind: 'raise', at: { r: 7, c: 7 }, color: '#ffffff' }} />
    </group>
  );
}

/** Plays the spell and big-moment effects. Mounted inside the board group so
 *  it turns with the camera lock like everything else on the board. */
export function SpellEffects() {
  const ritual = useGame((s) => s.game.ritual);
  const winner = useGame((s) => s.game.winner);
  const [list, setList] = useState<Fx[]>([]);
  const [warm, setWarm] = useState(true);
  useEffect(() => {
    const t = window.setTimeout(() => setWarm(false), 4000);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(
    () =>
      useGame.subscribe((s, prev) => {
        if (s.game === prev.game) return;
        const fx = fxFromChange(prev.game, s.game);
        if (fx.length === 0) return;
        const added = fx.map((f) => ({ ...f, id: ++fxSeq }));
        setList((l) => [...l, ...added]);
        for (const f of added) {
          window.setTimeout(() => setList((l) => l.filter((x) => x.id !== f.id)), FX_LIFE[f.kind] * 1000);
        }
      }),
    [],
  );

  return (
    <group>
      {ritual && !winner && <RiteBeam player={ritual.player} />}
      {warm && <Prewarm />}
      {list.map((f) => {
        if (f.kind === 'bolt') return <BoltFx key={f.id} fx={f} />;
        if (f.kind === 'nova') return <NovaFx key={f.id} fx={f} />;
        return <RaiseFx key={f.id} fx={f} />;
      })}
    </group>
  );
}
