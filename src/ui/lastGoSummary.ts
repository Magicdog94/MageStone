import type { Cell, GameState, PlayerColor, UnitKind } from '../game/types';

// Pure summary of one go, for the "last go" card and board trails.

export interface GoMove {
  id: string;
  kind: UnitKind;
  owner: PlayerColor;
  from: Cell;
  to: Cell;
}

export interface LastGo {
  player: PlayerColor;
  /** The game the go ended in, so stale summaries are never shown. */
  turn: number;
  moves: GoMove[];
  /** Plain-words lines for the card. */
  lines: string[];
}

/** Log lines that are bookkeeping, not something a player did. */
const NOISE = [/^— /, /'s go: /, /^Round \d+/, /The Rite burns on/, / passes — /, /ends their go/];

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Summarise one go from the board at its start to the board at its end. Pure. */
export function summariseGo(start: GameState, end: GameState, player: PlayerColor): LastGo {
  const moves: GoMove[] = [];
  for (const u of end.units) {
    if (u.owner !== player) continue;
    const before = start.units.find((b) => b.id === u.id);
    if (!before) continue;
    if (before.cell.r === u.cell.r && before.cell.c === u.cell.c) continue;
    // A Priest that raises a Warrior steps back one square: still one move.
    moves.push({ id: u.id, kind: u.kind, owner: u.owner, from: before.cell, to: u.cell });
  }
  const lines: string[] = [];
  for (const m of moves) {
    const d = Math.abs(m.from.r - m.to.r) + Math.abs(m.from.c - m.to.c);
    lines.push(`${cap(m.kind)} moved ${d} square${d === 1 ? '' : 's'}`);
  }
  const fresh = end.log.slice(Math.min(start.log.length, end.log.length));
  for (const raw of fresh) {
    if (NOISE.some((re) => re.test(raw))) continue;
    lines.push(cap(raw.trim()));
  }
  if (lines.length === 0) lines.push('Passed without moving');
  return { player, turn: end.turn, moves, lines };
}

