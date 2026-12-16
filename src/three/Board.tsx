import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useTexture } from '@react-three/drei';
import { NEXUS_CELLS, allCells, cellKey, edgeRotation, exists, N } from '../game/board';
import type { Cell, PlayerColor } from '../game/types';
import { besiegersOf, canNova, novaVictims, siegedPlayers, unitById } from '../game/rules';
import { tutAllows } from '../ui/tutorial/restrict';
import { BOARD, CELL, COLORS, FLOOR_Y, TABLE_HALF, TILE_SURFACE, TOKEN_H, TOKEN_R, cellToWorld } from './coords';
import { useTokens } from './tokens';
import { groundBumpTexture, planksBumpTexture, woodBumpTexture } from './textures';
import { activeRestrict, attackTargetIds, moveDestinations, useGame } from '../store';

// Elevation stack (low → high): recessed map tiles, then the raised gold
// trim lattice standing proud around each debossed tile pocket.
const TILE_TOP = TILE_SURFACE; // 0.18 — tiles sit recessed
const TILE_H = 0.16;
// Home-row enamel, matched to the printed board (deeper than the unit colours
// so the cream W / M / P letters stay readable on every team).
const ENAMEL: Record<PlayerColor, string> = {
  red: '#a03f34',
  blue: '#1f6496',
  green: '#196c36',
  yellow: '#916814',
};
// Clockwise round the table from the top seat, as on the printed board.
const SEAT_ORDER: PlayerColor[] = ['red', 'blue', 'green', 'yellow'];
// Multiplied over the artwork on ordinary squares: deepens the greens in the
// lit 3D scene to match the print.
const ART_Y = TILE_TOP - 0.012; // the board artwork plane (border and gaps)
const TILE_TINT = '#aab6ae';
const GOLD_TOP = 0.235; // gold lattice raised ~0.055 above the tiles
const GOLD_H = 0.22;
const TILE_INSET = 0.94; // tile size within the cell → thin gold trim

// The board artwork is the printed 508 × 508 mm board (28 mm squares), so the
// game uses it at true scale: one cell = 28 mm, the whole board = 508/28 cells,
// and the 16 × 16 grid starts 30 mm (30/28 cells) in from the board's edge.
// Regenerate both images from the print source (game-board/source/build.py,
// modes web-base and web-letters) — never edit them by hand.
const ART_URL = '/board/board-art.jpg';
const LETTERS_URL = '/board/board-letters.png';
const ART_CELLS = 508 / 28; // board width in cells (≈18.14)
const ART_MARGIN = 30 / 28; // board edge → grid edge, in cells
// Each player's Activated MageStone bank: the 25.4 mm circle in the cut corner
// on the player's LEFT. Centre for the left-hand seat (3) in the top-left
// corner, measured from the grid's top-left corner (44 mm across, 38 mm down);
// the other seats are the same point turned with the board.
const BANK_FROM_GRID: [number, number] = [44 / 28, 38 / 28];
const BANK_R = 25.4 / 28 / 2 + 0.6 / 28; // inside of the gold ring

/** World XZ centre of the Activated MageStone bank for a seat
 *  (quarter-turns from the top: 0=top, 1=right, 2=bottom, 3=left). */
function bankCentre(seat: number): [number, number] {
  let x = -N / 2 + BANK_FROM_GRID[0];
  let z = -N / 2 + BANK_FROM_GRID[1];
  // seat 3 is drawn in the top-left; each further seat is a quarter-turn clockwise
  for (let i = 0; i < (seat + 1) % 4; i++) {
    const nx = -z;
    z = x;
    x = nx;
  }
  return [x, z];
}

// Wooden tabletop the board rests on: a SQUARE slab (TABLE_HALF half-width),
// bevelled, four × the gold-trim height (it grows downward), sitting flush
// under the board tiles — the strip around the board is where dice are rolled.
const TABLE_H = GOLD_H * 5;
const TABLE_TOP_Y = TILE_TOP - TILE_H; // 0.02 — board tiles rest on this surface

// The board surface is a single procedural emerald-marble texture (no pictorial
// art) spanned full-bleed across the 16×16 grid: each tile samples its own slice
// so the marbling flows continuously under the raised gold lattice.

