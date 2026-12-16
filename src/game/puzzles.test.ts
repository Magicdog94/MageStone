import { describe, expect, it } from 'vitest';
import { PUZZLES, dailyPuzzle, type Puzzle } from './puzzles';
import { endActivation, moveUnit, resolveBolt, resolveNova } from './rules';
import type { GameState } from './types';

function play(p: Puzzle): GameState {
  let g = p.build();
  for (const step of p.solution) {
    const before = g;
    if ('move' in step) g = moveUnit(g, step.move, '', step.to);
    else if ('bolt' in step) g = resolveBolt(g, step.bolt, step.at);
    else g = resolveNova(g, step.nova);
    expect(g, `${p.id}: step ${JSON.stringify(step)} was refused`).not.toBe(before);
  }
  return g;
}

describe('daily puzzles', () => {
  for (const p of PUZZLES) {
    it(`${p.id}: the solution wins for Red`, () => {
      expect(play(p).winner).toBe('red');
    });
    it(`${p.id}: doing nothing does not win`, () => {
      const g = endActivation(p.build());
      expect(g.winner).toBeNull();
      expect(g.current).toBe('green');
    });
    it(`${p.id}: starts with Red to play and nobody on the same square`, () => {
      const g = p.build();
      expect(g.current).toBe('red');
      const keys = g.units.map((u) => `${u.cell.r},${u.cell.c}`);
      expect(new Set(keys).size).toBe(keys.length);
    });
  }
  it('gives a puzzle for any day', () => {
    expect(PUZZLES).toContain(dailyPuzzle(new Date('2026-12-16')));
  });
});
