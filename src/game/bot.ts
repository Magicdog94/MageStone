// AI opponents. Pure decision functions over GameState — no React, no store, no
// side effects. The UI's BotDriver asks "what next?" one step at a time (one
// discard, one move, one action per call) and executes the answer through the
// same store actions a human uses, so bots stay engine-legal by construction.
//
// Three difficulties:
//   easy   — mostly random: wanders, only takes obvious opportunities.
//   medium — greedy objectives: collects/activates stones, decent attacks,
//            resurrections, marches units somewhere useful.
//   hard   — a SEARCH BRAIN. It plans several plays ahead through the pure
//            engine: candidate plays are simulated for real (move → collect →
//            activate chains, coordinated attacks, sorcery), combats branch
//            into win/lose futures weighted by their true odds (expectimax),
//            and every end position is scored by a positional evaluation that
//            prices in the opponent's best likely reply. Discards are chosen
//            by test-planning the turn with each possible keep-set of dice.
//
// NO CHEATING: the brain sees exactly what a human sees — the board and its
// own already-rolled dice. Future rolls are handled as probabilities, never
// peeked (hypothetical combat branches are built with rigged RNGs on scratch
// states; the live game still rolls real dice). It acts only through the same
// legal, engine-validated plays a human has.

import {
  MAX_WARRIORS,
  STONES_TO_WIN,
  winStones,
  activate,
  attackTargets,
  availableDice,
  beginRitual,
  boltTargets,
  canAct,
  canActivate,
  canBolt,
  canCollect,
  canDieMoveUnit,
  canNova,
  canResurrect,
  canRitual,
  collect,
  combatOdds,
  diceLeft,
  dieSpentBy,
  endActivation,
  budgetOf,
  graveAt,
  gravestoneBank,
  gravestoneCapacity,
  isBudget,
  legalMoves,
  moveDistance,
  movesLeft,
  magePowerDie,
  moveUnit,
  novaVictims,
  NOVA_COST,
  RITUAL_AREA,
  plannedAttackers,
  resolveAttack,
  resolveBolt,
  resolveNova,
  ritualReturnsLeft,
  ritualIntact,
  slotsLeft,
  UNITS_PER_GO,
  resurrect,
  rollDice,
  stonesAt,
  unitById,
  unitDie,
  warriorCount,
} from './rules';
import { N, NEXUS_CELLS, allCells, edgeRotation, exists, sameCell } from './board';
import type { Cell, Die, GameState, PlayerColor, Unit, UnitKind } from './types';

export type BotLevel = 'easy' | 'medium' | 'hard';
/** The difficulties offered in the UI, easiest first. Easy and Medium are the
 *  greedy one-ply brains (Easy also plays a random move half the time); Hard
 *  runs the full search. New players start on Easy (playtest, v0.16.0). */
export const BOT_LEVELS: BotLevel[] = ['easy', 'medium', 'hard'];
export const DEFAULT_BOT_LEVEL: BotLevel = 'easy';
export const BOT_LABEL: Record<BotLevel, string> = {
  easy: 'Easy Bot',
  medium: 'Medium Bot',
  hard: 'Hard Bot',
};

/** One step of a bot's act phase. `null` = nothing worth doing → end the turn. */
export type BotAction =
  | { type: 'move'; unitId: string; dieId: string; dest: Cell }
  | { type: 'attack'; unitId: string; targetId: string }
  | { type: 'bolt'; unitId: string; targetId: string }
  | { type: 'nova'; unitId: string }
  | { type: 'collect' | 'activate' | 'resurrect' | 'ritual'; unitId: string };

interface Cfg {
  eps: number; // chance of picking a random candidate instead of the best
  atkOdds: number; // minimum win chance to consider an attack at all
  plan: boolean; // seek objectives (stones, base runs, nexus) when moving
  avoid: boolean; // penalise walking soft units next to enemies
  endBar: number; // candidates scoring below this end the turn instead
}
const CFG: Record<BotLevel, Cfg> = {
  easy: { eps: 0.5, atkOdds: 0.4, plan: false, avoid: false, endBar: 8 },
  // medium learned self-preservation and spends its dice rather than passing.
  medium: { eps: 0.15, atkOdds: 0.55, plan: true, avoid: true, endBar: 12 },
  // hard's cfg feeds candidate GENERATION (move ordering for the search);
  // its final choices come from the search, not from eps/endBar.
  hard: { eps: 0, atkOdds: 0.45, plan: true, avoid: true, endBar: 8 },
};

const manhattan = (a: Cell, b: Cell) => Math.abs(a.r - b.r) + Math.abs(a.c - b.c);
const minDist = (from: Cell, targets: Cell[]) =>
  targets.length ? Math.min(...targets.map((t) => manhattan(from, t))) : 99;

/** A player's 8 base cells (their home edge, resolved through seats). Cached
 *  per seat — the search evaluates thousands of positions per decision. */
const baseCache = new Map<number, Cell[]>();
function baseCells(state: GameState, player: PlayerColor): Cell[] {
  const seat = state.seats[player];
  let cells = baseCache.get(seat);
  if (!cells) {
    cells = allCells().filter((c) => edgeRotation(c.r, c.c) === seat);
    baseCache.set(seat, cells);
  }
  return cells;
}

// ---- Probability toolkit ---------------------------------------------------

/** P(win | not draw) for n summed d6 vs one defender die — the engine's combat
 *  maths in miniature, used to score attack set-ups before the move is made. */
const quickOddsCache = new Map<number, number>();
function quickOdds(nd6: number, defFaces: number): number {
  const key = nd6 * 100 + defFaces;
  const hit = quickOddsCache.get(key);
  if (hit !== undefined) return hit;
  let dist = new Map<number, number>([[0, 1]]);
  for (let k = 0; k < nd6; k++) {
    const next = new Map<number, number>();
    for (const [s, p] of dist) for (let v = 1; v <= 6; v++) next.set(s + v, (next.get(s + v) ?? 0) + p / 6);
    dist = next;
  }
  // A tie is RE-ROLLED, so neither side is favoured: the odds are conditioned
  // on a decisive result. Must track rules.ts::combatOdds exactly.
  let win = 0;
  let lose = 0;
  for (const [a, pa] of dist) {
    for (let d = 1; d <= defFaces; d++) {
      const p = pa / defFaces;
      if (a > d) win += p;
      else if (a < d) lose += p;
    }
  }
  const dec = win + lose;
  const odds = dec > 0 ? win / dec : 0;
  quickOddsCache.set(key, odds);
  return odds;
}

/** P(win | not draw) for one aF-faced die against one dF-faced die (duels) —
 *  ties are re-rolled, so an even duel is exactly 50:50. */
const faceOddsCache = new Map<number, number>();
function faceOdds(aF: number, dF: number): number {
  const key = aF * 100 + dF;
  const hit = faceOddsCache.get(key);
  if (hit !== undefined) return hit;
  let win = 0;
  let lose = 0;
  for (let a = 1; a <= aF; a++)
    for (let d = 1; d <= dF; d++) {
      if (a > d) win++;
      else if (a < d) lose++;
    }
  const dec = win + lose;
  const odds = dec > 0 ? win / dec : 0;
  faceOddsCache.set(key, odds);
  return odds;
}

/** Chance a unit can cover `steps` squares on its owner's NEXT turn with dice
 *  it hasn't rolled yet: warriors pick the best of three warrior dice, mage /
 *  priest get one die each (which might also be discarded — hence the trim).
 *  Blocking is ignored; the slight overestimate keeps the bot cautious. */
function reachProb(kind: UnitKind, steps: number): number {
  if (steps <= 0) return 1;
  if (steps > 6) return 0;
  const single = (7 - steps) / 6;
  if (kind === 'warrior') return 1 - Math.pow(1 - single, 3);
  return single * 0.92;
}

/** How much killing this unit is worth (breaking a live ritual dwarfs all). */
function targetValue(state: GameState, t: Unit): number {
  const base = t.kind === 'mage' ? 34 + t.activated * 8 + t.carried * 4 : t.kind === 'priest' ? 22 : 12;
  let v = base + (state.ritual && state.ritual.priestId === t.id ? 60 : 0);
  // A mage already holding a winning stone count must die NOW — it wins the
  // moment it walks home. Weigh it like a ritual priest.
  if (BRAIN.eval2 && t.kind === 'mage' && t.activated + t.carried >= winStones(state)) v += 90;
  // Activation is permanent, so a Mage's Activated stones are a threat that
  // cannot be undone: killing it only ever prises ONE of them loose. Price the
  // approach to six steeply, and count the already-Activated stones lying
  // within its reach — those need no trip home.
  if (BRAIN.eval2 && t.kind === 'mage' && t.activated >= 3) {
    const loose = state.stones.filter(
      (s) => !s.carrier && s.activated && manhattan(s.cell, t.cell) <= 6,
    ).length;
    v += (t.activated - 2) * 12 + Math.min(loose, 3) * 9;
  }
  return v;
}

/**
 * The risk of casting a spell that puts `n` ACTIVATED stones on `cell`.
 *
 * Spent stones are never destroyed and never deactivated, so a spell is also a
 * delivery of live ammunition: any enemy Mage that walks over them counts them
 * immediately, with no trip home. Priced by how close the nearest enemy Mage
 * is, and by how badly it needs them — a Mage one stone from six treats a
 * dropped stone as a gift of the game.
 */
function enemyStoneGift(state: GameState, me: PlayerColor, cell: Cell, n: number): number {
  let worst = 0;
  for (const u of state.units) {
    if (u.owner === me || u.kind !== 'mage') continue;
    const d = manhattan(u.cell, cell);
    const near = Math.max(0, 1 - d / 9); // 0 at nine squares away, 1 on the spot
    const need = u.activated + n >= winStones(state) ? 3.2 : 1;
    worst = Math.max(worst, near * need * n * 7);
  }
  return worst;
}

/**
 * How scarce the Gravestone bank has become, 0 (full) → 1 (empty).
 *
 * The bank never replenishes, so as it drains a Warrior's death stops being a
 * setback and becomes permanent attrition. Everything that prices Warriors
 * scales with this.
 */
function graveScarcity(state: GameState): number {
  const cap = gravestoneCapacity(state);
  if (cap <= 0) return 1;
  return 1 - Math.max(0, Math.min(1, gravestoneBank(state) / cap));
}

/** Enemies orthogonally adjacent to a cell (threat when parking a soft unit). */
function adjacentEnemies(state: GameState, cell: Cell, me: PlayerColor): number {
  return state.units.filter(
    (u) => u.owner !== me && Math.abs(u.cell.r - cell.r) + Math.abs(u.cell.c - cell.c) === 1,
  ).length;
}

// ---- Die economy -----------------------------------------------------------

