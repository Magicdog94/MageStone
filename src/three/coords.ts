import { N } from '../game/board';
import type { Cell, PlayerColor } from '../game/types';

export const CELL = 1;

// True scale: one cell is a 28 mm square on the printed board. MageStone and
// Gravestone tokens are 25.4 mm stacking coins, miniatures stand on 25 mm bases.
export const MM = CELL / 28;
export const TOKEN_R = (25.4 * MM) / 2;
export const TOKEN_H = 0.08; // coin thickness (≈2.2 mm)
export const UNIT_BASE = 25 * MM;
const OFFSET = (N - 1) / 2;

/** Board cell → world position (board lies on the XZ plane, Y up). */
export function cellToWorld(cell: Cell, y = 0): [number, number, number] {
  return [(cell.c - OFFSET) * CELL, y, (cell.r - OFFSET) * CELL];
}

const STANDARD: Record<PlayerColor, string> = {
  red: '#c0392b',
  blue: '#2e6da4',
  green: '#3a8a4f',
  yellow: '#c9a227',
};
// Colour-blind friendly team colours (from the Okabe-Ito palette): red and
// green become vermillion and bluish green, which differ in lightness as well
// as hue, so they still part for red-green colour blindness.
const CVD: Record<PlayerColor, string> = {
  red: '#d55e00',
  blue: '#0072b2',
  green: '#009e73',
  yellow: '#f0e442',
};

export const CVD_KEY = 'ms-cvd';
const cvdSaved = (() => {
  try {
    return localStorage.getItem(CVD_KEY) === '1';
  } catch {
    return false;
  }
})();

/** Team colours. Mutated in place by `applyPalette`, so every reader keeps
 *  one reference; the scene and HUD are remounted when it changes. */
export const COLORS: Record<PlayerColor, string> = { ...(cvdSaved ? CVD : STANDARD) };

export function applyPalette(cvd: boolean) {
  Object.assign(COLORS, cvd ? CVD : STANDARD);
}
export const cvdAtStart = cvdSaved;

/** Team symbols shown under each unit in colour-blind mode, so a team never
 *  rests on colour alone: polygon side counts for a flat marker. */
export const TEAM_SIDES: Record<PlayerColor, number> = { red: 3, blue: 4, green: 32, yellow: 6 };

// Top surface of the (debossed) marble tiles, where pieces stand — set below
// the raised gold trim so tiles read as recessed pockets.
export const TILE_SURFACE = 0.18;

// Half-width of the SQUARE tabletop the board sits on. The board spans ±8, so
// this leaves a wooden strip around it — where the dice are rolled. Shared by
// the table slab (Board.tsx) and the dice tray (Dice.tsx).
export const TABLE_HALF = 13.6;

// The smithy floor (world Y). The board is a real ~0.5 m chessboard (1 m ≈ 32
// units), and the tabletop sits at y≈0 — so a floor at −48 puts the playing
// surface 1.5 m off the ground: seated-player height, with the wall banners
// visible behind the board. Shared by the table stand (Board.tsx) and the room
// (Scene.tsx / Decor.tsx) so they always meet.
export const FLOOR_Y = -48;

export const BOARD = {
  // Themed emerald-marble surface with the gold arcane inlay + Nexus emblem,
  // framed by the raised gold lattice.
  highlight: '#56e0a8', // legal-move tile tint
  target: '#ff5a4d', // attack-target ring
  nova: '#ff9a1f', // Nova blast-area wash
  hint: '#6fd3ff', // hint ring
  gold: '#cba65a', // gold lattice + nexus tiles
  stone: '#dfeae2', // neutral tile multiplier — lets the emerald marble show
  nexus: '#e2cb9c', // light gilded multiplier — lets the drawn Nexus emblem read
};