function tabletopGeometry(): THREE.ExtrudeGeometry {
  const s = TABLE_HALF;
  const shape = new THREE.Shape();
  shape.moveTo(-s, -s);
  shape.lineTo(s, -s);
  shape.lineTo(s, s);
  shape.lineTo(-s, s);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: TABLE_H,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.05,
    bevelSegments: 2,
  });
  geo.rotateX(-Math.PI / 2); // lay the slab flat, thickness along Y
  geo.computeBoundingBox();
  return geo;
}

// The table is ONE piece of furniture: every part — slab, collar, column,
// plinth — wears the same wood photo under the same single tint, so it reads
// as one continuous old oak table rather than an assembly of materials.
const TABLE_TINT = '#4a3624';

// The wood PHOTO carries baked-in varnish highlights; blown up across the
// slab (repeat 0.1) they read as a light shining on the table no matter how
// matte the material is. Flatten them once: everything brighter than the
// photo's mean tone is compressed hard toward it.
let flattenedWood: THREE.CanvasTexture | null = null;
function flattenWoodHighlights(img: HTMLImageElement | ImageBitmap): THREE.CanvasTexture {
  if (flattenedWood) return flattenedWood;
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  const px = data.data;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) sum += px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
  const mean = sum / (px.length / 4);
  const cap = mean * 1.1;
  for (let i = 0; i < px.length; i += 4) {
    const l = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
    if (l > cap) {
      const scale = (cap + (l - cap) * 0.2) / l; // keep a fifth of the excess
      px[i] *= scale;
      px[i + 1] *= scale;
      px[i + 2] *= scale;
    }
  }
  ctx.putImageData(data, 0, 0);
  flattenedWood = new THREE.CanvasTexture(c);
  return flattenedWood;
}

/** The shared table-wood photo (highlight-flattened), cloned per part so each
 *  sets its own repeat. */
function useTableWood(rx: number, ry: number): THREE.Texture {
  const base = useTexture('/wood-texture.png') as THREE.Texture;
  return useMemo(() => {
    const t = flattenWoodHighlights(base.image as HTMLImageElement).clone();
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  }, [base, rx, ry]);
}

function Tabletop() {
  const wood = useTableWood(0.1, 0.1); // larger planks (fewer repeats across the slab)
  // Deep plank relief: heavy seams + grain ridges + scattered scratches so the
  // slab reads as built from thick worn boards rather than one smooth extrusion.
  const bump = useMemo(() => {
    const t = planksBumpTexture().clone();
    t.repeat.set(0.35, 0.35);
    t.needsUpdate = true;
    return t;
  }, []);
  const geom = useMemo(() => tabletopGeometry(), []);
  const topY = geom.boundingBox?.max.y ?? TABLE_H;
  return (
    <mesh geometry={geom} position={[0, TABLE_TOP_Y - topY, 0]} receiveShadow castShadow>
      <meshStandardMaterial
        map={wood}
        bumpMap={bump}
        bumpScale={0.14}
        color={TABLE_TINT}
        /* fully matte — no sheen or env glint pooling on the tabletop */
        roughness={1}
        metalness={0}
        envMapIntensity={0}
      />
    </mesh>
  );
}

/**
 * The stand the table rises from — a turned-wood collar under the slab, a
 * carved octagonal column, and a two-step wooden foot standing on the plaza
 * floor (FLOOR_Y). All in the table's single wood so slab + stand read as one
 * heavy piece of furniture.
 */