/** What a die is worth to its owner right now — how much its unit could
 *  plausibly do with that value. Only three of five dice are ever spent, so
 *  this prices the OPPORTUNITY COST of burning one on a given play. */
function dieUsefulness(state: GameState, level: BotLevel): (d: Die) => number {
  const me = state.current;
  const mine = state.units.filter((u) => u.owner === me);
  const mage = mine.find((u) => u.kind === 'mage');
  const priest = mine.find((u) => u.kind === 'priest');
  const warriors = mine.filter((u) => u.kind === 'warrior');
  const stones = state.stones.filter((s) => !s.carrier).map((s) => s.cell);
  const enemies = state.units.filter((u) => u.owner !== me).map((u) => u.cell);
  const graves = state.gravestones.map((g) => g.cell);
  const home = baseCells(state, me);

  return (d: Die): number => {
    if (d.kind === 'mage') {
      if (!mage) return 0;
      let s = 4 + d.value * 0.3;
      if (minDist(mage.cell, stones) <= d.value) s += 5;
      if (mage.carried > 0) s += minDist(mage.cell, home) <= d.value ? 6 : 3;
      // a mage die is also BOLT range — keep it when sorcery is on the table
      if (level === 'hard' && mage.activated >= 1) {
        const inRange = state.units.filter(
          (x) => x.owner !== me && manhattan(x.cell, mage.cell) <= d.value,
        ).length;
        if (inRange) s += 4 + Math.min(2, inRange);
      }
      return s;
    }
    if (d.kind === 'priest') {
      if (!priest) return 0;
      let s = 2.5 + d.value * 0.2;
      if (graves.length && warriorCount(state, me) < MAX_WARRIORS && minDist(priest.cell, graves) <= d.value) s += 5;
      if (minDist(priest.cell, NEXUS_CELLS) <= d.value) s += 3;
      return s;
    }
    if (!warriors.length) return 0;
    const near = Math.min(...warriors.map((w) => minDist(w.cell, enemies)));
    return 3 + d.value * 0.35 + (near <= d.value + 1 ? 2.5 : 0);
  };
}

/**
 * There is no discard step any more: a player rolls five dice, keeps them all,
 * and simply never spends more than three. The old `chooseDiscard` planner (a
 * staged screen of every keep-set, then deep re-plans of the best few) is gone
 * with it — the equivalent decision is now made inside `chooseAction`, which
 * picks WHICH die to commit to this activation, one activation at a time.
 *
 * `dieUsefulness` survives because the search still uses it to order candidate
 * dice, so the deadline cuts off the least promising reads last.
 */


// ---- Candidate generation (all levels; move ordering for the search) -------

interface Cand {
  a: BotAction;
  score: number;
}

/** Every play worth considering, scored by the fast heuristic. Easy/medium
 *  pick straight from this list; hard uses it to ORDER its search. */
function candidateActions(state: GameState, level: BotLevel): Cand[] {
  if (state.turnPhase !== 'act' || state.winner) return [];
  const cfg = CFG[level];
  const me = state.current;
  const mine = state.units.filter((u) => u.owner === me);
  const enemies = state.units.filter((u) => u.owner !== me);
  const stones = state.stones.filter((s) => !s.carrier).map((s) => s.cell);
  const home = baseCells(state, me);
  // deterministic wander for hard: the search needs stable candidate order
  const wander = level === 'hard' ? () => 4 : () => Math.random() * 8;
  // An enemy ritual in progress is an emergency — one enemy unit standing in
  // the Nexus breaks it, so planning bots drop everything and rush it.
  const enemyRitual = !!state.ritual && state.ritual.player !== me;
  // An enemy mage already holding a winning stone count is the same class of
  // emergency — it wins the moment it walks home and activates.
  const raceMage =
    level === 'hard' && BRAIN.eval2
      ? state.units.find(
          (e) => e.owner !== me && e.kind === 'mage' && e.activated + e.carried >= winStones(state),
        )
      : undefined;
  const cands: Cand[] = [];
  const dieWorth = dieUsefulness(state, level);

  for (const u of mine) {
    if (canAct(state, u.id)) {
      if (canActivate(state, u.id)) cands.push({ a: { type: 'activate', unitId: u.id }, score: 95 + u.carried * 4 });
      if (canCollect(state, u.id)) cands.push({ a: { type: 'collect', unitId: u.id }, score: 90 + stonesAt(state, u.cell).length * 4 });
      if (canResurrect(state, u.id)) cands.push({ a: { type: 'resurrect', unitId: u.id }, score: 80 });
      if (canRitual(state, u.id)) {
        // Hard re-values this in search (ritual survival odds); the distance
        // gate here is medium's judgement and hard's ordering hint.
        const near = Math.min(99, ...enemies.map((e) => minDist(e.cell, NEXUS_CELLS)));
        cands.push({
          a: { type: 'ritual', unitId: u.id },
          score: level === 'hard' ? (near >= 5 ? 97 : near >= 3 ? 68 : 26) : 75,
        });
      }
      for (const t of attackTargets(state, u.id)) {
        const ids = plannedAttackers(state, u.id, t.id);
        if (!ids.length) continue;
        const odds = combatOdds(state, ids, t.id).win;
        const value = targetValue(state, t);
        // hard trades on expected value; easy/medium use a flat odds floor
        if (odds < cfg.atkOdds && !(level === 'hard' && odds * value > 16)) continue;
        cands.push({ a: { type: 'attack', unitId: u.id, targetId: t.id }, score: odds * 70 + odds * value - 10 });
      }

      // ---- Mage sorcery (hard only): spend activated stones like a human ----
      if (level === 'hard' && u.kind === 'mage') {
        if (canBolt(state, u.id)) {
          for (const t of boltTargets(state, u.id)) {
            const value = targetValue(state, t);
            // Only a Mage can block a Bolt, so against anything else it is a
            // guaranteed kill for one stone. A Mage duels it (power die against
            // power die), and a blocked Bolt wastes the stone at the very feet
            // of the Mage that blocked it.
            const hit = t.kind === 'mage' ? combatOdds(state, [u.id], t.id).win : 1;
            let score = hit * (22 + value * 0.9) - (1 - hit) * 14;
            // The stone is not destroyed: it lands on the target's square, still
            // Activated, where an enemy Mage may simply pick it up and count it
            // at once. Discount by how easily the nearest enemy Mage reaches it.
            score -= enemyStoneGift(state, u.owner, t.cell, 1);
            // one stone from the win? don't burn it on small game
            if (u.activated >= 5 && value < 60) score -= 30;
            cands.push({ a: { type: 'bolt', unitId: u.id, targetId: t.id }, score });
          }
        }
        if (canNova(state, u.id)) {
          // Nova hits ENEMIES only now — friendly units in the blast are safe,
          // so there is no friendly-fire term. It costs FOUR stones and lays all
          // four back on the diagonals, still Activated.
          const vs = novaVictims(state, u.id);
          let gain = 0;
          for (const v of vs) gain += targetValue(state, v);
          // four stones is a two-tier power drop (d20 -> d6) and four Activated
          // stones handed to the battlefield right where the fighting is
          const cornered = adjacentEnemies(state, u.cell, me);
          const score =
            gain - 40 - enemyStoneGift(state, me, u.cell, 4) + (cornered >= 2 ? cornered * 9 : 0);
          cands.push({ a: { type: 'nova', unitId: u.id }, score });
        }
      }
    }

    // ---- moves (a die of the unit's kind must be free, unit not yet used) ----
    if (state.unitsMovedThisTurn.includes(u.id) || state.unitsActedThisTurn.includes(u.id)) continue;
    // BUDGET variant: no dice — one "virtual die" carries how far this unit may
    // still walk out of the go's shared allowance.
    const onBudget = isBudget(state);
    const reach = onBudget ? movesLeft(state, me) : 0;
    if (onBudget && (reach <= 0 || slotsLeft(state, me) <= 0)) continue;
    const seen = new Set<number>();
    const dice = onBudget
      ? [{ id: '', kind: u.kind, value: reach, usedBy: {} } as Die]
      : availableDice(state)
          .filter((d) => canDieMoveUnit(d, u, state) && !seen.has(d.value) && !!seen.add(d.value))
          // Cheapest first: the engine spends the lowest die that covers a move,
          // so a square a small die reaches is the SAME play on a bigger one.
          .sort((a, b) => a.value - b.value);
    const covered = new Set<number>();
    for (const die of dice) {
      const dests = legalMoves(state, u, die.value);
      for (const dest of dests) {
        if (BRAIN.known) {
          const key = dest.r * N + dest.c;
          if (covered.has(key)) continue;
          covered.add(key);
        }
        let score: number;
        if (u.kind === 'mage') {
          const onStone = stonesAt(state, dest).length > 0;
          const onHome = home.some((c) => sameCell(c, dest));
          if (onStone) score = 86 + stonesAt(state, dest).length * 4;
          else if (u.carried > 0 && onHome) score = 84; // activate next step
          else if (cfg.plan && u.carried > 0) score = 34 + (minDist(u.cell, home) - minDist(dest, home)) * 6;
          else if (cfg.plan && stones.length) score = 28 + (minDist(u.cell, stones) - minDist(dest, stones)) * 6;
          else score = 8 + wander();
          if (cfg.avoid) {
            score -= adjacentEnemies(state, dest, me) * 22;
            // FLEE: a threatened mage runs — humans never leave the win
            // condition standing next to swords.
            const threatNow = adjacentEnemies(state, u.cell, me);
            const threatAfter = adjacentEnemies(state, dest, me);
            if (threatNow > 0 && threatAfter < threatNow) {
              score = Math.max(
                score,
                42 + (threatNow - threatAfter) * 10 + (u.carried + u.activated) * 3,
              );
            }
          }
        } else if (u.kind === 'priest') {
          const grave = graveAt(state, dest);
          const revivable = grave && warriorCount(state, me) < MAX_WARRIORS;
          const nexusDest = NEXUS_CELLS.some((c) => sameCell(c, dest));
          if (revivable) score = 82;
          else if (nexusDest && !state.ritual) score = 58;
          else if (cfg.plan && !state.ritual) score = 20 + (minDist(u.cell, NEXUS_CELLS) - minDist(dest, NEXUS_CELLS)) * 4;
          else score = 6 + wander();
          if (cfg.avoid) {
            score -= adjacentEnemies(state, dest, me) * 20;
            // FLEE: a cornered priest backs off (unless mid-ritual — it must hold).
            const holding = state.ritual?.priestId === u.id;
            const threatNow = adjacentEnemies(state, u.cell, me);
            if (!holding && threatNow > 0 && adjacentEnemies(state, dest, me) < threatNow) {
              score = Math.max(score, 38 + threatNow * 8);
            }
          }
        } else {
          // warrior: set up attacks, march on enemies, besiege empty thrones
          const adjTargets = enemies.filter((e) => manhattan(e.cell, dest) === 1);
          if (adjTargets.length) {
            const best = adjTargets.reduce((a, b) => (targetValue(state, a) >= targetValue(state, b) ? a : b));
            const allies = mine.filter(
              (w) => w.kind === 'warrior' && w.id !== u.id && manhattan(w.cell, best.cell) === 1,
            ).length;
            const defFaces = best.kind === 'mage' ? (best.activated >= 4 ? 20 : best.activated >= 2 ? 12 : 6) : 6;
            const odds = quickOdds(Math.min(3, 1 + allies), defFaces);
            score = odds * 55 + odds * targetValue(state, best) * 0.8 - 4;
            // DISCIPLINE: humans don't dangle a lone warrior beside an enemy
            // warrior — it just gets coordinated to death on the reply.
            if (level === 'hard' && allies === 0 && best.kind === 'warrior') score -= 16;
          } else if (cfg.plan && enemies.length) {
            const cells = enemies.map((e) => e.cell);
            score = 12 + (minDist(u.cell, cells) - minDist(dest, cells)) * 3;
          } else {
            score = 5 + wander();
          }
          if (level === 'hard') {
            // Parking on a base that owes an enemy a respawn keeps them dead.
            for (const p of state.players) {
              if (p === me || !state.pendingRespawns.some((pr) => pr.owner === p)) continue;
              if (baseCells(state, p).some((c) => sameCell(c, dest))) score += 42;
            }
            // BODYGUARDS: while our own ritual burns, warriors ring the Nexus.
            if (state.ritual && state.ritual.player === me) {
              // (beside the Nexus, never on it — a friendly unit there breaks it)
              const nearNexus =
                !NEXUS_CELLS.some((c) => sameCell(c, dest)) &&
                NEXUS_CELLS.some((c) => manhattan(c, dest) === 1);
              if (nearNexus) score += 14;
            }
            // (a stronger "guard the Nexus pre-ritual" MOVE bonus was arena
            // tested and REGRESSED — warriors abandoned the material game to
            // chase phantom rituals. The evaluate() prophylaxis term alone is
            // what works: it prices the threat, and the normal march/attack
            // candidates answer it.)
          }
        }
        // Ritual denial: any of our units standing in the Nexus breaks an enemy
        // ritual, so planning bots sprint for it the moment one begins. (The
        // priest is a legal breaker too — just a slightly less willing one.)
        if (cfg.plan && enemyRitual && (u.kind !== 'priest' || BRAIN.eval2)) {
          const breakIn = NEXUS_CELLS.some((c) => sameCell(c, dest))
            ? 92
            : 26 + (minDist(u.cell, NEXUS_CELLS) - minDist(dest, NEXUS_CELLS)) * 8;
          score = Math.max(score, u.kind === 'priest' ? breakIn * 0.85 : breakIn);
        }
        // Race denial: a winning-count enemy mage is hunted like a live ritual
        // — warriors close in to threaten and kill before it reaches home.
        if (raceMage && u.kind === 'warrior') {
          const closeIn =
            manhattan(dest, raceMage.cell) === 1
              ? 84
              : 24 + (manhattan(u.cell, raceMage.cell) - manhattan(dest, raceMage.cell)) * 7;
          score = Math.max(score, closeIn);
        }
        // Our own Rite needs the Nexus empty but for the Priest: one of our own
        // units stepping onto it would break it, so never offer that move.
        if (state.ritual?.player === me && NEXUS_CELLS.some((c) => sameCell(c, dest))) score = 0;
        // Die ECONOMY now matters: only three of the five dice get spent all
        // round, so reaching the same square on a cheaper die is strictly better.
        // Charge each candidate what the die it burns was worth.
        if (score > 0)
          cands.push({
            a: { type: 'move', unitId: u.id, dieId: die.id, dest },
            // Dice: what the die burnt was worth. Budget: the squares it costs.
            score: onBudget
              ? score - (moveDistance(state, u, dest, reach) ?? 0) * 1.2
              : score - dieWorth(die) * 0.5,
          });
      }
    }
  }
  return cands;
}

