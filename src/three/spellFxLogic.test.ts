import { describe, expect, it } from 'vitest';
import { createGame } from '../game/setup';
import type { GameState } from '../game/types';
import { fxFromChange } from './spellFxLogic';

const base = (): GameState => createGame(['red', 'green']);

describe('fxFromChange', () => {
  it('plays nothing when no new log line', () => {
    const g = base();
    expect(fxFromChange(g, { ...g })).toEqual([]);
  });

  it('finds a Bolt from the Mage to where its spent stone dropped', () => {
    const g = base();
    const mage = g.units.find((u) => u.kind === 'mage' && u.owner === 'red')!;
    const stones = g.stones.map((s, i) => (i === 0 ? { ...s, carrier: mage.id, activated: true } : s));
    const prev = { ...g, stones };
    const next = {
      ...prev,
      stones: prev.stones.map((s, i) => (i === 0 ? { ...s, carrier: null, cell: { r: 5, c: 7 } } : s)),
      log: [...prev.log, "red's Mage bolts green's warrior — only a Mage can block it! "],
    };
    expect(fxFromChange(prev, next)).toEqual([
      { kind: 'bolt', from: mage.cell, to: { r: 5, c: 7 }, color: expect.any(String) },
    ]);
  });

  it('finds a Nova on the Mage square', () => {
    const g = base();
    const mage = g.units.find((u) => u.kind === 'mage' && u.owner === 'green')!;
    const next = { ...g, log: [...g.log, "green's Mage unleashes a NOVA — 2 enemy unit(s) consumed!"] };
    expect(fxFromChange(g, next)).toEqual([{ kind: 'nova', at: mage.cell, color: expect.any(String) }]);
  });

  it('finds a raised Warrior on its old gravestone', () => {
    const g = base();
    const w = g.units.find((u) => u.kind === 'warrior' && u.owner === 'red')!;
    const cell = { r: 8, c: 3 };
    const prev = { ...g, gravestones: [{ id: 'g1', cell }], units: g.units.filter((u) => u.id !== w.id) };
    const next = {
      ...g,
      units: g.units.map((u) => (u.id === w.id ? { ...u, cell } : u)),
      gravestones: [],
      log: [...g.log, "red's Priest resurrects a Warrior — that Gravestone leaves the game."],
    };
    expect(fxFromChange(prev, next)).toEqual([{ kind: 'raise', at: cell, color: expect.any(String) }]);
  });
});
