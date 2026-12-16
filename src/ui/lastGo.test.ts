import { describe, expect, it } from 'vitest';
import { createGame } from '../game/setup';
import { summariseGo } from './lastGoSummary';

describe('summariseGo', () => {
  it('lists moved units and real events, not bookkeeping', () => {
    const start = createGame(['red', 'green']);
    const w = start.units.find((u) => u.owner === 'red' && u.kind === 'warrior')!;
    const to = { r: w.cell.r - 3, c: w.cell.c };
    const end = {
      ...start,
      units: start.units.map((u) => (u.id === w.id ? { ...u, cell: to } : u)),
      log: [...start.log, "red's Mage collects 1 MageStone(s).", '— Round 2.', "green's go: 8 squares across up to 3 units."],
    };
    const s = summariseGo(start, end, 'red');
    expect(s.moves).toEqual([{ id: w.id, kind: 'warrior', owner: 'red', from: w.cell, to }]);
    expect(s.lines).toEqual(['Warrior moved 3 squares', "Red's Mage collects 1 MageStone(s)."]);
  });

  it('says when a player passed', () => {
    const g = createGame(['red', 'green']);
    expect(summariseGo(g, g, 'green').lines).toEqual(['Passed without moving']);
  });
});