// ---- Position evaluation (the search's judge) ------------------------------

const WIN = 1_000_000;

/** Search time budget per decision, ms. The DEV arena lowers this to mass-play
 *  games; live games keep the full think (the BotDriver's ~800ms step pause
 *  absorbs it — the think happens while a human would be "reading the board").
 *  The in-turn passes saturate around 300ms; the extra funds the adversarial
 *  rollout pass (a reserved slice — see searchAction). */
let SEARCH_BUDGET_MS = 450;
export function setSearchBudget(ms: number): void {
  SEARCH_BUDGET_MS = ms;
}

/** Feature switches for the hard brain. Live play runs everything ON; the DEV
 *  arena flips them per decision to A/B a new brain against the previous one
 *  on identical budgets. */
interface BrainOpts {
  /** Deep pass: score the finalists by SIMULATING the game forward — finish my
   *  turn, play the enemy's whole reply turn, then (heads-up) my next turn. */
  rollouts: boolean;
  /** Wider root shortlist + beams (the classic brain's were tuned for 110ms). */
  wide: boolean;
  /** Human variety: a whisper of noise (±2 eval points) among near-equal
   *  plays, so the bot doesn't repeat identical lines game after game.
   *  Genuine value differences are far larger — strength is unaffected
   *  (arena-checked). */
  jitter: boolean;
  /** ADVERSARIAL rollouts: simulated turns pick each side's play by a real
   *  1-ply expectimax (not the raw heuristic), the enemy's unknown roll is
   *  priced as typical AND strong samples, and in 4p every rival plays its
   *  reply turn before the far position is judged. */
  reply: boolean;
  /** Sharper judgement: hunt-the-winning-mage emergencies, power-die tier
   *  ramps, gated stone-race detection, siege-locked respawn pricing. */
  eval2: boolean;
  
  /** Price progress toward the six-stone MageStone victory as a fraction of a
   *  win rather than as material, so the Mage actually runs the race. */
  race: boolean;
  /** Worth of a COMPLETE six-stone race, spread over the climb toward it.
   *  Exposed so the arena can A/B how hard the Mage should chase stones. */
  raceValue: number;
  /** Play the CURRENT turn structure: read the shared dice everyone can see
   *  (an opponent's reach this round is known, not guessed), expect ONE
   *  activation in reply rather than a whole turn, price a pass as forfeiting
   *  the dice still in hand, and judge the Rite over its full-round hold. */
  known: boolean;
  /** Worth of each activation still to come this round (see `evaluate`). */
  tempo: number;
}
const BRAIN: BrainOpts = {
  rollouts: true,
  wide: true,
  jitter: true,
  reply: true,
  eval2: true,
  known: true,
  tempo: 6,
  race: true,
  // 480 -> 700 gained 56%; 1000 REGRESSED to 40% (the Mage chased stones at
  // the expense of the board). 700 is the measured sweet spot.
  raceValue: 700,
};

/** Adversarial rollouts pay off only when the budget has a real tail to spend
 *  on them — below this, reserving a slice just starves the in-turn passes
 *  (which need ~300ms to saturate). Small budgets fall back to the classic
 *  cheap rollout so the brain is never WEAKER for having the feature. */
const replyActive = () => BRAIN.reply && SEARCH_BUDGET_MS >= 300;
export function setBrainOpts(o: Partial<BrainOpts>): void {
  Object.assign(BRAIN, o);
}

/** Board worth of a unit on the evaluation scale. `scarcity` (0→1) is how far
 *  the Gravestone bank has drained: a Warrior that can still be resurrected is
 *  a loan, one that cannot is capital, so its worth rises as the bank empties.
 *  Activated stones are worth more than carried ones — they are permanent, and
 *  a slain Mage only ever drops one of them. */
function worth(u: Unit, scarcity = 0): number {
  if (u.kind === 'mage') return 42 + u.activated * 15 + u.carried * 7;
  if (u.kind === 'priest') return 26;
  return 13 + 9 * scarcity;
}

/** Extra standing value of activated-stone THRESHOLDS — the d12 tier at 2, the
 *  d20 tier at 4, the brink of 6 — on top of the linear per-stone worth. (At 6
 *  the walking-home terms take over.) */
const TIER_RAMP = [0, 0, 9, 13, 26, 42, 0];

/**
 * How far along the MageStone victory this Mage is, priced as a fraction of a
 * win rather than as material.
 *
 * Without this the first activated stone was worth 13 points (worth() +13, and
 * TIER_RAMP starts at 0) — nothing beside the cost of walking a 42-point Mage
 * into the open, where `expectedDamage` prices it as a fat target. The brain
 * was therefore right to park the Mage at home, and did: measured over 20 games
 * it activated a stone once every four games, peaked at 0.28 stones, and never
 * once won by MageStone. Only the +900 cliff at six stones rewarded the race,
 * and nothing led up to it.
 *
 * Carried stones count for a bit over half — they are real progress, but they
 * are one trip home from being worth anything, and a slain Mage drops them.
 * Convex, so the climb accelerates and a Mage that is nearly there commits;
 * mildly so (^1.35), because unlike a ritual gamble each stone is banked
 * progress and the FIRST step has to be worth taking.
 */
function raceScore(activated: number, carried: number, need = STONES_TO_WIN): number {
  const eff = Math.min(need, activated + 0.55 * carried);
  return BRAIN.raceValue * Math.pow(eff / need, 1.35);
}

/** Expected value of `vic`'s units that `atk` can destroy on their next turn:
 *  warrior gang-ups, mage melee and bolts, each discounted by the chance the
 *  attacker's unknown dice actually get it there. Only the best three
 *  opportunities count (a turn is three dice), with diminishing weight. */
function expectedDamage(state: GameState, atk: PlayerColor, vic: PlayerColor): number {
  const aUnits = state.units.filter((u) => u.owner === atk);
  const warriors = aUnits.filter((u) => u.kind === 'warrior');
  const mage = aUnits.find((u) => u.kind === 'mage');
  const scarcity = graveScarcity(state);
  const items: number[] = [];
  for (const v of state.units) {
    if (v.owner !== vic) continue;
    const defFaces = v.kind === 'mage' ? magePowerDie(v.activated) : 6;
    const val = worth(v, scarcity);
    if (warriors.length) {
      const reaches = warriors
        .map((w) => reachProb('warrior', manhattan(w.cell, v.cell) - 1))
        .filter((p) => p > 0.05)
        .sort((a, b) => b - a);
      if (reaches.length) {
        const n = Math.max(1, Math.min(3, Math.round(reaches[0] + (reaches[1] ?? 0) + (reaches[2] ?? 0))));
        items.push(reaches[0] * quickOdds(n, defFaces) * val);
      }
    }
    if (mage) {
      const pm = reachProb('mage', manhattan(mage.cell, v.cell) - 1);
      if (pm > 0.05) items.push(pm * faceOdds(magePowerDie(mage.activated), defFaces) * val);
      // bolt: range = the mage die's roll. Only a Mage can block it, so for
      // anything else reaching the target is the only uncertainty
      if (mage.activated >= 1) {
        const d = manhattan(mage.cell, v.cell);
        if (d <= 6) {
          const pDie = ((7 - Math.max(1, d)) / 6) * 0.92;
          const hit = v.kind === 'mage' ? faceOdds(magePowerDie(mage.activated), defFaces) : 1;
          items.push(pDie * hit * Math.max(0, val - 8)); // −8: the spent stone lands back on the board
        }
      }
    }
  }
  items.sort((a, b) => b - a);
  return (items[0] ?? 0) + (items[1] ?? 0) * 0.75 + (items[2] ?? 0) * 0.5;
}

