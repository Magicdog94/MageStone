import { describe, expect, it } from 'vitest';
import { createGame } from './setup';
import { canRitual, checkVictory, syncStones, winStones } from './rules';
import type { GameState } from './types';

const base = (): GameState => ({ ...createGame(['red', 'green']), turnPhase: 'act' });

describe('game variants', () => {
  it('Short Game: a Mage home with 4 Activated stones wins', () => {
    let g: GameState = { ...base(), stonesToWin: 4 };
    expect(winStones(g)).toBe(4);
    const ids = g.stones.slice(0, 4).map((s) => s.id);
    g = syncStones({ ...g, stones: g.stones.map((s) => (ids.includes(s.id) ? { ...s, carrier: 'red-m', activated: true } : s)) });
    g = checkVictory(g);
    expect(g.winner).toBe('red');
    expect(g.winMethod).toBe('MageStone');
  });

  it('Full game: 4 stones at home is not yet a win', () => {
    let g = base();
    const ids = g.stones.slice(0, 4).map((s) => s.id);
    g = syncStones({ ...g, stones: g.stones.map((s) => (ids.includes(s.id) ? { ...s, carrier: 'red-m', activated: true } : s)) });
    expect(checkVictory(g).winner).toBeNull();
  });

  it('No Rite: a Priest on a clear Nexus cannot begin the Ritual', () => {
    const g0 = base();
    const g = { ...g0, units: g0.units.map((u) => (u.id === 'red-p' ? { ...u, cell: { r: 7, c: 7 } } : u)) };
    expect(canRitual(g, 'red-p')).toBe(true);
    expect(canRitual({ ...g, noRitual: true }, 'red-p')).toBe(false);
  });
});