function TableStand() {
  const wood = useTableWood(1.2, 0.5);
  const bump = useMemo(() => {
    const t = woodBumpTexture().clone();
    t.repeat.set(3, 1);
    t.needsUpdate = true;
    return t;
  }, []);
  const woodMat = (
    <meshStandardMaterial
      map={wood}
      bumpMap={bump}
      bumpScale={0.06}
      color={TABLE_TINT}
      /* fully matte, matching the slab */
      roughness={1}
      metalness={0}
      envMapIntensity={0}
    />
  );
  const tableBottom = TABLE_TOP_Y - TABLE_H - 0.12; // slab underside incl. bevel
  const plinthTop = FLOOR_Y + 1.0;
  const colH = tableBottom - plinthTop;
  const colMid = plinthTop + colH / 2;
  const rot: [number, number, number] = [0, Math.PI / 8, 0]; // flats face the board edges
  return (
    <group>
      {/* turned collar joining the slab to the column */}
      <mesh position={[0, tableBottom - 0.11, 0]} rotation={rot} castShadow>
        <cylinderGeometry args={[6.1, 6.1, 0.26, 8]} />
        {woodMat}
      </mesh>
      {/* carved octagonal pedestal column (the tabletop stands 1.5 m proud) */}
      <mesh position={[0, colMid, 0]} rotation={rot} castShadow receiveShadow>
        <cylinderGeometry args={[5.0, 7.4, colH, 8]} />
        {woodMat}
      </mesh>
      {/* carved moulding around the column's waist */}
      <mesh position={[0, colMid, 0]} rotation={rot}>
        <cylinderGeometry args={[6.6, 6.6, 0.9, 8]} />
        {woodMat}
      </mesh>
      {/* two-step wooden foot on the floor */}
      <mesh position={[0, FLOOR_Y + 0.75, 0]} rotation={rot} castShadow receiveShadow>
        <cylinderGeometry args={[8.6, 9.4, 0.5, 8]} />
        {woodMat}
      </mesh>
      <mesh position={[0, FLOOR_Y + 0.25, 0]} rotation={rot} castShadow receiveShadow>
        <cylinderGeometry args={[10.2, 11, 0.5, 8]} />
        {woodMat}
      </mesh>
    </group>
  );
}

/**
 * One tile box whose UVs sample the slice of the shared board map that lies
 * under this cell — so the single texture spans the whole board continuously
 * (the gold trim grid sits on top of the thin inset seams). Column c → u
 * [c/N, (c+1)/N]; row r → v [(N-1-r)/N, (N-r)/N] (image top at row 0). The
 * generic [0,1]→sub-rect remap also keeps the thin pocket walls colour-matched.
 */
function tileGeometry(cell: Cell): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(CELL * TILE_INSET, TILE_H, CELL * TILE_INSET);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  // Each tile samples exactly the inset part of its own square in the printed
  // board art (public/board/board-art.jpg), so the art lines up with the grid.
  const m = (1 - TILE_INSET) / 2;
  const u0 = (ART_MARGIN + cell.c + m) / ART_CELLS;
  const u1 = (ART_MARGIN + cell.c + 1 - m) / ART_CELLS;
  const v0 = 1 - (ART_MARGIN + cell.r + 1 - m) / ART_CELLS; // +z edge (image top = row 0)
  const v1 = 1 - (ART_MARGIN + cell.r + m) / ART_CELLS; // -z edge
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
  uv.needsUpdate = true;
  return g;
}

// Shared materials ---------------------------------------------------------

function useGoldMaterial(emissive = 0.12) {
  // Clean uniform metallic gold — no texture map, so the trim reads as one
  // smooth gilt surface (the old gradient map repeated per tile, looking "cut").
  return useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: BOARD.gold,
        roughness: 0.3,
        metalness: 0.9,
        emissive: new THREE.Color('#5a3f12'),
        emissiveIntensity: emissive,
      }),
    [emissive],
  );
}

/** A pulsing wash over a base tile whose owner is under siege (an enemy is
 *  standing on the base, so its Mage/Priest can't respawn). The owner's team
 *  wash is suppressed underneath and this overlay runs near-opaque, so the base
 *  reads in the besieging team's EXACT colour. */