// ---- The dice on the table ---------------------------------------------------
//
// The round's five dice are SHARED, already rolled, and visible to everyone. So
// for the rest of a round nobody's reach is a matter of chance: an opponent can
// use exactly the dice they have not spent yet. The brain above predates that —
// it rolled imaginary dice for its opponents and gave them a whole three-dice
// turn to reply with, when play now ALTERNATES and what comes back is ONE
// activation. These helpers read the real dice instead. (No peeking: the pool
// is on the table for every player, human or bot.)

const DIRS4: ReadonlyArray<readonly [number, number]> = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

/** Which squares hold a unit — a flat 16×16 grid for fast route-finding. */
function occupancyOf(state: GameState): Uint8Array {
  const g = new Uint8Array(N * N);
  for (const u of state.units) g[u.cell.r * N + u.cell.c] = 1;
  return g;
}

/** Move length from `from` to every square within `max` steps (255 = out of
 *  reach): one straight orthogonal line through empty squares —
 *  rules.ts::legalMoves. */
function routeDist(occ: Uint8Array, from: Cell, max: number): Uint8Array {
  const dist = new Uint8Array(N * N).fill(255);
  dist[from.r * N + from.c] = 0;
  for (const [dr, dc] of DIRS4) {
    for (let d = 1; d <= max; d++) {
      const nr = from.r + dr * d;
      const nc = from.c + dc * d;
      if (!exists(nr, nc)) break;
      const j = nr * N + nc;
      if (occ[j]) break;
      dist[j] = d;
    }
  }
  return dist;
}

/** Could a straight-line Bolt from `from` hit `to`: same row or column, with
 *  nothing standing between them? */
function boltLine(occ: Uint8Array, from: Cell, to: Cell): boolean {
  if (from.r !== to.r && from.c !== to.c) return false;
  const dr = Math.sign(to.r - from.r);
  const dc = Math.sign(to.c - from.c);
  for (let r = from.r + dr, c = from.c + dc; r !== to.r || c !== to.c; r += dr, c += dc) {
    if (occ[r * N + c]) return false;
  }
  return true;
}

/** Steps for a unit to stand orthogonally beside `target`: 0 if it already
 *  does, 255 if it cannot get there. */
function stepsBeside(dist: Uint8Array, occ: Uint8Array, from: Cell, target: Cell): number {
  if (manhattan(from, target) === 1) return 0;
  let best = 255;
  for (const [dr, dc] of DIRS4) {
    const r = target.r + dr;
    const c = target.c + dc;
    if (!exists(r, c) || occ[r * N + c]) continue;
    best = Math.min(best, dist[r * N + c]);
  }
  return best;
}

/** What a player can still commit THIS round, read off the shared pool. */
interface Hand {
  /** Unspent Warrior dice, highest first. */
  warrior: number[];
  /** Their best unspent Mage / Priest die (0 = none left). */
  mage: number;
  priest: number;
  /** Dice they may still spend under the three-dice budget. */
  budget: number;
  /** Activations still to come — the budget, capped by dice actually left. */
  acts: number;
}

/** `p`'s hand for the rest of the round, or null when `p` gets no further
 *  activation in it (passed, out of budget, eliminated, or between rounds). */
function handOf(state: GameState, p: PlayerColor): Hand | null {
  // The budget variant has no dice to read; the threat model falls back to the
  // dice-unknown one (both sides alike).
  if (isBudget(state)) return null;
  if (state.turnPhase !== 'act' || state.eliminated.includes(p) || state.passed.includes(p)) return null;
  const budget = diceLeft(state, p);
  if (budget <= 0) return null;
  let free = 0;
  let mage = 0;
  let priest = 0;
  const warrior: number[] = [];
  for (const d of state.dice) {
    if (dieSpentBy(d, p) !== null) continue;
    free++;
    if (d.kind === 'warrior') warrior.push(d.value);
    else if (d.kind === 'mage') mage = Math.max(mage, d.value);
    else priest = Math.max(priest, d.value);
  }
  if (!free) return null;
  warrior.sort((a, b) => b - a);
  return { warrior, mage, priest, budget, acts: Math.min(budget, free) };
}

/**
 * What `atk` can destroy of `vic`'s with its NEXT activation, on the dice it
 * actually holds. The options are a Warrior gang (each Warrior matched to its
 * own die that covers its walk; Warriors that already moved this round and
 * stand beside the victim join free), a Mage melee, a Bolt (move, then strike
 * within the same die's range; only a Mage may block it), or a Nova. Each is priced the
 * way the attacker would weigh it: the expected kill minus the expected loss of
 * whichever attacker falls in a failed fight. The best option counts in full;
 * with dice to spare the runner-up counts a little, since they strike again
 * after the victim's reply.
 */
function knownThreat(state: GameState, atk: PlayerColor, vic: PlayerColor, hand: Hand, occ: Uint8Array): number {
  const victims = state.units.filter((u) => u.owner === vic);
  if (!victims.length) return 0;
  const scarcity = graveScarcity(state);
  const moved = state.unitsMovedThisTurn;
  const acted = state.unitsActedThisTurn;
  const maxW = hand.warrior[0] ?? 0;
  const wAsc = [...hand.warrior].reverse();
  const wCap = Math.min(hand.budget, wAsc.length);

  const gang = state.units
    .filter((u) => u.owner === atk && u.kind === 'warrior' && !acted.includes(u.id))
    .map((w) => {
      const fresh = !moved.includes(w.id);
      return { w, fresh, dist: fresh && maxW > 0 ? routeDist(occ, w.cell, maxW) : null };
    });
  const warriorLoss = gang.length ? worth(gang[0].w, scarcity) : 0;

  const mage = state.units.find((u) => u.owner === atk && u.kind === 'mage' && !acted.includes(u.id));
  const mageFresh = !!mage && !moved.includes(mage.id);
  // a Mage that already moved acts on its move die; a fresh one needs a Mage die
  const mageDie = mage ? (mageFresh ? hand.mage : (unitDie(state, mage.id)?.value ?? 0)) : 0;
  const mageDist = mage && mageFresh && hand.mage > 0 ? routeDist(occ, mage.cell, hand.mage) : null;
  const mageSpots: Cell[] = [];
  if (mage && mageDie > 0) {
    if (mageDist) {
      for (let i = 0; i < N * N; i++) if (mageDist[i] <= hand.mage) mageSpots.push({ r: (i / N) | 0, c: i % N });
    } else {
      mageSpots.push(mage.cell);
    }
  }

  const options: number[] = [];
  for (const v of victims) {
    const defFaces = v.kind === 'mage' ? magePowerDie(v.activated) : 6;
    const val = worth(v, scarcity);

    let free = 0;
    const needs: number[] = [];
    for (const g of gang) {
      if (!g.fresh) {
        if (manhattan(g.w.cell, v.cell) === 1) free++;
      } else if (g.dist) {
        const s = stepsBeside(g.dist, occ, g.w.cell, v.cell);
        if (s <= maxW) needs.push(s);
      }
    }
    // shortest walks first, each taking the smallest die that covers it
    needs.sort((a, b) => a - b);
    const used = wAsc.map(() => false);
    let matched = 0;
    for (const need of needs) {
      if (matched >= wCap) break;
      const k = wAsc.findIndex((value, i) => !used[i] && value >= need);
      if (k < 0) continue;
      used[k] = true;
      matched++;
    }
    const n = Math.min(3, free + matched);
    if (n > 0) {
      const odds = quickOdds(n, defFaces);
      options.push(odds * val - (1 - odds) * warriorLoss);
    }

    if (mage && mageDie > 0) {
      const beside = mageDist
        ? stepsBeside(mageDist, occ, mage.cell, v.cell) <= hand.mage
        : manhattan(mage.cell, v.cell) === 1;
      if (beside) {
        // a lost melee kills the Mage itself
        const odds = faceOdds(magePowerDie(mage.activated), defFaces);
        options.push(odds * val - (1 - odds) * worth(mage, scarcity));
      }
      if (mage.activated >= 1 && mageSpots.some((c) => manhattan(c, v.cell) <= mageDie)) {
        if (v.kind === 'mage') {
          // a Mage may block it — and a blocked stone lands at its own feet
          const hit = faceOdds(magePowerDie(mage.activated), defFaces);
          options.push(hit * val - 8 - (1 - hit) * 15);
        } else {
          options.push(val - 8); // −8: the spent stone lands back on the board
        }
      }
    }
  }
  if (mage && mageDie > 0 && mage.activated >= NOVA_COST) {
    let nova = 0;
    for (const c of mageSpots) {
      let sum = 0;
      for (const v of victims) {
        if (Math.max(Math.abs(v.cell.r - c.r), Math.abs(v.cell.c - c.c)) === 1) sum += worth(v, scarcity);
      }
      nova = Math.max(nova, sum - 30);
    }
    if (nova > 0) options.push(nova);
  }
  if (!options.length) return 0;
  options.sort((a, b) => b - a);
  const second = hand.acts >= 2 ? Math.max(0, options[1] ?? 0) : 0;
  return Math.max(0, options[0]) + 0.3 * second;
}

/** Activations `p` will really get this go. A PASS forfeits the rest of it, so
 *  a passed player has none — without this, passing looks free and the brain
 *  simply stops playing. */
function actsLeft(state: GameState, p: PlayerColor): number {
  if (state.passed.includes(p) || state.eliminated.includes(p)) return 0;
  return slotsLeft(state, p);
}

/**
 * What `atk` can destroy of `vic`'s with the squares and activations it has
 * left — the movement-allowance twin of `knownThreat`. Warriors ganging up
 * share ONE pool of squares between them (and one activation each), a Mage's
 * melee costs its walk, and a Bolt simply costs the distance it flies, so
 * anything within reach can be struck from where the Mage stands.
 */
