import type { Cell, GameState, PlayerColor } from '../game/types';
import { COLORS } from './coords';

// Which spell / big-moment effects a game-state change should play. Read off
// the GAME STATE (new log lines, a gravestone turning into a Warrior), never
// off the button that caused it, so the same effects play for your own moves,
// the bots' and an online opponent's.

export type FxSpec =
  | { kind: 'bolt'; from: Cell; to: Cell; color: string }
  | { kind: 'nova'; at: Cell; color: string }
  | { kind: 'raise'; at: Cell; color: string };
export const FX_LIFE: Record<FxSpec['kind'], number> = { bolt: 0.9, nova: 1.3, raise: 1.6 };

/** Work out which effects a game-state change should play. Pure, so it can be
 *  unit-tested without a renderer. */
export function fxFromChange(prev: GameState, next: GameState): FxSpec[] {
  if (prev === next || next.log.length <= prev.log.length) return [];
  // A new game (or a reload) is not a move.
  if (next.log.length - prev.log.length > 12) return [];
  const fresh = next.log.slice(prev.log.length);
  const out: FxSpec[] = [];
  for (const line of fresh) {
    const owner = (Object.keys(COLORS) as PlayerColor[]).find((p) => line.startsWith(`${p}'s Mage`));
    if (owner && line.includes('Mage bolts')) {
      const mage = prev.units.find((u) => u.kind === 'mage' && u.owner === owner);
      // The spent stone drops where the bolt struck: it was carried by this
      // Mage before and lies on the board now.
      const spent = next.stones.find((st) => {
        const before = prev.stones.find((b) => b.id === st.id);
        return before?.carrier === mage?.id && !st.carrier;
      });
      if (mage && spent) out.push({ kind: 'bolt', from: mage.cell, to: spent.cell, color: COLORS[owner] });
    } else if (owner && line.includes('NOVA')) {
      const mage = next.units.find((u) => u.kind === 'mage' && u.owner === owner);
      if (mage) out.push({ kind: 'nova', at: mage.cell, color: COLORS[owner] });
    }
  }
  if (fresh.some((l) => l.includes('Priest resurrects a Warrior'))) {
    // The raised Warrior stands on the square its gravestone was on.
    for (const g of prev.gravestones) {
      if (next.gravestones.some((h) => h.id === g.id)) continue;
      const w = next.units.find(
        (u) => u.kind === 'warrior' && u.cell.r === g.cell.r && u.cell.c === g.cell.c,
      );
      if (w) out.push({ kind: 'raise', at: g.cell, color: COLORS[w.owner] });
    }
  }
  return out;
}