function SiegeGlow({ color }: { color: string }) {
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(({ clock }) => {
    if (mat.current) mat.current.opacity = 0.62 + 0.2 * (0.5 + 0.5 * Math.sin(clock.elapsedTime * 3.2));
  });
  return (
    <mesh position={[0, TILE_TOP + 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[CELL * TILE_INSET, CELL * TILE_INSET]} />
      <meshBasicMaterial ref={mat} color={color} transparent opacity={0.72} depthWrite={false} />
    </mesh>
  );
}

/**
 * A soft, slow breath over the four NEXUS squares while a Rite of the Nexus is
 * running, in the ritualist's colour — the ground they have to hold, and that
 * everyone else has to break into.
 *
 * Deliberately far gentler than SiegeGlow: a siege is an emergency and shouts
 * at 0.62–0.82 opacity, whereas this is standing information that may sit on
 * the board for a whole round, so it whispers and breathes at half the rate.
 */
function RitualGlow({ color }: { color: string }) {
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(({ clock }) => {
    if (mat.current) mat.current.opacity = 0.17 + 0.07 * (0.5 + 0.5 * Math.sin(clock.elapsedTime * 1.5));
  });
  return (
    <mesh position={[0, TILE_TOP + 0.014, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[CELL * TILE_INSET, CELL * TILE_INSET]} />
      <meshBasicMaterial ref={mat} color={color} transparent opacity={0.2} depthWrite={false} />
    </mesh>
  );
}

/** A pulsing ring on the square a hint points at. */
function HintRing() {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    const m = ref.current;
    if (!m) return;
    const k = 1 + 0.12 * Math.sin(clock.elapsedTime * 5);
    m.scale.set(k, k, 1);
  });
  return (
    // Drawn over any stone or gravestone stacked on the square.
    <mesh ref={ref} position={[0, TILE_TOP + 0.05, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={12}>
      <ringGeometry args={[0.36, 0.5, 32]} />
      <meshBasicMaterial color={BOARD.hint} transparent opacity={0.95} depthTest={false} />
    </mesh>
  );
}

function Tile({
  cell,
  legal,
  target,
  nova,
  hint,
  baseColor,
  siege,
  ritual,
  map,
  bump,
}: {
  cell: Cell;
  legal: boolean;
  target: boolean;
  /** Inside the selected Mage's Nova blast: 'area' (empty or friendly — safe)
   *  or 'victim' (an enemy Nova would destroy). */
  nova: 'area' | 'victim' | null;
  /** The square a requested hint points at. */
  hint: boolean;
  /** Team colour for a home-base tile, or null for ordinary tiles. */
  baseColor: string | null;
  /** Besieging team's colour when this base tile's owner is under siege, else null. */
  siege: string | null;
  /** Ritualist's colour when this cell is a Nexus square and a Rite is RUNNING,
   *  else null. */
  ritual: string | null;
  map: THREE.Texture;
  bump: THREE.Texture;
}) {
  const moveTo = useGame((s) => s.moveTo);
  // Every tile samples its slice of the emerald-marble surface — including the
  // 2×2 Nexus, which keeps its drawn gold emblem but no longer gets a warm tint,
  // so the marble flows unbroken across the centre.
  const geom = useMemo(() => tileGeometry(cell), [cell]);
  const pos = cellToWorld(cell, 0);
  const baseTint = baseColor ?? TILE_TINT; // ordinary squares show the art, deepened slightly

  return (
    <group position={[pos[0], 0, pos[2]]}>
      <mesh
        geometry={geom}
        position={[0, TILE_TOP - TILE_H / 2, 0]}
        receiveShadow
        onClick={(e) => {
          e.stopPropagation();
          if (legal) moveTo(cell);
        }}
        onPointerOver={(e) => {
          if (!legal) return;
          e.stopPropagation();
          document.body.style.cursor = 'pointer';
        }}
        onPointerOut={() => {
          if (legal) document.body.style.cursor = 'auto';
        }}
      >
        <meshStandardMaterial
          map={map}
          bumpMap={bump}
          bumpScale={0.025}
          // The emerald-marble texture carries the colour; tiles multiply it with
          // a neutral stone tint (or team/nexus tint). Home bases tint toward their
          // team colour so ownership reads at a glance; the Nexus is gilded.
          color={legal ? BOARD.highlight : baseTint}
          /* fully matte: no env reflections or specular sheen washing over
             the marble — the board reads flat and even under every light */
          envMapIntensity={0}
          roughness={1}
          metalness={0}
          emissive={
            legal
              ? BOARD.highlight
              : siege
                ? siege
                : ritual
                  ? ritual
                  : baseColor
                    ? baseColor
                    : '#000000'
          }
          emissiveIntensity={
            legal ? 0.4 : siege ? 0.55 : ritual ? 0.16 : baseColor ? 0.1 : 0
          }
        />
      </mesh>

      {/* Translucent team wash sitting above the painted art, so the base square
          reads as that team's colour while the artwork still shows beneath.
          Hidden while under siege so the attacker's exact colour shows alone. */}
      {baseColor && !legal && !siege && (
        <mesh position={[0, TILE_TOP + 0.008, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[CELL * TILE_INSET, CELL * TILE_INSET]} />
          <meshBasicMaterial color={baseColor} transparent opacity={0.55} depthWrite={false} />
        </mesh>
      )}

      {siege && !legal && <SiegeGlow color={siege} />}
      {ritual && !legal && !siege && <RitualGlow color={ritual} />}

      {legal && (
        <mesh position={[0, TILE_TOP + 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.16, 0.3, 24]} />
          <meshBasicMaterial color={'#eafff6'} transparent opacity={0.85} />
        </mesh>
      )}
      {target && (
        <mesh position={[0, TILE_TOP + 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.3, 0.46, 28]} />
          <meshBasicMaterial color={BOARD.target} transparent opacity={0.95} />
        </mesh>
      )}
      {/* Nova's reach: all 8 squares round the Mage wash amber, and every enemy
          it will destroy, diagonals included, gets the red "will be hit" ring. */}
      {nova && (
        <mesh position={[0, TILE_TOP + 0.016, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={2}>
          <planeGeometry args={[CELL * TILE_INSET, CELL * TILE_INSET]} />
          <meshBasicMaterial
            color={BOARD.nova}
            transparent
            opacity={nova === 'victim' ? 0.75 : 0.55}
            depthWrite={false}
          />
        </mesh>
      )}
      {nova === 'victim' && !target && (
        <mesh position={[0, TILE_TOP + 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.3, 0.46, 28]} />
          <meshBasicMaterial color={BOARD.target} transparent opacity={0.95} />
        </mesh>
      )}
      {hint && <HintRing />}
    </group>
  );
}

/** Raised gold lattice: one frame-ring per cell, standing proud around each
 *  recessed tile so the trim reads as an embossed grid. */
function GoldInlay() {
  const cells = useMemo(() => allCells(), []);
  const mat = useGoldMaterial(0.14);
  const ring = useMemo(() => {
    const outer = CELL / 2;
    const inner = (CELL * (TILE_INSET + 0.03)) / 2; // hole slightly > tile → clean reveal
    const s = new THREE.Shape();
    s.moveTo(-outer, -outer);
    s.lineTo(outer, -outer);
    s.lineTo(outer, outer);
    s.lineTo(-outer, outer);
    s.lineTo(-outer, -outer);
    const hole = new THREE.Path();
    hole.moveTo(-inner, -inner);
    hole.lineTo(inner, -inner);
    hole.lineTo(inner, inner);
    hole.lineTo(-inner, inner);
    hole.lineTo(-inner, -inner);
    s.holes.push(hole);
    return new THREE.ExtrudeGeometry(s, {
      depth: GOLD_H,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.02,
      bevelSegments: 1,
    });
  }, []);

  return (
    <group>
      {cells.map((cell) => {
        const pos = cellToWorld(cell, 0);
        return (
          <mesh
            key={cellKey(cell)}
            geometry={ring}
            material={mat}
            position={[pos[0], GOLD_TOP - GOLD_H, pos[2]]}
            rotation={[-Math.PI / 2, 0, 0]}
            castShadow
            receiveShadow
          />
        );
      })}
    </group>
  );
}

/** Which colour sits on each seat (0 top, clockwise). Seated players keep
 *  their seats; any free seat gets a non-playing colour, in clockwise order
 *  from the first player, so all four home rows always show a team colour. */
function seatColors(players: PlayerColor[], seats: Record<PlayerColor, number>): PlayerColor[] {
  const out: (PlayerColor | null)[] = [null, null, null, null];
  for (const p of players) out[seats[p]] = p;
  const start = SEAT_ORDER.indexOf(players[0] ?? 'red');
  const spare = [1, 2, 3].map((i) => SEAT_ORDER[(start + i) % 4]).filter((c) => !players.includes(c));
  const firstSeat = players.length ? seats[players[0]] : 0;
  for (let i = 1; i < 4; i++) {
    const seat = (firstSeat + i) % 4;
    if (!out[seat]) out[seat] = spare.shift() ?? null;
  }
  return out.map((c, i) => c ?? SEAT_ORDER[i]);
}

/** The board artwork as a texture: sRGB, sharp at a glance angle. */
function useBoardArt(url: string): THREE.Texture {
  const base = useTexture(url) as THREE.Texture;
  return useMemo(() => {
    const t = base.clone();
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  }, [base]);
}

/**
 * The whole printed board under the grid: border, "MageStone" lettering and
 * the four corner banks. A thin dark slab with the art on top, sitting on the
 * table and just below the tiles' tops (the tiles cover its middle).
 */
function BoardArt({ map }: { map: THREE.Texture }) {
  const size = ART_CELLS * CELL;
  // Kept well below the tiles' tops, and well above the slab, so no two
  // surfaces are close enough to fight in the depth buffer (that flickered).
  const top = TILE_TOP - 0.03;
  return (
    <group>
      <mesh position={[0, (TABLE_TOP_Y + top) / 2, 0]} receiveShadow castShadow>
        <boxGeometry args={[size, top - TABLE_TOP_Y, size]} />
        <meshStandardMaterial color={'#0a1c13'} roughness={1} metalness={0} envMapIntensity={0} />
      </mesh>
      <mesh position={[0, ART_Y, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[size, size]} />
        <meshStandardMaterial map={map} roughness={1} metalness={0} envMapIntensity={0} />
      </mesh>
    </group>
  );
}

/** The W / M / P on each home square, laid over the team-colour wash so they
 *  stay crisp whoever sits there. */
function HomeLetters() {
  const map = useBoardArt(LETTERS_URL);
  const size = ART_CELLS * CELL;
  return (
    <mesh position={[0, TILE_TOP + 0.016, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={1}>
      <planeGeometry args={[size, size]} />
      <meshBasicMaterial map={map} transparent depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

/** Each seated player's Activated MageStone bank (the corner on their left):
 *  a wash of their colour in the gold ring, and every Activated stone their
 *  Mage holds stacked there as a coin. */
function ActivatedBanks({ colorBySeat }: { colorBySeat: PlayerColor[] }) {
  const game = useGame((s) => s.game);
  const tokens = useTokens();
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const st of game.stones) {
      if (!st.activated || !st.carrier) continue;
      const owner = st.carrier.split('-')[0]; // unit ids are `${colour}-${n}`
      m.set(owner, (m.get(owner) ?? 0) + 1);
    }
    return m;
  }, [game.stones]);
  return (
    <group>
      {SEAT_ORDER.map((_, seat) => {
        const p = colorBySeat[seat];
        const [x, z] = bankCentre(seat);
        const n = counts.get(p) ?? 0;
        return (
          <group key={seat} position={[x, ART_Y, z]}>
            <mesh position={[0, 0.006, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <circleGeometry args={[BANK_R, 48]} />
              <meshBasicMaterial color={ENAMEL[p]} transparent opacity={0.55} depthWrite={false} />
            </mesh>
            {tokens &&
              Array.from({ length: n }).map((_, i) => (
                <BankCoin key={i} index={i} texture={tokens.activated} />
              ))}
          </group>
        );
      })}
    </group>
  );
}

/** One Activated MageStone coin in a bank — the same 25.4 mm chip as on the
 *  board, stacked. */
function BankCoin({ index, texture }: { index: number; texture: THREE.Texture }) {
  const y = TOKEN_H / 2 + index * TOKEN_H;
  return (
    <group position={[0, y, 0]}>
      <mesh castShadow receiveShadow>
        <cylinderGeometry args={[TOKEN_R, TOKEN_R, TOKEN_H, 48]} />
        <meshStandardMaterial color={'#b8902f'} roughness={0.55} metalness={0.15} emissive={'#b8902f'} emissiveIntensity={0.2} />
      </mesh>
      <mesh position={[0, TOKEN_H / 2 + 0.012, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[TOKEN_R * 2 * 1.08, TOKEN_R * 2 * 1.08]} />
        <meshBasicMaterial map={texture} transparent alphaTest={0.5} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  );
}

export function Board() {
  const cells = useMemo(() => allCells(), []);
  const map = useBoardArt(ART_URL);
  const bump = useMemo(() => groundBumpTexture(), []);
  const game = useGame((s) => s.game);
  const selUnit = useGame((s) => s.selectedUnitId);
  const selDie = useGame((s) => s.selectedDieId);
  const tutRestrict = useGame(activeRestrict);

  const legalKeys = useMemo(
    () => new Set(moveDestinations(game, selUnit, selDie, tutRestrict).map(cellKey)),
    [game, selUnit, selDie, tutRestrict],
  );
  const targetKeys = useMemo(() => {
    const ids = attackTargetIds(game, selUnit, tutRestrict);
    return new Set(game.units.filter((u) => ids.has(u.id)).map((u) => cellKey(u.cell)));
  }, [game, selUnit, tutRestrict]);
  // Nova's blast, shown whenever the selected Mage could cast it right now.
  const myTurnHere = useGame(
    (s) => !s.bots[s.game.current] && (!s.online || s.game.current === s.myColor),
  );
  const novaCells = useMemo(() => {
    const m = new Map<string, 'area' | 'victim'>();
    if (!myTurnHere || !selUnit || game.turnPhase !== 'act') return m;
    const mage = unitById(game, selUnit);
    if (!mage || mage.kind !== 'mage' || !canNova(game, mage.id) || !tutAllows(tutRestrict, 'nova')) return m;
    const victims = new Set(novaVictims(game, mage.id).map((u) => cellKey(u.cell)));
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const r = mage.cell.r + dr;
        const c = mage.cell.c + dc;
        if (!exists(r, c)) continue;
        const k = cellKey({ r, c });
        m.set(k, victims.has(k) ? 'victim' : 'area');
      }
    }
    return m;
  }, [game, selUnit, tutRestrict, myTurnHere]);
  // A live hint lights its square (dropped as soon as the board changes).
  const hintKey = useGame((s) => (s.hint && s.hint.forGame === s.game && s.hint.cell ? cellKey(s.hint.cell) : null));

  // Home-base tiles get their seated team's colour. Seats are decoupled from
  // colour, so look up which playing colour occupies each edge this game.
  // Empty seats (2-player games) still show a real team colour: the colours
  // not playing fill the free sides in clockwise order, as on the printed board.
  const colorBySeat = useMemo(() => seatColors(game.players, game.seats), [game.players, game.seats]);
  const seatColor = useMemo(() => colorBySeat.map((p) => ENAMEL[p]), [colorBySeat]);

  // While a Rite is running, the Nexus lights up in the ritualist's colour —
  // the four squares that have to stay clear of enemies for it to stand. Fixed
  // board geometry, so the set is built once.
  const ritualColor = game.ritual ? COLORS[game.ritual.player] : null;
  const ritualKeys = useMemo(() => new Set(NEXUS_CELLS.map(cellKey)), []);

  // Seats whose base is under siege → the dominant besieger's colour, so the
  // base glows in the colour of the team claiming it.
  const siegeGlowBySeat = useMemo(() => {
    const m = new Map<number, string>();
    for (const p of siegedPlayers(game)) {
      const attacker = besiegersOf(game, p)[0];
      if (attacker) m.set(game.seats[p], COLORS[attacker]);
    }
    return m;
  }, [game]);

  return (
    <group>
      <Tabletop />
      <TableStand />
      <BoardArt map={map} />
      <GoldInlay />
      {cells.map((cell) => {
        const k = cellKey(cell);
        const rot = edgeRotation(cell.r, cell.c);
        const baseColor = rot !== null ? seatColor[rot] ?? null : null;
        return (
          <Tile
            key={k}
            cell={cell}
            map={map}
            bump={bump}
            legal={legalKeys.has(k)}
            target={targetKeys.has(k)}
            nova={novaCells.get(k) ?? null}
            hint={hintKey === k}
            baseColor={baseColor}
            siege={rot !== null ? siegeGlowBySeat.get(rot) ?? null : null}
            ritual={ritualColor && ritualKeys.has(k) ? ritualColor : null}
          />
        );
      })}
      <HomeLetters />
      <ActivatedBanks colorBySeat={colorBySeat} />
    </group>
  );
}