function budgetThreat(
  state: GameState,
  atk: PlayerColor,
  vic: PlayerColor,
  occ: Uint8Array,
  reach: number,
  slots: number,
): number {
  const victims = state.units.filter((u) => u.owner === vic);
  if (!victims.length || slots <= 0) return 0;
  const scarcity = graveScarcity(state);
  const acted = state.unitsActedThisTurn;
  const moved = state.unitsMovedThisTurn;
  const gang = state.units
    .filter((u) => u.owner === atk && u.kind === 'warrior' && !acted.includes(u.id))
    .map((w) => ({ w, fresh: !moved.includes(w.id), dist: routeDist(occ, w.cell, reach) }));
  const warriorLoss = gang.length ? worth(gang[0].w, scarcity) : 0;
  const mage = state.units.find((u) => u.owner === atk && u.kind === 'mage' && !acted.includes(u.id));
  const mageDist = mage && !moved.includes(mage.id) ? routeDist(occ, mage.cell, reach) : null;

  const options: number[] = [];
  for (const v of victims) {
    const defFaces = v.kind === 'mage' ? magePowerDie(v.activated) : 6;
    const val = worth(v, scarcity);

    // Warrior gang: cheapest walks first until the squares (or units) run out.
    const walks = gang
      .map((g) => (g.fresh ? stepsBeside(g.dist, occ, g.w.cell, v.cell) : manhattan(g.w.cell, v.cell) === 1 ? 0 : 255))
      .filter((s) => s <= reach)
      .sort((a, b) => a - b);
    let spent = 0;
    let n = 0;
    for (const s of walks) {
      if (n >= Math.min(3, slots) || spent + s > reach) break;
      spent += s;
      n++;
    }
    if (n > 0) {
      const odds = quickOdds(n, defFaces);
      options.push(odds * val - (1 - odds) * warriorLoss);
    }

    if (mage) {
      const beside = mageDist
        ? stepsBeside(mageDist, occ, mage.cell, v.cell) <= reach
        : manhattan(mage.cell, v.cell) === 1;
      if (beside) {
        const odds = faceOdds(magePowerDie(mage.activated), defFaces);
        options.push(odds * val - (1 - odds) * worth(mage, scarcity));
      }
      // A Bolt flies along a clear straight line, as far as the squares left.
      if (mage.activated >= 1 && manhattan(mage.cell, v.cell) <= reach && boltLine(occ, mage.cell, v.cell)) {
        if (v.kind === 'mage') {
          const hit = faceOdds(magePowerDie(mage.activated), defFaces);
          options.push(hit * val - 8 - (1 - hit) * 15);
        } else {
          options.push(val - 8);
        }
      }
    }
  }
  // Nova costs no squares at all — only stones and an activation.
  if (mage && mage.activated >= NOVA_COST) {
    let nova = 0;
    for (const v of victims) {
      if (Math.max(Math.abs(v.cell.r - mage.cell.r), Math.abs(v.cell.c - mage.cell.c)) === 1) {
        nova += worth(v, scarcity);
      }
    }
    if (nova > 30) options.push(nova - 30);
  }
  if (!options.length) return 0;
  options.sort((a, b) => b - a);
  const second = slots >= 2 ? Math.max(0, options[1] ?? 0) : 0;
  return Math.max(0, options[0]) + 0.3 * second;
}

/** Can this Mage walk home and win on the squares its owner has left? */
function budgetMageGetsHome(state: GameState, mage: Unit, occ: Uint8Array): boolean {
  if (state.unitsActedThisTurn.includes(mage.id)) return false;
  const home = baseCells(state, mage.owner);
  if (state.unitsMovedThisTurn.includes(mage.id)) {
    return mage.activated < winStones(state) && home.some((c) => sameCell(c, mage.cell));
  }
  if (slotsLeft(state, mage.owner) <= 0) return false;
  const reach = movesLeft(state, mage.owner);
  if (reach <= 0) return home.some((c) => sameCell(c, mage.cell));
  const dist = routeDist(occ, mage.cell, reach);
  return home.some((c) => dist[c.r * N + c.c] <= reach);
}

/** Can `mage` reach its own base — and so win — with the owner's next
 *  activation? (A Mage with six in hand but not yet all Activated walks home
 *  and activates in that same activation.) */
function mageGetsHome(state: GameState, mage: Unit, hand: Hand, occ: Uint8Array): boolean {
  if (state.unitsActedThisTurn.includes(mage.id)) return false;
  const home = baseCells(state, mage.owner);
  if (state.unitsMovedThisTurn.includes(mage.id)) {
    return mage.activated < winStones(state) && home.some((c) => sameCell(c, mage.cell));
  }
  if (hand.mage <= 0) return false;
  const dist = routeDist(occ, mage.cell, hand.mage);
  return home.some((c) => dist[c.r * N + c.c] <= hand.mage);
}

/** Is the ritual (if any) currently intact — Priest alive, in the Nexus, and
 *  nobody else on a Nexus square? */
function ritualStands(state: GameState): boolean {
  return ritualIntact(state);
}

/**
 * Chance `p` breaks a standing Rite with ONE upcoming go.
 * Walking any unit onto an open Nexus square or Bolting the Priest is certain;
 * a melee on the Priest is a fight. Movement-allowance rules: the reach is the
 * squares they have left, or a full allowance once the round turns over.
 */
function budgetBreakChance(
  state: GameState,
  p: PlayerColor,
  occ: Uint8Array,
  priest: Unit,
  open: Cell[],
): number {
  const soon = actsLeft(state, p) > 0;
  const reach = soon ? movesLeft(state, p) : budgetOf(state);
  let best = 0;
  for (const u of state.units) {
    if (u.owner !== p || state.unitsActedThisTurn.includes(u.id)) continue;
    const fresh = !state.unitsMovedThisTurn.includes(u.id);
    const dist = fresh && reach > 0 ? routeDist(occ, u.cell, reach) : null;
    if (dist && open.some((c) => dist[c.r * N + c.c] <= reach)) return 1;
    if (u.kind === 'priest') continue;
    // a Bolt down a clear line within their squares needs no walk at all
    if (
      u.kind === 'mage' &&
      u.activated >= 1 &&
      manhattan(u.cell, priest.cell) <= reach &&
      boltLine(occ, u.cell, priest.cell)
    )
      return 1;
    const beside = dist
      ? stepsBeside(dist, occ, u.cell, priest.cell) <= reach
      : manhattan(u.cell, priest.cell) === 1;
    if (beside) best = Math.max(best, u.kind === 'mage' ? faceOdds(magePowerDie(u.activated), 6) : quickOdds(1, 6));
  }
  return best;
}

/** Chance `p` CANNOT break the Rite over one round of dice not yet rolled:
 *  every unit must fail to reach an open Nexus square and to kill the Priest. */
function blindRoundFail(state: GameState, p: PlayerColor, priest: Unit, open: Cell[]): number {
  let fail = 1;
  for (const u of state.units) {
    if (u.owner !== p) continue;
    if (open.length) {
      const d = Math.min(...open.map((c) => manhattan(u.cell, c)));
      fail *= 1 - reachProb(u.kind, d);
    }
    if (u.kind !== 'priest') {
      // melee the Priest — it defends d6, and a repel leaves the Rite standing
      const reach = reachProb(u.kind, manhattan(u.cell, priest.cell) - 1);
      const odds = u.kind === 'mage' ? faceOdds(magePowerDie(u.activated), 6) : quickOdds(1, 6);
      fail *= 1 - reach * odds;
    }
    if (u.kind === 'mage' && u.activated >= 1) {
      // bolt the Priest — only a Mage can block, so reaching it is the whole story
      const d = manhattan(u.cell, priest.cell);
      if (d <= 6) fail *= 1 - ((7 - Math.max(1, d)) / 6) * 0.92;
    }
  }
  return fail;
}

/** Chance `p` breaks the Rite with its NEXT activation, on the dice it holds:
 *  walking any unit onto an open Nexus square or Bolting the Priest is certain;
 *  a melee on the Priest is a fight. */
function breakChanceNow(state: GameState, p: PlayerColor, hand: Hand, occ: Uint8Array, priest: Unit, open: Cell[]): number {
  let best = 0;
  const maxW = hand.warrior[0] ?? 0;
  for (const u of state.units) {
    if (u.owner !== p || state.unitsActedThisTurn.includes(u.id)) continue;
    const fresh = !state.unitsMovedThisTurn.includes(u.id);
    const die = fresh ? (u.kind === 'warrior' ? maxW : u.kind === 'mage' ? hand.mage : hand.priest) : 0;
    const dist = die > 0 ? routeDist(occ, u.cell, die) : null;
    if (dist && open.some((c) => dist[c.r * N + c.c] <= die)) return 1;
    if (u.kind === 'priest') continue;
    const range = fresh ? die : (unitDie(state, u.id)?.value ?? 0);
    if (u.kind === 'mage' && u.activated >= 1 && range > 0) {
      if (manhattan(u.cell, priest.cell) <= range) return 1;
      if (dist) {
        for (let i = 0; i < N * N; i++) {
          if (dist[i] > die) continue;
          if (Math.abs(((i / N) | 0) - priest.cell.r) + Math.abs((i % N) - priest.cell.c) <= range) return 1;
        }
      }
    }
    const beside = dist
      ? stepsBeside(dist, occ, u.cell, priest.cell) <= die
      : !fresh && manhattan(u.cell, priest.cell) === 1;
    if (beside) best = Math.max(best, u.kind === 'mage' ? faceOdds(magePowerDie(u.activated), 6) : quickOdds(1, 6));
  }
  return best;
}

/**
 * Who actually gets to act before a standing Rite pays out, one entry per go:
 * every rival from the player due next up to (not including) the ritualist,
 * once for each return the Rite still needs. (The ritualist's own goes in
 * between are not modelled — this deliberately under-rates the defence it can
 * mount, keeping the estimate on the safe side.)
 */
function breakersBefore(state: GameState, ritualist: PlayerColor): PlayerColor[] {
  const order = state.players.filter((p) => !state.eliminated.includes(p));
  if (!order.length) return [];
  const start = (order.indexOf(state.current) + 1) % order.length;
  const lap: PlayerColor[] = [];
  for (let i = 0; i < order.length; i++) {
    const p = order[(start + i) % order.length];
    if (p === ritualist) break;
    lap.push(p);
  }
  const left = ritualReturnsLeft(state);
  if (left <= 1) return lap;
  // after this lap, each further return hands every rival another go
  const rivals = order.filter((p) => p !== ritualist);
  const out = [...lap];
  for (let i = 1; i < left; i++) out.push(...rivals);
  return out;
}

