// Bot-vs-bot balance arena. Skipped in the normal test run; run with
//   ARENA=1 ARENA_GAMES=40 ARENA_LEVEL=medium npx vitest run src/game/arena.test.ts
// Optional dials: ARENA_PLAYERS=2|4, ARENA_SEED offset, and any rule knobs the
// game state carries: ARENA_GRAVES (per player), ARENA_LAST=0|1 (Last Stand),
// ARENA_STONES (stones to win), ARENA_NORITE=1.
import { describe, it } from 'vitest';
import { createGame } from './setup';
import { chooseAction, setSearchBudget, type BotAction, type BotLevel } from './bot';
import {
  activate,
  beginRitual,
  collect,
  endActivation,
  gameOver,
  moveUnit,
  plannedAttackers,
  resolveAttack,
  resolveBolt,
  resolveNova,
  resurrect,
} from './rules';
import type { GameState, PlayerColor } from './types';

const env = process.env;
const ON = env.ARENA === '1';

function apply(g: GameState, a: BotAction): GameState {
  switch (a.type) {
    case 'move':
      return moveUnit(g, a.unitId, a.dieId, a.dest);
    case 'attack':
      return resolveAttack(g, plannedAttackers(g, a.unitId, a.targetId), a.targetId);
    case 'bolt':
      return resolveBolt(g, a.unitId, a.targetId);
    case 'nova':
      return resolveNova(g, a.unitId);
    case 'collect':
      return collect(g, a.unitId);
    case 'activate':
      return activate(g, a.unitId);
    case 'resurrect':
      return resurrect(g, a.unitId);
    case 'ritual':
      return beginRitual(g, a.unitId);
  }
}

export interface ArenaResult {
  winner: PlayerColor | null;
  method: string;
  rounds: number;
  first: PlayerColor;
}

export function playOne(level: BotLevel, players: number, tweak: (g: GameState) => GameState): ArenaResult {
  const colors: PlayerColor[] = players === 4 ? ['red', 'blue', 'green', 'yellow'] : ['red', 'green'];
  let g = tweak(createGame(colors));
  const first = g.current;
  let steps = 0;
  while (!gameOver(g) && g.turn <= 60 && steps < 6000) {
    steps++;
    const a = chooseAction(g, level);
    const next = a ? apply(g, a) : g;
    g = next === g ? endActivation(g) : next;
  }
  return { winner: g.winner, method: g.winMethod ?? 'Cap', rounds: g.turn, first };
}

describe.skipIf(!ON)('arena', () => {
  it('plays bot games and reports how they end', () => {
    setSearchBudget(Number(env.ARENA_BUDGET ?? 120));
    const games = Number(env.ARENA_GAMES ?? 20);
    const level = (env.ARENA_LEVEL ?? 'medium') as BotLevel;
    const players = Number(env.ARENA_PLAYERS ?? 2);
    const tweak = (g: GameState): GameState => ({
      ...g,
      ...(env.ARENA_GRAVES ? { graveBank: Number(env.ARENA_GRAVES) * g.players.length } : {}),
      ...(env.ARENA_LAST ? { lastStand: env.ARENA_LAST === '1' } : {}),
      ...(env.ARENA_STONES ? { stonesToWin: Number(env.ARENA_STONES) } : {}),
      ...(env.ARENA_NORITE === '1' ? { noRitual: true } : {}),
    });
    const tally: Record<string, number> = {};
    let firstWins = 0;
    let decided = 0;
    let rounds = 0;
    for (let i = 0; i < games; i++) {
      const r = playOne(level, players, tweak);
      tally[r.method] = (tally[r.method] ?? 0) + 1;
      if (r.winner) {
        decided++;
        if (r.winner === r.first) firstWins++;
      }
      rounds += r.rounds;
    }
    console.log(
      `ARENA ${JSON.stringify({ games, level, players, tally, firstWinPct: Math.round((100 * firstWins) / Math.max(1, decided)), avgRounds: +(rounds / games).toFixed(1), knobs: { graves: env.ARENA_GRAVES, last: env.ARENA_LAST, stones: env.ARENA_STONES, noRite: env.ARENA_NORITE } })}`,
    );
  }, 3_600_000);
});
