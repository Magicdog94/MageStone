import { createGame } from './setup';
import { syncStones } from './rules';
import type { Cell, GameState } from './types';

// ---- Daily puzzles -----------------------------------------------------------
// "Win in one go" positions. You play Red, the board is fixed, and the puzzle
// is solved if Red wins before the go ends. Every puzzle can be won without a
// single dice roll (a march home, a Bolt at a Warrior, a Nova), so a correct
// answer always works. puzzles.test.ts plays each solution through the engine.

export interface Puzzle {
  id: string;
  title: string;
  /** What to achieve, in one line. */
  goal: string;
  /** A nudge, shown on request. */
  hint: string;
  build: () => GameState;
  /** The intended answer, as engine steps (checked by the tests). */
  solution: SolutionStep[];
}

export type SolutionStep =
  | { move: string; to: Cell }
  | { bolt: string; at: string }
  | { nova: string };

const at = (r: number, c: number): Cell => ({ r, c });

/** Red to play a fresh go on a hand-set board. `units` maps unit id → square;
 *  units not listed stay where they are, ids mapped to null leave the board. */
function position(
  units: Record<string, Cell | null>,
  opts: {
    /** Stones the Red Mage holds. */
    held?: { activated: number; carried: number };
    /** Activated stones lying loose on these squares. */
    loose?: Cell[];
    /** Green has already used its Last Stand. */
    greenStandUsed?: boolean;
  } = {},
): GameState {
  let g = createGame(['red', 'green']);
  g = {
    ...g,
    units: g.units
      .filter((u) => units[u.id] !== null)
      .map((u) => (units[u.id] ? { ...u, cell: { ...units[u.id]! } } : u)),
    lastStandUsed: opts.greenStandUsed ? ['green'] : [],
  };
  // Hand out stone tokens: held ones to the Red Mage, then any loose ones.
  const stones = g.stones.map((s) => ({ ...s }));
  let i = 0;
  const take = () => stones[i++];
  for (let k = 0; k < (opts.held?.activated ?? 0); k++) Object.assign(take(), { carrier: 'red-m', activated: true });
  for (let k = 0; k < (opts.held?.carried ?? 0); k++) Object.assign(take(), { carrier: 'red-m', activated: false });
  for (const cell of opts.loose ?? []) Object.assign(take(), { carrier: null, activated: true, cell: { ...cell } });
  // Every other stone is moved off to the far left and right edges, out of
  // the way of the puzzle (they stay on the board, Unactivated).
  const parked = [at(6, 0), at(7, 0), at(8, 0), at(9, 0), at(6, 15), at(7, 15), at(8, 15), at(9, 15)];
  let p = 0;
  for (const s of stones.slice(i)) Object.assign(s, { carrier: null, activated: false, cell: parked[p++ % parked.length] });
  return syncStones({ ...g, stones });
}

const greenWarriorsGone = {
  'green-w1': null,
  'green-w2': null,
  'green-w3': null,
  'green-w4': null,
  'green-w5': null,
  'green-w6': null,
} as const;

export const PUZZLES: Puzzle[] = [
  {
    id: 'long-road',
    title: 'The Long Road Home',
    goal: 'Your Mage carries 6 MageStones. Win by MageStone this go.',
    hint: 'Stones activate the moment the Mage stands on your own base, the red row.',
    build: () => position({ 'red-m': at(8, 8) }, { held: { activated: 0, carried: 6 } }),
    solution: [{ move: 'red-m', to: at(0, 8) }],
  },
  {
    id: 'make-way',
    title: 'Make Way',
    goal: 'Your Mage carries 6 MageStones, but the road is blocked. Win this go.',
    hint: 'One of your own Warriors is in the way. Every square counts: you have exactly 8.',
    build: () =>
      position({ 'red-m': at(7, 8), 'red-w4': at(4, 8) }, { held: { activated: 0, carried: 6 } }),
    solution: [
      { move: 'red-w4', to: at(4, 9) },
      { move: 'red-m', to: at(0, 8) },
    ],
  },
  {
    id: 'clear-shot',
    title: 'Clear Shot',
    goal: 'Green has one Warrior left and its Last Stand is spent. Win by Conquest.',
    hint: 'A Bolt flies as far as your squares left and hits the first unit in line.',
    build: () =>
      position(
        { ...greenWarriorsGone, 'green-w1': at(10, 6), 'red-m': at(3, 6), 'red-w3': at(6, 6) },
        { held: { activated: 1, carried: 0 }, greenStandUsed: true },
      ),
    solution: [
      { move: 'red-w3', to: at(6, 7) },
      { bolt: 'red-m', at: 'green-w1' },
    ],
  },
  {
    id: 'find-the-line',
    title: 'Find the Line',
    goal: 'Green has one Warrior left and its Last Stand is spent. Win by Conquest.',
    hint: 'The Green Priest would take the Bolt. Line up from the other side.',
    build: () =>
      position(
        { ...greenWarriorsGone, 'green-w1': at(9, 7), 'green-p': at(7, 7), 'red-m': at(5, 4) },
        { held: { activated: 1, carried: 0 }, greenStandUsed: true },
      ),
    solution: [
      { move: 'red-m', to: at(9, 4) },
      { bolt: 'red-m', at: 'green-w1' },
    ],
  },
  {
    id: 'nova-finish',
    title: 'Nova Finish',
    goal: 'Green has two Warriors left and its Last Stand is spent. Win by Conquest.',
    hint: 'Nova destroys every enemy in the 8 squares around your Mage, diagonals too.',
    build: () =>
      position(
        { ...greenWarriorsGone, 'green-w1': at(8, 5), 'green-w2': at(8, 7), 'red-m': at(7, 1) },
        { held: { activated: 4, carried: 0 }, greenStandUsed: true },
      ),
    solution: [{ move: 'red-m', to: at(7, 6) }, { nova: 'red-m' }],
  },
  {
    id: 'sixth-stone',
    title: 'The Sixth Stone',
    goal: 'Your Mage is home with 5 Activated stones. Win by MageStone this go.',
    hint: 'An Activated stone counts the moment it is picked up, and it lies on your base.',
    build: () =>
      position(
        { 'red-w3': at(2, 6), 'red-p': at(0, 6), 'red-w1': at(1, 4), 'red-w2': at(1, 5) },
        { held: { activated: 5, carried: 0 }, loose: [at(0, 4)] },
      ),
    solution: [
      { move: 'red-p', to: at(1, 6) },
      { move: 'red-m', to: at(0, 4) },
    ],
  },
];

/** Today's puzzle: one a day, in order, the same for everyone. */
export function dailyPuzzle(now = new Date()): Puzzle {
  const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
  return PUZZLES[day % PUZZLES.length];
}

export const puzzleById = (id: string) => PUZZLES.find((p) => p.id === id);