/**
 * Chance a standing Rite survives to pay out — that is, that none of the
 * players still to act before play returns to the ritualist can break it. Each
 * of them gets exactly ONE activation. (A sure break is discounted a touch: the
 * ritualist may still kill the breaker first.) A standing Rite always has
 * its other three Nexus squares open — nobody, not even the ritualist's own
 * units, may screen them.
 */
function ritualSurvival(state: GameState, occ: Uint8Array = occupancyOf(state)): number {
  const rit = state.ritual;
  const priest = rit && unitById(state, rit.priestId);
  if (!rit || !priest) return 0;
  const open = RITUAL_AREA.filter((c) => !occ[c.r * N + c.c]);
  let survive = 1;
  for (const p of breakersBefore(state, rit.player)) {
    if (isBudget(state)) {
      survive *= 1 - 0.9 * budgetBreakChance(state, p, occ, priest, open);
      continue;
    }
    const hand = BRAIN.known ? handOf(state, p) : null;
    survive *= hand
      ? 1 - 0.9 * breakChanceNow(state, p, hand, occ, priest, open)
      : blindRoundFail(state, p, priest, open);
  }
  return survive;
}

/** One side's standing: material plus progress toward its win conditions. */
function sideScore(state: GameState, p: PlayerColor): number {
  const units = state.units.filter((u) => u.owner === p);
  const scarcity = graveScarcity(state);
  let s = 0;
  for (const u of units) s += worth(u, scarcity);

  // Warriors that can no longer be brought back are the army you finish with.
  // Once the bank is dry, holding a bigger surviving force is itself a lead —
  // this is the attrition half of the endgame, and pursuing Conquest is only
  // correct when the count is in your favour.
  if (scarcity > 0.5) {
    const mine = units.filter((u) => u.kind === 'warrior').length;
    const rivals = state.players.filter((q) => q !== p && !state.eliminated.includes(q));
    const best = rivals.length
      ? Math.max(...rivals.map((q) => state.units.filter((u) => u.owner === q && u.kind === 'warrior').length))
      : 0;
    s += (mine - best) * 10 * (scarcity - 0.5) * 2;
  }

  const mage = units.find((u) => u.kind === 'mage');
  if (mage) {
    const dBase = minDist(mage.cell, baseCells(state, p));
    const total = mage.activated + mage.carried;
    if (mage.activated >= winStones(state)) {
      s += 900 - 45 * dBase; // walking home IS the win — a giant magnet
    } else if (total >= winStones(state)) {
      s += 380 - 20 * dBase; // get home, activate, win
    } else {
      const stoneCells = state.stones.filter((st) => !st.carrier).map((st) => st.cell);
      // When held + loose stones can't reach 6, the race is gated behind
      // killing an enemy mage — chase stones far less, play the board more.
      const gate =
        BRAIN.eval2 && mage.activated + mage.carried + stoneCells.length < winStones(state) ? 0.35 : 1;
      // Pull toward the nearest loose stone, and — once carrying — back home to
      // activate. The old figures (22 falling 3/step, and a 10-point home pull)
      // could not pay for the walk, so Mages collected and then wandered:
      // 1.18 collects per game against 0.25 activations.
      if (stoneCells.length)
        s += gate * (BRAIN.race ? 38 - 5 * Math.min(minDist(mage.cell, stoneCells), 7)
                                : 22 - 3 * Math.min(minDist(mage.cell, stoneCells), 7));
      // An ALREADY-ACTIVATED loose stone is worth far more than a plain one: it
      // counts the instant it is picked up, with no trip home, so it is a whole
      // collect-and-return round-trip cheaper. Pull harder toward those.
      const hotCells = state.stones
        .filter((st) => !st.carrier && st.activated)
        .map((st) => st.cell);
      if (hotCells.length && BRAIN.race)
        s += gate * (30 - 4.5 * Math.min(minDist(mage.cell, hotCells), 7));
      if (mage.carried > 0)
        s += BRAIN.race ? 34 - 5 * Math.min(dBase, 6) : 10 - 2 * Math.min(dBase, 5);
    }
    if (BRAIN.race) s += raceScore(mage.activated, mage.carried, winStones(state));
    if (BRAIN.eval2) s += TIER_RAMP[Math.min(6, mage.activated)];
  } else {
    s -= 30; // mage off the board (queued respawn) — tempo and vulnerability
  }

  const priest = units.find((u) => u.kind === 'priest');
  if (priest) {
    if (state.gravestones.length && warriorCount(state, p) < MAX_WARRIORS) {
      // Every gravestone on the board is a Warrior nobody else can have once it
      // is spent, and the supply is finite — worth more as the bank runs down.
      const pull = 8 + 7 * scarcity;
      s += pull - 1.4 * Math.min(minDist(priest.cell, state.gravestones.map((g) => g.cell)), 6);
    }
    if (!state.ritual) s += 6 - 1.1 * Math.min(minDist(priest.cell, NEXUS_CELLS), 6);
  }

  // tempo: idle armies lose — a gentle pull keeps warriors advancing on the
  // foe (the threat/opportunity terms decide how CLOSE is wise).
  const foes = state.units.filter((u) => u.owner !== p);
  if (foes.length) {
    const fCells = foes.map((f) => f.cell);
    for (const u of units) {
      if (u.kind === 'warrior') s += Math.max(0, 10 - minDist(u.cell, fCells)) * 0.7;
    }
  }

  // fragility: losing your LAST Warrior eliminates you on the spot (and hands a
  // 2-player game to the opponent by Conquest), so the last two are precious —
  // and an enemy down to one or two is a target worth chasing (this term is
  // subtracted for rivals, so it pulls the bot onto them as hard as it guards).
  const wN = units.filter((u) => u.kind === 'warrior').length;
  if (wN <= 2) s -= (3 - wN) * 70;
  const pending = state.pendingRespawns.filter((pr) => pr.owner === p).length;
  if (pending) {
    // A queued respawn whose base an enemy is HOLDING may never come back —
    // that player is one bad round from elimination.
    const locked =
      BRAIN.eval2 &&
      state.units.some(
        (u) => u.owner !== p && baseCells(state, p).some((c) => sameCell(c, u.cell)),
      );
    s -= pending * (locked ? 46 : 24);
  }
  return s;
}

/** The first still-active player after `after` in turn order, or null. */
function nextActivePlayer(state: GameState, after: PlayerColor): PlayerColor | null {
  const idx = state.players.indexOf(after);
  for (let hop = 1; hop < state.players.length; hop++) {
    const cand = state.players[(idx + hop) % state.players.length];
    if (!state.eliminated.includes(cand)) return cand;
  }
  return null;
}

/**
 * Full positional judgement of `state` from `me`'s seat, as if `me` ended the
 * turn here: my standing minus every rival's, minus what each rival's best
 * likely reply destroys (they move before I do again), plus a discounted read
 * of my own follow-up threats — the "think what they do next" half of the
 * bot's 3-4 step lookahead. Ritual positions collapse to near-terminal scores.
 */
function evaluate(state: GameState, me: PlayerColor): number {
  if (state.winner) return state.winner === me ? WIN : -WIN;
  if (state.winMethod === 'Draw') return 0;
  if (state.eliminated.includes(me)) return -WIN * 0.8;
  const nextP = nextActivePlayer(state, me);
  // Dice still in hand this round. Every one is another activation, so a hand
  // is worth something in itself — which is also what makes a pass (giving the
  // rest of the round to the opponent) cost what it really costs.
  const occ = BRAIN.known ? occupancyOf(state) : null;
  const budget = isBudget(state);
  const myHand = occ ? handOf(state, me) : null;
  let v = sideScore(state, me);
  if (myHand) v += BRAIN.tempo * myHand.acts;
  // Budget rules: what is left of my round is the same kind of asset.
  if (budget && occ) v += BRAIN.tempo * actsLeft(state, me);
  for (const e of state.players) {
    if (e === me || state.eliminated.includes(e)) continue;
    const w = state.players.length === 2 || e === nextP ? 1 : 0.7;
    v -= sideScore(state, e);
    const eHand = occ ? handOf(state, e) : null;
    if (budget && occ) {
      // Their reach is exactly the squares and units they have left; once those
      // are gone the danger is next round's full allowance, one step further off.
      const soon = actsLeft(state, e) > 0;
      const reach = soon ? movesLeft(state, e) : budgetOf(state);
      const slots = soon ? actsLeft(state, e) : UNITS_PER_GO;
      v -= w * (soon ? 1 : 0.8) * budgetThreat(state, e, me, occ, reach, slots);
      v -= BRAIN.tempo * (soon ? slots : 0);
      v += 0.4 * budgetThreat(state, me, e, occ, movesLeft(state, me), actsLeft(state, me));
    } else if (eHand && occ) {
      // They act again this round, on dice everyone can see: read them exactly.
      v -= w * knownThreat(state, e, me, eHand, occ);
      v -= BRAIN.tempo * eHand.acts;
    } else {
      // Their next move comes next round, on dice nobody has rolled yet.
      v -= w * (occ ? 0.8 : 1) * expectedDamage(state, e, me);
    }
    if (myHand && occ) v += 0.4 * knownThreat(state, me, e, myHand, occ);
    else v += (occ ? 0.35 : 0.45) * expectedDamage(state, me, e);

    // ---- imminent-win reads (the "block or lose" instincts) ----
    const eUnits = state.units.filter((u) => u.owner === e);
    const eMage = eUnits.find((u) => u.kind === 'mage');
    if (eMage) {
      const dHome = minDist(eMage.cell, baseCells(state, e));
      if (
        occ &&
        eMage.activated + eMage.carried >= winStones(state) &&
        (budget
          ? budgetMageGetsHome(state, eMage, occ)
          : !!eHand && mageGetsHome(state, eMage, eHand, occ))
      ) {
        // Their next activation walks it home and wins, on a die already on the
        // table. Nothing else on the board matters unless this activation stops it.
        v -= WIN * 0.4;
      } else if (eMage.activated >= winStones(state)) {
        // they win the moment that mage steps home — price it at the actual
        // chance their next roll covers the distance
        v -= 1600 * reachProb('mage', dHome);
      } else if (eMage.activated + eMage.carried >= winStones(state)) {
        v -= 700 * reachProb('mage', dHome); // home → activate → win
      }
    }
    // PROPHYLAXIS: an enemy priest closing on the Nexus is a ritual brewing.
    // Contest the centre BEFORE it starts — once it stands, breaking it costs
    // a whole turn and a lucky roll (the standing-ritual terms take over below).
    if (!state.ritual) {
      const ePriest = eUnits.find((u) => u.kind === 'priest');
      if (ePriest) {
        const pd = minDist(ePriest.cell, NEXUS_CELLS);
        if (pd <= 6) {
          const myGuard = Math.min(
            99,
            ...state.units.filter((u) => u.owner === me).map((u) => minDist(u.cell, NEXUS_CELLS)),
          );
          // heavier when they'd get there before any of my units can contest
          v -= (7 - pd) * (myGuard > pd ? 16 : 7);
        }
      }
    }
  }
  v += state.eliminated.filter((p) => p !== me).length * 200;

  if (state.ritual && ritualStands(state)) {
    const p = ritualSurvival(state, occ ?? undefined);
    // Nobody can reach it before play returns — the Rite IS the result.
    const settled = !!occ && p >= 0.9;
    if (state.ritual.player === me) {
      // Squared: a coin-flip ritual is a cheap lottery ticket that bleeds the
      // Priest — only near-unstoppable rituals should outshine the board game.
      v += settled ? WIN * 0.4 : 5200 * p * p;
    } else if (occ) {
      // Priced by how likely it is to survive what WE can still throw at it —
      // a Rite we hold a sure break for costs little, one we can't touch is lost.
      v -= settled ? WIN * 0.4 : 6500 * p;
    } else {
      // If the ritualist plays next, nobody else gets a turn to break it —
      // ending our turn like this is close to losing outright.
      v -= state.ritual.player === nextP ? 6500 : 2600;
    }
  }
  return v;
}

// ---- Simulation (hypothetical futures — real games still roll real dice) ---

type Rng = () => number;
const HI = 0.999999; // rigs a die to its top face
const LO = 0; //         …and to a 1
function seqRng(vals: number[]): Rng {
  let i = 0;
  return () => vals[Math.min(i++, vals.length - 1)];
}

/**
 * The outcome states of playing `a`, with probabilities. Deterministic plays
 * return one state; combat splits into its decisive win/lose branches at the
 * true odds (rigged RNGs construct each branch — this is how the bot reasons
 * about luck WITHOUT peeking at any real roll). An engine-rejected play
 * returns the input state unchanged, which the search treats as illegal.
 */
function outcomes(state: GameState, a: BotAction): { p: number; s: GameState }[] {
  switch (a.type) {
    case 'move':
      return [{ p: 1, s: moveUnit(state, a.unitId, a.dieId, a.dest) }];
    case 'collect':
      return [{ p: 1, s: collect(state, a.unitId) }];
    case 'activate':
      return [{ p: 1, s: activate(state, a.unitId) }];
    case 'resurrect':
      return [{ p: 1, s: resurrect(state, a.unitId) }];
    case 'ritual':
      return [{ p: 1, s: beginRitual(state, a.unitId) }];
    case 'nova':
      // no defence rolls and fixed diagonal stone placement — fully deterministic
      return [{ p: 1, s: resolveNova(state, a.unitId) }];
    case 'attack': {
      const ids = plannedAttackers(state, a.unitId, a.targetId);
      if (!ids.length) return [{ p: 1, s: state }];
      const pWin = combatOdds(state, ids, a.targetId).win;
      const win = resolveAttack(state, ids, a.targetId, seqRng([...ids.map(() => HI), LO]));
      const lose = resolveAttack(state, ids, a.targetId, seqRng([...ids.map(() => LO), HI]));
      return [
        { p: pWin, s: win },
        { p: 1 - pWin, s: lose },
      ];
    }
    case 'bolt': {
      // Only a Mage can block a Bolt: anything else is a single certain outcome,
      // a Mage splits the play into hit / blocked at the duel's true odds.
      const target = unitById(state, a.targetId);
      if (target?.kind !== 'mage') return [{ p: 1, s: resolveBolt(state, a.unitId, a.targetId) }];
      const pHit = combatOdds(state, [a.unitId], a.targetId).win;
      return [
        { p: pHit, s: resolveBolt(state, a.unitId, a.targetId, seqRng([HI, LO])) },
        { p: 1 - pHit, s: resolveBolt(state, a.unitId, a.targetId, seqRng([LO, HI])) },
      ];
    }
  }
}

// ---- The search ------------------------------------------------------------
// Depth counts PLAYS within the bot's own turn (a move, an action…). Each leaf
// is judged by evaluate(), whose opponent-reply model extends the horizon a
// further step — and the finalists are then re-judged by ROLLOUTS that play
// the game forward through the real engine: the rest of my turn, the enemy's
// whole reply turn, and (heads-up) my following turn — 5-10 plies deep.

interface Search {
  deadline: number;
  /** Transposition memo: different play orders reach the same position — pay
   *  for its subtree once. Keyed by position fingerprint + remaining depth. */
  memo: Map<string, number>;
}
const newSearch = (deadline: number): Search => ({ deadline, memo: new Map() });

/** Cheap structural fingerprint of everything the in-turn search can change. */
function fingerprint(state: GameState): string {
  let s = state.current + state.turnPhase;
  for (const u of state.units) s += `|${u.id}:${u.cell.r},${u.cell.c},${u.carried},${u.activated}`;
  for (const d of state.dice)
    s += `~${d.kind[0]}${d.value}${Object.entries(d.usedBy).map(([p, u]) => p[0] + u).sort().join('')}`;
  for (const st of state.stones) if (!st.carrier) s += `.${st.cell.r},${st.cell.c}`;
  for (const g of state.gravestones) s += `+${g.cell.r},${g.cell.c}`;
  s += `!${state.unitsMovedThisTurn.join(',')};${state.unitsActedThisTurn.join(',')}`;
  for (const [p, n] of Object.entries(state.moveSpent ?? {}).sort()) s += `$${p[0]}${n}`;
  s += state.ritual ? `R${state.ritual.player}` : '';
  for (const pr of state.pendingRespawns) s += `p${pr.owner[0]}${pr.kind[0]}`;
  s += `e${state.eliminated.length}`;
  return s;
}

/** Best achievable value for the REST of the current turn from `state`
 *  (ending the turn immediately is always on the table). */
function turnValue(state: GameState, me: PlayerColor, depth: number, sr: Search): number {
  if (state.winner) return state.winner === me ? WIN : -WIN;
  if (state.winMethod === 'Draw') return 0;
  if (depth <= 0 || performance.now() > sr.deadline) return evaluate(state, me);
  const key = depth >= 2 ? `${fingerprint(state)}#${depth}` : null;
  if (key) {
    const hit = sr.memo.get(key);
    if (hit !== undefined) return hit;
  }
  const here = evaluate(state, me);
  const cands = candidateActions(state, 'hard').sort((a, b) => b.score - a.score);
  const K = BRAIN.wide ? (depth >= 2 ? 5 : 4) : depth >= 2 ? 4 : 3;
  let best = here;
  for (const c of cands.slice(0, K)) {
    const v = actionValue(state, c.a, me, depth, sr);
    if (v > best) best = v;
    if (performance.now() > sr.deadline) break;
  }
  if (key) sr.memo.set(key, best);
  return best;
}

/** Expectimax value of one play: probability-weighted turnValue over its
 *  outcome branches. Unlikely branches get only a shallow look. */
function actionValue(state: GameState, a: BotAction, me: PlayerColor, depth: number, sr: Search): number {
  const outs = outcomes(state, a);
  let v = 0;
  for (const o of outs) {
    if (o.s === state) return -Infinity; // engine rejected the play — never pick it
    if (o.p <= 0.0005) continue;
    const d = outs.length > 1 && o.p < 0.25 ? Math.min(depth - 1, 1) : depth - 1;
    v += o.p * turnValue(o.s, me, d, sr);
  }
  return v;
}

/** Root shortlist: the best few plays PER UNIT, then the global best — so a
 *  quiet unit's crucial move (a mage flee, a warrior march) is never crowded
 *  out of the search by one loud unit's many options. */
function rootCandidates(cands: Cand[]): Cand[] {
  const sorted = [...cands].sort((a, b) => b.score - a.score);
  const big = BRAIN.wide && SEARCH_BUDGET_MS >= 200; // live budget → widest nets
  // (a still-wider net at 450ms was arena-tested and CUT — more roots in the
  // same pass window just deadline-cuts the depth-4/6 reads into noise)
  const cap = BRAIN.wide ? (big ? 5 : 4) : 3;
  const total = BRAIN.wide ? (big ? 24 : 18) : 14;
  const perUnit = new Map<string, number>();
  const picked: Cand[] = [];
  for (const c of sorted) {
    const n = perUnit.get(c.a.unitId) ?? 0;
    if (n >= cap) continue;
    perUnit.set(c.a.unitId, n + 1);
    picked.push(c);
    if (picked.length >= total) break;
  }
  return picked;
}

// ---- Rollouts: play the game forward through the real engine ---------------
// NO CHEATING, still: simulated turns use RIGGED SAMPLE dice (nothing is
// peeked — the model assumes typical rolls, and with `reply` on ALSO prices a
// strong roll for the enemy), and simulated combats take their most likely
// outcome. It's how a strong human reads ahead: "if the dice behave — and if
// theirs behave WELL — here is where we all stand in two turns."

/** Rigged roll: [mage 4, priest 4, warrior 5/4/3] via rollDice's rng hook. */
const typicalRoll = () => seqRng([0.583, 0.583, 0.75, 0.583, 0.417]);
/** Rigged strong roll: [mage 5, priest 5, warrior 6/5/4] — "they roll well". */
const strongRoll = () => seqRng([0.75, 0.75, 0.917, 0.75, 0.583]);

/** One simulated play for the CURRENT player of `state`, executed as its most
 *  likely branch. With `reply` on (and time left) the few best-looking
 *  candidates get a real 1-ply expectimax read from that player's own seat —
 *  the simulated opponent plays like the bot, not like a greedy heuristic.
 *  Near the deadline (or classic mode) it falls back to the raw heuristic.
 *  Returns null when passing beats every play (end the turn). */
function policyPlay(state: GameState, sr: Search): GameState | null {
  const cands = candidateActions(state, 'hard');
  if (!cands.length) return null;
  const actor = state.current;
  if (replyActive() && performance.now() < sr.deadline - 8) {
    const top = [...cands].sort((a, b) => b.score - a.score).slice(0, 5);
    let bestS: GameState | null = null;
    let bestV = evaluate(state, actor) - 1; // play on ties, pass when clearly worse
    for (const c of top) {
      const outs = outcomes(state, c.a);
      let v = 0;
      let likely = outs[0];
      let legal = true;
      for (const o of outs) {
        if (o.s === state) {
          legal = false;
          break;
        }
        v += o.p * evaluate(o.s, actor);
        if (o.p > likely.p) likely = o;
      }
      if (!legal) continue;
      if (v > bestV) {
        bestV = v;
        bestS = likely.s;
      }
    }
    return bestS;
  }
  const best = cands.reduce((a, b) => (a.score >= b.score ? a : b));
  if (best.score < 6) return null; // nothing worth doing — pass
  const outs = outcomes(state, best.a);
  const likely = outs.reduce((a, b) => (a.p >= b.p ? a : b));
  return likely.s === state ? null : likely.s; // engine rejected — stop, don't loop
}

/** Play out the current player's ACTIVATION (rolling the round's dice first if
 *  they have not been thrown), each play chosen by `policyPlay`, then pass. An
 *  activation is at most a same-colour bundle, so a handful of plays covers it.
 *  `roll` rigs the unknown dice. */
function playOutTurn(state: GameState, sr: Search, roll: () => Rng = typicalRoll): GameState {
  let s = state;
  if (s.turnPhase === 'roll') s = rollDice(s, roll());
  for (let plays = 0; plays < 6 && s.turnPhase === 'act' && !s.winner; plays++) {
    if (performance.now() > sr.deadline) break;
    const next = policyPlay(s, sr);
    if (!next) break;
    s = next;
  }
  return s.winner ? s : endActivation(s);
}

/** One sampled future: finish my turn, give every rival a WHOLE reply turn
 *  (just the next one in classic mode), and in a heads-up game play my
 *  following turn too — then score the far position. `enemyRoll` rigs what
 *  the rivals' unknown dice come up as. Wins/losses discovered along the way
 *  collapse to near-terminal scores (sooner = stronger). */
function rolloutOnce(
  state: GameState,
  me: PlayerColor,
  sr: Search,
  enemyRoll: () => Rng,
): number {
  let s = state;
  if (s.winner) return s.winner === me ? WIN : -WIN;
  // my remaining plays + end turn
  s = s.current === me ? playOutTurn(s, sr) : s;
  if (s.winner) return s.winner === me ? WIN * 0.99 : -WIN * 0.99;
  // each rival's whole reply turn (one in heads-up; all of them with `reply`)
  for (let g = 0; s.current !== me && !s.winner && g < s.players.length; g++) {
    if (!replyActive() && g >= 1) break;
    s = playOutTurn(s, sr, enemyRoll);
  }
  if (s.winner) return s.winner === me ? WIN * 0.97 : -WIN * 0.97;
  // heads-up: my next turn as well
  if (s.players.length - s.eliminated.length === 2 && s.current === me) {
    s = playOutTurn(s, sr);
    if (s.winner) return s.winner === me ? WIN * 0.95 : -WIN * 0.95;
  }
  return evaluate(s, me);
}

/**
 * Deep judgement of a mid-turn position. Classic mode is one typical-dice
 * future. With `reply` on the enemy's luck is sampled — typical AND strong —
 * and blended 0.65/0.35, so a "win" that only survives average enemy dice
 * never reads as safe, and a line that collapses when they roll well is
 * priced accordingly. (A typical-dice LOSS needs no second sample: stronger
 * enemy dice can only make it worse.)
 */
function rolloutValue(state: GameState, me: PlayerColor, sr: Search): number {
  const t = rolloutOnce(state, me, sr, typicalRoll);
  if (!replyActive()) return t;
  if (t <= -WIN * 0.9 || performance.now() > sr.deadline) return t;
  const g = rolloutOnce(state, me, sr, strongRoll);
  return 0.65 * t + 0.35 * g;
}

/** Probability-weighted rollout over a play's outcome branches. */
function deepValue(state: GameState, a: BotAction, me: PlayerColor, sr: Search): number {
  const outs = outcomes(state, a);
  let v = 0;
  for (const o of outs) {
    if (o.s === state) return -Infinity;
    if (o.p <= 0.0005) continue;
    v += o.p * rolloutValue(o.s, me, sr);
  }
  return v;
}

/**
 * Hard's chooser: a staged, deadline-bounded search.
 *   pass 1 — every shortlisted candidate gets a shallow (depth-2) look;
 *   pass 2 — the best survivors re-search at depth 4;
 *   pass 3 — while time remains, the finalists (and "end turn now") are
 *            re-judged by full game rollouts (my turn → their turn → mine).
 * The turn ends when nothing beats standing pat.
 */
function searchAction(state: GameState): BotAction | null {
  const me = state.current;
  const t0 = performance.now();
  const hardDeadline = t0 + SEARCH_BUDGET_MS;
  // Adversarial rollouts get the tail of the think — but only the TRUE
  // surplus: the in-turn passes keep the full ~300ms they were tuned to
  // saturate at, so funding pass 3 never shallows passes 1-2b.
  const passEnd = t0 + Math.max(SEARCH_BUDGET_MS * 0.62, Math.min(300, SEARCH_BUDGET_MS));
  const sr = newSearch(BRAIN.rollouts && replyActive() ? passEnd : hardDeadline);
  const cands = candidateActions(state, 'hard');
  if (!cands.length) return null;
  // "Do nothing more" ends the GO, and an unused allowance is LOST — it never
  // banks for later. So standing pat must be judged as a player with no plays
  // left at all (`passed` is what `actsLeft` reads), whether or not something
  // has already been committed. Judged as the plain position instead, the bot
  // prices the units it is about to throw away as if it still had them, and
  // stops its go one or two moves early, every go.
  const endNow = BRAIN.known
    ? evaluate({ ...state, passed: [...state.passed, me] }, me)
    : evaluate(state, me);

  const pass1 = rootCandidates(cands).map((c) => ({ c, v: actionValue(state, c.a, me, 2, sr) }));
  pass1.sort((a, b) => b.v - a.v);

  const big = BRAIN.wide && SEARCH_BUDGET_MS >= 200;
  const finalists: { c: Cand; v: number }[] = [];
  for (const e of pass1.slice(0, BRAIN.wide ? (big ? 10 : 8) : 6)) {
    if (e.v === -Infinity) continue;
    const v = performance.now() > sr.deadline ? e.v : actionValue(state, e.c.a, me, 4, sr);
    finalists.push({ c: e.c, v });
  }
  finalists.sort((a, b) => b.v - a.v);
  if (!finalists.length) return null;

  // ---- pass 2b: iterative deepening — spend leftover budget re-reading the
  // leaders at depth 6 (a whole turn of plays), memo making revisits cheap ----
  if (BRAIN.wide && sr.deadline - performance.now() > (sr.deadline - t0) * 0.35) {
    for (const f of finalists.slice(0, big ? 6 : 4)) {
      if (performance.now() > sr.deadline) break;
      f.v = actionValue(state, f.c.a, me, 6, sr);
    }
    finalists.sort((a, b) => b.v - a.v);
  }

  // ---- pass 3: sanity-check the podium by playing the game forward ----
  // The rollout's scalar is too deterministic to RANK by (it prices luck as
  // certainty), but it is excellent at spotting CONCRETE events two turns
  // out: "this play lets their mage walk home and win", "ending now hands
  // them the ritual", "this line wins outright". So it vetoes blunders and
  // seizes discovered wins; ordinary ranking stays with the searched value.
  const LOSS_BAR = -WIN * 0.5;
  const WIN_BAR = WIN * 0.5;
  const deeps = new Map<Cand, number>();
  let endDeep = 0;
  sr.deadline = hardDeadline; // pass 3 gets the reserved tail of the budget
  const spare = hardDeadline - performance.now();
  const useRollouts =
    BRAIN.rollouts &&
    spare > SEARCH_BUDGET_MS * (replyActive() ? 0.18 : 0.2) &&
    !finalists.some((f) => f.v >= WIN * 0.9);
  if (useRollouts) {
    // Fair-share the tail: "end now" and each finalist get an equal slot of
    // it, so one expensive adversarial rollout can't starve the rest of their
    // deep read (inside a slot, policyPlay degrades to greedy near its cut).
    const nDeep = Math.min(4, finalists.length);
    const slot = replyActive() ? spare / (nDeep + 1) : Infinity;
    const until = () => Math.min(hardDeadline, performance.now() + slot);
    // "end my turn right now" gets the same deep look the plays do (endTurn
    // first — otherwise the rollout would spend the dice we propose to pass)
    sr.deadline = until();
    endDeep = rolloutValue(endActivation(state), me, sr);
    for (const f of finalists.slice(0, nDeep)) {
      if (performance.now() > hardDeadline) break;
      sr.deadline = until();
      deeps.set(f.c, deepValue(state, f.c.a, me, sr));
    }
    sr.deadline = hardDeadline;
    // a play whose rollout WINS beats everything (soonest win first)
    let winA: BotAction | null = null;
    let winV = -Infinity;
    for (const [c, d] of deeps) {
      if (d >= WIN_BAR && d > winV) {
        winV = d;
        winA = c.a;
      }
    }
    if (winA) return winA;
  }

  let bestA: BotAction | null = null;
  let bestV = -Infinity;
  for (const f of finalists) {
    // veto: the rollout watched this line hand the game away — skip it
    // unless literally every option (including passing) loses anyway
    const d = deeps.get(f.c);
    if (d !== undefined && d <= LOSS_BAR && endDeep > LOSS_BAR) continue;
    const noise = BRAIN.jitter ? Math.random() * 4 - 2 : 0;
    const vv = f.v + f.c.score * 0.01 + noise;
    if (vv > bestV) {
      bestV = vv;
      bestA = f.c.a;
    }
  }
  // ending the turn hands the game away, and some play doesn't → play it
  if (useRollouts && endDeep <= LOSS_BAR && bestA) return bestA;
  // Dice don't carry over — on a measured tie, playing beats passing. Only
  // stand pat when every play is clearly WORSE than the current position.
  return bestA && bestV > endNow - 1 ? bestA : null;
}

// ---- Public chooser --------------------------------------------------------

/** The greedy one-ply brain (easy/medium's chooser, hard's safety net). */
function greedyAction(state: GameState, level: BotLevel): BotAction | null {
  if (state.turnPhase !== 'act' || state.winner) return null;
  const cfg = CFG[level];
  const cands = candidateActions(state, level);
  if (!cands.length) return null;
  if (Math.random() < cfg.eps) return cands[(Math.random() * cands.length) | 0].a;
  const best = cands.reduce((a, b) => (a.score >= b.score ? a : b));
  return best.score >= cfg.endBar ? best.a : null;
}

/** The bot's next play. Easy/medium pick greedily; hard runs the search brain
 *  (falling back to greedy if the search ever throws). `null` ends the turn. */
export function chooseAction(state: GameState, level: BotLevel): BotAction | null {
  if (state.turnPhase !== 'act' || state.winner) return null;
  if (level !== 'hard') return greedyAction(state, level);
  try {
    return searchAction(state);
  } catch {
    return greedyAction(state, 'hard');
  }
}

// DEV-only: expose the brain for the headless balance arena (tools/recorder).
if (typeof window !== 'undefined' && import.meta.env?.DEV) {
  (window as unknown as { __bot?: object }).__bot = {
    chooseAction,
    greedyAction,
    setSearchBudget,
    setBrainOpts,
    evaluate,
  };
}
