import { create } from 'zustand';
import { createGame, orderPlayers, playerSet } from './game/setup';
import { createTutorialGame } from './game/tutorialSetup';
import {
  activate,
  attackTargets,
  beginRitual,
  boltTargets,
  canActivate,
  canCollect,
  canCommitDie,
  canDieMoveUnit,
  canResurrect,
  canRitual,
  collect,
  combatOdds,
  endActivation,
  gameOver,
  isBudget,
  legalMoves,
  magePowerDie,
  moveUnit,
  movesLeft,
  novaVictims,
  plannedAttackers,
  resolveAttack,
  resolveBolt,
  resolveNova,
  resurrect,
  rollDice,
  setRolledValues,
  slotsLeft,
  unitById,
} from './game/rules';
import { sameCell } from './game/board';
import { CVD_KEY, applyPalette, cvdAtStart } from './three/coords';
import type { Cell, GameState, PlayerColor, UnitKind } from './game/types';
import type { BotLevel } from './game/bot';
import { suggestHint, type Hint } from './game/hint';
import { puzzleById } from './game/puzzles';
import { TUT_LOCK, tutAllows, type TutRestrict } from './ui/tutorial/restrict';

export type HealthBarMode = 'off' | 'always' | 'hover';
export type LayoutMode = 'desktop' | 'mobile';
export type ModalId = 'newGame' | 'settings' | null;

// ---- Tutorial task guardrails ----------------------------------------------
// While a hands-on tutorial task is live, only the interaction the step
// teaches is accepted: the UI hides every other choice and the store refuses
// it, so a stray click can never wreck the staged lesson (move the Priest away
// from the gravestone, single-attack instead of triple, end the turn…).
// Null — the usual case — means no restriction.

// (The types, `tutAllows` and the between-task lock live in ui/tutorial/restrict.ts
// so the tutorial's pure task table and its sweep test share them.)
export { TUT_LOCK, tutAllows };
export type { TutActionName, TutRestrict } from './ui/tutorial/restrict';

// Compact phone layout: restored from the player's saved choice, else
// auto-detected once from the device (coarse pointer or a small viewport —
// e.g. an iPhone 14 in landscape is 844×390).
function detectLayout(): LayoutMode {
  try {
    const saved = localStorage.getItem('ms-layout');
    if (saved === 'mobile' || saved === 'desktop') return saved;
  } catch {
    /* storage may be unavailable (private mode) — fall through to detection */
  }
  if (typeof window === 'undefined') return 'desktop';
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const small = Math.min(window.screen?.width ?? 9999, window.screen?.height ?? 9999) < 500;
  return coarse || small ? 'mobile' : 'desktop';
}

/** The player's saved Graphics choice, or null when they never picked one. */
function savedLowGfx(): boolean | null {
  try {
    const v = localStorage.getItem('ms-lowgfx');
    return v === '1' ? true : v === '0' ? false : null;
  } catch {
    return null;
  }
}

/** Default graphics for a player who never chose: Low on phones and on
 *  machines with few cores or little memory, Full otherwise. The live frame
 *  rate can still step a Full default down (`autoLowGfx`). */
function weakDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency ?? 8;
  const memory = nav.deviceMemory ?? 8;
  return detectLayout() === 'mobile' || cores <= 4 || memory <= 4;
}

/** A unit that was just defeated — captured before the engine removes it, so the
 *  3D layer can play its collapse animation at the square where it fell. */
export interface DeathEvent {
  id: string;
  kind: UnitKind;
  owner: PlayerColor;
  cell: Cell;
}

/** The result of an attack, announced ONLY once the physical combat dice have
 *  settled face-up on the table (so the number reveal builds tension). */
export interface CombatRollInfo {
  attacker: PlayerColor;
  attackRoll: number;
  defender: PlayerColor;
  defenseRoll: number;
  outcome: 'win' | 'lose' | 'draw';
  nonce: number;
  /** Each attacker die as it landed, so the HUD can show the dice themselves
   *  and not just a total (a Triple attack is three numbers summed). */
  attackDice?: number[];
  attackFaces?: number;
  defenseFaces?: number;
}

/** Announced the INSTANT an attack is declared (before the dice even settle):
 *  who attacks whom and with which dice — "Red Warrior ×3 attacks Green Mage,
 *  3d6 vs d12". Cleared together with the roll announcement. */
export interface CombatIntro {
  /** 'attack' = normal melee; 'bolt'/'nova' = Mage sorcery announcements. */
  kind?: 'attack' | 'bolt' | 'nova';
  attacker: PlayerColor;
  attackerKind: UnitKind;
  count: number;
  defender: PlayerColor;
  defenderKind: UnitKind;
  attackFaces: string;
  defenseFaces: string;
}

export interface Settings {
  healthBars: HealthBarMode;
  /** Per-turn time limit in seconds, or null for no limit. */
  turnSeconds: number | null;
  /** Silence the sound effects (music has its own toggle). */
  sfxMuted: boolean;
  /** Interface layout: compact 'mobile' (phones, landscape) or full 'desktop'. */
  layout: LayoutMode;
  /** Shorten combat dice/death timings for players who fight a lot. */
  fastDice: boolean;
  /** Low graphics for weaker machines: native resolution, no real-time
   *  shadows or candle lights, no exterior town or prop dressing. */
  lowGfx: boolean;
  /** True while lowGfx is the automatic default, not the player's choice. */
  gfxAuto: boolean;
  /** Camera lock: keep the camera at its start position and ROTATE THE BOARD
   *  to face each human player instead (bots keep the last human's view). */
  cameraFix: boolean;
  /** Colour-blind mode: safer team colours plus a team symbol under every unit. */
  cvd: boolean;
}

interface UIState {
  game: GameState;
  selectedUnitId: string | null;
  selectedDieId: string | null;
  hoveredUnitId: string | null;
  /**
   * The board as it stood at the START of the activation in progress — what
   * "Undo" puts back. Null when there is nothing to take back: no die committed
   * yet, or the activation has already resolved a fight (undoing a fight would
   * hand the player a free re-roll, so a resolved kill stands).
   */
  undoPoint: GameState | null;

  /** True while the 3D dice are tumbling (before values are reported). */
  rolling: boolean;
  /** Increments each roll so the 3D roller knows to throw fresh dice. */
  rollNonce: number;
  reportDiceValues: (values: number[]) => void;

  /** The most recent unit defeat + a nonce, so the 3D layer can play a one-shot
   *  collapse animation each time a unit falls. */
  lastDeath: DeathEvent | null;
  deathNonce: number;
  /** Bumped when the Rapier WASM world panics (it poisons itself — every later
   *  call throws). Keyed onto <Physics> so the world remounts fresh. */
  physicsEpoch: number;
  bumpPhysicsEpoch: () => void;
  /** True while the 3D view is down (SceneBoundary caught a crash) — rolls then
   *  resolve from engine values almost immediately instead of waiting 10s. */
  sceneDown: boolean;
  setSceneDown: (down: boolean) => void;
  /** The four-card Quick Start is on screen. It PAUSES the turn clock and the
   *  bots, so a new player reading it never loses their first go. */
  quickStart: boolean;
  setQuickStart: (open: boolean) => void;
  /** The one-time alpha welcome is on screen — pauses play the same way. */
  welcomeOpen: boolean;
  setWelcomeOpen: (open: boolean) => void;
  /** Bumped to throw the whole 3D view away and build a fresh one — used when
   *  the browser takes the WebGL context (typically while the player is in
   *  another app or window) and a dead black board would otherwise remain. */
  sceneEpoch: number;
  rebuildScene: () => void;
  /** Camera-lock view: quarter-turns applied to the BOARD so the acting human's
   *  edge faces the fixed camera (0 when the lock is off; bots don't move it). */
  viewOffset: number;
  /** Bumped when the camera lock engages — the scene snaps back to its start pose. */
  camResetNonce: number;
  /** Bumped on every attack so the HUD replays the combat dice roll. */
  combatNonce: number;
  /** The rolled combat result to announce — set by the 3D dice layer the moment
   *  the physical dice SETTLE (not when the attack resolves), so "X rolls N,
   *  Y rolls M" appears only after the faces are shown. Cleared when the dice
   *  sweep away. */
  combatRoll: CombatRollInfo | null;
  showCombatRoll: (info: Omit<CombatRollInfo, 'nonce'> | null) => void;
  /** The "X attacks Y — 3d6 vs d6" banner, shown while the dice tumble. */
  combatIntro: CombatIntro | null;
  /** Keep the landed combat dice (and their result banner) on screen until
   *  this is cleared. The tutorial holds them while it talks about the fight. */
  holdCombat: boolean;
  setHoldCombat: (hold: boolean) => void;
  /** The hint on screen, valid only while `game` is still `hint.forGame`. */
  hint: (Hint & { forGame: GameState }) | null;
  /** Ask the Hard brain what the current (human) player should do. */
  showHint: () => void;
  clearHint: () => void;

  playerCount: number;
  /** Team colours selected for the local game, in clockwise turn order. Each
   *  colour also fixes that player's home edge (red=top, blue=right, …). */
  playerColors: PlayerColor[];
  /** Chosen MageStone layout id (or 'random' to reroll each game). */
  stoneLayoutId: string;
  settings: Settings;
  modal: ModalId;
  /** False until the first game is started — the opening New Game modal is then
   *  mandatory (no Cancel/close) so the player must pick before the timer runs. */
  started: boolean;
  /** A fresh id for each match started. Game Results use it as the result's id,
   *  so one match can only ever be recorded once (finished or rage-quit). */
  matchId: string;
  /** True while the guided Tutorial mode is running (TutorialCoach drives play). */
  tutorial: boolean;
  /** Live task guardrails (hands-on tutorial only) — see TutRestrict above. */
  tutRestrict: TutRestrict | null;
  /** Id of the daily puzzle being played, or null. Puzzles are never recorded
   *  in Game Results, saved for Resume Match or timed. */
  puzzle: string | null;
  /** Load a puzzle's position (also used to try again). */
  startPuzzle: (id: string) => void;
  setTutRestrict: (r: TutRestrict | null) => void;

  /** Online multiplayer: true for a networked match; `myColor` is the colour this
   *  client controls (null = local hot-seat, where every colour is controllable). */
  online: boolean;
  myColor: PlayerColor | null;
  /** Colours played by AI bots (and their difficulty). */
  bots: Partial<Record<PlayerColor, BotLevel>>;
  /** True when THIS client executes bot turns: always in hot-seat; online, only
   *  the host (otherwise every client would move the bots at once). */
  botController: boolean;
  startOnline: (
    state: GameState,
    myColor: PlayerColor,
    bots?: Partial<Record<PlayerColor, BotLevel>>,
    isHost?: boolean,
  ) => void;
  setLocalMode: () => void;
  /** Start the guided Tutorial: a pre-arranged 2-player board the TutorialCoach
   *  plays automatically while narrating every rule. */
  startTutorial: () => void;
  /** Tutorial-only fixed roll: set the 5 dice to exact values with no physics
   *  throw, so the guided script is deterministic (order: mage, priest, w, w, w). */
  tutorialRoll: (values: number[]) => void;

  newGame: (
    players?: number | PlayerColor[],
    stoneLayoutId?: string,
    bots?: Partial<Record<PlayerColor, BotLevel>>,
    /** Optional variants: a shorter MageStone race, or no Rite. */
    variants?: { stonesToWin?: number; noRitual?: boolean },
  ) => void;
  openModal: (modal: Exclude<ModalId, null>) => void;
  closeModal: () => void;
  setHealthBars: (mode: HealthBarMode) => void;
  setTurnSeconds: (seconds: number | null) => void;
  setSfxMuted: (muted: boolean) => void;
  setLayout: (layout: LayoutMode) => void;
  setFastDice: (fast: boolean) => void;
  setLowGfx: (low: boolean) => void;
  /** Frame rate is struggling: drop to Low, unless the player chose Full. */
  autoLowGfx: () => void;
  setCameraFix: (on: boolean) => void;
  setCvd: (on: boolean) => void;
  setHovered: (unitId: string | null) => void;

  roll: () => void;
  selectUnit: (unitId: string | null) => void;
  selectDie: (dieId: string | null) => void;
  moveTo: (dest: Cell) => void;
  /** Finish this activation and pass play on (a round ends when nobody has
   *  dice left). */
  endActivation: () => void;
  /** Take the whole activation back to how it began (see `undoPoint`). */
  undoActivation: () => void;

  /** Attack `targetId` with the currently selected unit. `attackerIds` lets the
   *  action bar pick the coordination level (single/double/triple); omitted, the
   *  board-click path auto-maximises coordination via `plannedAttackers`. `rng`
   *  overrides the dice randomness (the guided Tutorial scripts its combat). */
  attack: (targetId: string, attackerIds?: string[], rng?: () => number) => void;
  /** Bolt targeting mode: the next enemy clicked takes the ranged bolt. */
  boltMode: boolean;
  setBoltMode: (on: boolean) => void;
  castBolt: (targetId: string, rng?: () => number) => void;
  castNova: (rng?: () => number) => void;
  collectStones: () => void;
  activateStones: () => void;
  doResurrect: () => void;
  doRitual: () => void;
}

// Rate-limits physics-world rebuilds (see bumpPhysicsEpoch).
let lastEpochBump = 0;
// Rate-limits whole-scene rebuilds (see rebuildScene).
let lastSceneRebuild = 0;

/** In an online match a client may only act on its own colour's turn — except
 *  the bot controller (the host), which also acts for the bot colours. */
const outOfTurn = (s: UIState) =>
  s.online && s.game.current !== s.myColor && !(s.botController && s.bots[s.game.current]);

/**
 * The guardrails a PLAYER gesture meets right now: the live task's, the
 * between-task LOCK while the tutorial runs (see TUT_LOCK), or none at all.
 * The 3D view and HUD select this too, so whatever is refused also stops
 * glowing and its buttons disappear.
 */
export const activeRestrict = (s: { tutRestrict: TutRestrict | null; tutorial: boolean }): TutRestrict | null =>
  s.tutRestrict ?? (s.tutorial ? TUT_LOCK : null);

// The guided tutorial moves pieces itself (between-task beats, and fallbacks
// for a task left undone) through these same store actions. While it does —
// and only then — the guardrails stand aside.
let scriptDepth = 0;
export function asTutorialScript<T>(fn: () => T): T {
  scriptDepth++;
  try {
    return fn();
  } finally {
    scriptDepth--;
  }
}
const rx = (s: UIState): TutRestrict | null => (scriptDepth > 0 ? null : activeRestrict(s));

/** A new id for a match: also the id its Game Results row is stored under. */
export function newMatchId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export const useGame = create<UIState>((set, get) => ({
  game: createGame(2),
  selectedUnitId: null,
  selectedDieId: null,
  hoveredUnitId: null,
  undoPoint: null,
  rolling: false,
  rollNonce: 0,
  lastDeath: null,
  deathNonce: 0,
  physicsEpoch: 0,
  sceneDown: false,
  quickStart: false,
  welcomeOpen: false,
  sceneEpoch: 0,
  boltMode: false,
  combatNonce: 0,
  combatRoll: null,
  combatIntro: null,
  holdCombat: false,
  setHoldCombat: (hold) => set({ holdCombat: hold }),
  hint: null,
  showHint: () => {
    const s = get();
    if (s.game.turnPhase !== 'act' || gameOver(s.game)) return;
    const h = suggestHint(s.game);
    const unitId = h.action?.unitId ?? null;
    set({
      hint: { ...h, forGame: s.game },
      // Select the unit the hint is about so its moves and buttons show.
      selectedUnitId: unitId,
      boltMode: false,
    });
  },
  clearHint: () => set({ hint: null }),
  playerCount: 2,
  playerColors: playerSet(2),
  stoneLayoutId: 'diamond',
  settings: {
    healthBars: 'off',
    turnSeconds: 90, // a whole go — up to three units — not one activation
    sfxMuted: false,
    layout: detectLayout(),
    fastDice: false,
    lowGfx: savedLowGfx() ?? weakDevice(),
    gfxAuto: savedLowGfx() === null,
    cameraFix: (() => {
      try {
        return localStorage.getItem('ms-camerafix') === '1';
      } catch {
        return false;
      }
    })(),
    cvd: cvdAtStart,
  },
  viewOffset: 0,
  camResetNonce: 0,
  // Open the New Game selector on first load so the player chooses players/timer
  // before the turn timer starts (the timer pauses while any modal is open).
  modal: 'newGame',
  started: false,
  matchId: newMatchId(),
  tutorial: false,
  puzzle: null,
  tutRestrict: null,
  online: false,
  myColor: null,
  bots: {},
  botController: true,

  startOnline: (state, myColor, bots = {}, isHost = false) =>
    set({
      game: state,
      online: true,
      myColor,
      bots,
      botController: isHost,
      started: true,
      tutorial: false,
      puzzle: null,
      tutRestrict: null,
      modal: null,
      selectedUnitId: null,
      selectedDieId: null,
      hoveredUnitId: null,
      undoPoint: null,
      rolling: false,
    }),

  setLocalMode: () =>
    set((s) => ({
      online: false,
      myColor: null,
      bots: {},
      botController: true,
      started: false,
      tutorial: false,
      puzzle: null,
      tutRestrict: null,
      modal: 'newGame',
      game: createGame(s.playerColors, s.stoneLayoutId),
      selectedUnitId: null,
      selectedDieId: null,
      rolling: false,
    })),

  startPuzzle: (id) => {
    const p = puzzleById(id);
    if (!p) return;
    set({
      online: false,
      myColor: null,
      bots: {},
      botController: true,
      started: true,
      tutorial: false,
      tutRestrict: null,
      puzzle: id,
      modal: null,
      game: p.build(),
      matchId: newMatchId(),
      selectedUnitId: null,
      selectedDieId: null,
      hoveredUnitId: null,
      undoPoint: null,
      rolling: false,
    });
  },

  startTutorial: () =>
    set({
      online: false,
      myColor: null,
      bots: {},
      botController: true,
      started: true,
      tutorial: true,
      puzzle: null,
      tutRestrict: null,
      modal: null,
      game: createTutorialGame(),
      selectedUnitId: null,
      selectedDieId: null,
      rolling: false,
    }),

  tutorialRoll: (values) =>
    set((s) => ({
      game: setRolledValues(rollDice(s.game), values),
      rolling: false,
      selectedUnitId: null,
      selectedDieId: null,
    })),

  newGame: (players, stoneLayoutId, bots, variants) =>
    set((s) => {
      // Accept an explicit colour list, a player count, or fall back to the
      // last-used selection. createGame normalises into clockwise turn order.
      const colors = Array.isArray(players)
        ? orderPlayers(players)
        : players === undefined
          ? s.playerColors
          : playerSet(players);
      const layoutId = stoneLayoutId ?? s.stoneLayoutId;
      const base = createGame(colors, layoutId);
      const game = {
        ...base,
        ...(variants?.stonesToWin ? { stonesToWin: variants.stonesToWin } : {}),
        ...(variants?.noRitual ? { noRitual: true } : {}),
      };
      return {
        game,
        playerColors: game.players,
        playerCount: game.players.length,
        stoneLayoutId: layoutId,
        bots: bots ?? {},
        botController: true,
        selectedUnitId: null,
        selectedDieId: null,
        hoveredUnitId: null,
        undoPoint: null,
        rolling: false,
        modal: null,
        started: true,
        matchId: newMatchId(),
        tutorial: false,
        puzzle: null,
        tutRestrict: null,
      };
    }),

  setTutRestrict: (r) => set({ tutRestrict: r }),

  // No modals during the guided tutorial — Settings' Main Menu / New Game
  // would cancel the run out from under the coach (Skip is the exit).
  openModal: (modal) => set((s) => (s.tutorial ? {} : { modal })),
  closeModal: () => set({ modal: null }),
  setHealthBars: (mode) => set((s) => ({ settings: { ...s.settings, healthBars: mode } })),
  setTurnSeconds: (seconds) => set((s) => ({ settings: { ...s.settings, turnSeconds: seconds } })),
  setSfxMuted: (muted) => set((s) => ({ settings: { ...s.settings, sfxMuted: muted } })),
  setFastDice: (fast) => set((s) => ({ settings: { ...s.settings, fastDice: fast } })),
  setLowGfx: (low) => {
    try {
      localStorage.setItem('ms-lowgfx', low ? '1' : '0');
    } catch {
      /* storage unavailable — applies for this session only */
    }
    set((s) => ({ settings: { ...s.settings, lowGfx: low, gfxAuto: false } }));
  },
  autoLowGfx: () =>
    set((s) =>
      s.settings.gfxAuto && !s.settings.lowGfx ? { settings: { ...s.settings, lowGfx: true } } : s,
    ),
  setCvd: (on) => {
    try {
      localStorage.setItem(CVD_KEY, on ? '1' : '0');
    } catch {
      /* storage unavailable — applies for this session only */
    }
    applyPalette(on);
    set((s) => ({ settings: { ...s.settings, cvd: on } }));
  },
  setCameraFix: (on) => {
    try {
      localStorage.setItem('ms-camerafix', on ? '1' : '0');
    } catch {
      /* storage unavailable — applies for this session only */
    }
    set((s) => ({
      settings: { ...s.settings, cameraFix: on },
      // Engaging the lock also snaps the camera home — that's the "fix".
      camResetNonce: on ? s.camResetNonce + 1 : s.camResetNonce,
    }));
  },
  setLayout: (layout) => {
    try {
      localStorage.setItem('ms-layout', layout);
    } catch {
      /* storage unavailable — the choice still applies for this session */
    }
    set((s) => ({ settings: { ...s.settings, layout } }));
  },
  setHovered: (unitId) => set({ hoveredUnitId: unitId }),

  bumpPhysicsEpoch: () => {
    // Throttled: if even the fresh world panics instantly we must not remount
    // every frame — the dice fall back to engine values either way.
    const now = Date.now();
    if (now - lastEpochBump < 5000) return;
    lastEpochBump = now;
    console.warn('MageStone: physics world crashed — rebuilding it.');
    set((s) => ({ physicsEpoch: s.physicsEpoch + 1 }));
  },
  setSceneDown: (down) => set({ sceneDown: down }),
  setQuickStart: (open) => set({ quickStart: open }),
  setWelcomeOpen: (open) => set({ welcomeOpen: open }),
  rebuildScene: () => {
    // Throttled so a context that keeps dying can't remount in a tight loop.
    const now = Date.now();
    if (now - lastSceneRebuild < 3000) return;
    lastSceneRebuild = now;
    console.warn('MageStone: the 3D view lost its graphics context — rebuilding it.');
    set((s) => ({ sceneEpoch: s.sceneEpoch + 1 }));
  },

  showCombatRoll: (info) =>
    set((s) => ({
      combatRoll: info ? { ...info, nonce: s.combatNonce + 1 } : null,
      // the intro banner hands over to the numbers (or clears with them)
      combatIntro: info ? s.combatIntro : null,
    })),

  roll: () => {
    // The movement allowance needs no roll — rounds open ready to play.
    if (isBudget(get().game)) return;
    set((s) => {
      if (outOfTurn(s) || !tutAllows(rx(s), 'roll')) return {};
      return {
        game: rollDice(s.game),
        selectedUnitId: null,
        selectedDieId: null,
        rolling: true,
        rollNonce: s.rollNonce + 1,
        combatIntro: null,
        combatRoll: null,
      };
    });
    // Last-resort watchdog, deliberately OUTSIDE the render loop: the 3D dice
    // normally report the physical faces, and Dice.tsx has its own in-frame
    // settle timeout — but if the frame loop itself dies (tab throttled, WebGL
    // context lost), `rolling` would wedge forever and freeze bot games. The
    // engine already rolled real values, so after 10s we simply accept them.
    const armed = get();
    if (!armed.rolling) return;
    const nonce = armed.rollNonce;
    // With the 3D view down there's nothing to wait for — resolve almost at
    // once; otherwise give the physical dice a generous 10s.
    const grace = armed.sceneDown ? 400 : 10000;
    window.setTimeout(() => {
      const s = get();
      if (s.rolling && s.rollNonce === nonce) {
        if (!s.sceneDown) console.warn('MageStone: dice watchdog cleared a stuck roll');
        // one shared pool of five — report all of them
        s.reportDiceValues(s.game.dice.map((x) => x.value));
      }
    }, grace);
  },

  reportDiceValues: (values) =>
    set((s) => (outOfTurn(s) ? {} : { game: setRolledValues(s.game, values), rolling: false })),

  selectUnit: (unitId) =>
    set((s) => {
      if (unitId === null) return { selectedUnitId: null, boltMode: false };
      if (outOfTurn(s)) return {};
      const unit = unitById(s.game, unitId);
      if (!unit || unit.owner !== s.game.current) return {};
      // Tutorial guardrail: only the unit(s) the live task teaches with.
      const lim = rx(s);
      if (lim?.units && !lim.units.includes(unitId)) return {};
      const die = s.game.dice.find((d) => d.id === s.selectedDieId);
      let dieId = die && canDieMoveUnit(die, unit, s.game) ? s.selectedDieId : null;
      // Unit-first flow: clicking a unit with no (matching) die selected
      // auto-assigns the HIGHEST free die of its kind — so the first warrior
      // gets the best warrior roll, the next the second best, and so on. A
      // manually clicked die still wins (kept above); this only fills the gap.
      if (!dieId && s.game.turnPhase === 'act' && !isBudget(s.game)) {
        const best = s.game.dice
          .filter((d) => canDieMoveUnit(d, unit, s.game))
          .sort((a, b) => b.value - a.value)[0];
        dieId = best?.id ?? null;
      }
      // switching units always leaves bolt-targeting mode
      return { selectedUnitId: unitId, selectedDieId: dieId, boltMode: false };
    }),

  selectDie: (dieId) =>
    set((s) => {
      if (dieId === null) return { selectedDieId: null };
      const die = s.game.dice.find((d) => d.id === dieId);
      // Only dice YOU have not spent yet (an opponent using the same die is
      // fine — the pool is shared), and only ones the activation's same-colour
      // lock still allows.
      if (!die || !canCommitDie(s.game, die)) return {};
      return { selectedDieId: dieId };
    }),

  moveTo: (dest) =>
    set((s) => {
      const { selectedUnitId, selectedDieId } = s;
      if (!selectedUnitId || outOfTurn(s)) return {};
      // Under the movement allowance there is no die to pick: the walk itself
      // is what gets spent.
      if (!selectedDieId && !isBudget(s.game)) return {};
      // Tutorial guardrail: only the square(s) the live task points at.
      const lim = rx(s);
      if (lim?.dests && !lim.dests.some((c) => sameCell(c, dest))) return {};
      const game = moveUnit(s.game, selectedUnitId, selectedDieId ?? '', dest);
      if (game === s.game) return {};
      // Keep the unit selected (it may still act); drop the spent die.
      return { game, selectedDieId: null };
    }),

  endActivation: () =>
    set((s) =>
      outOfTurn(s) || !tutAllows(rx(s), 'endTurn')
        ? {}
        : {
            game: endActivation(s.game),
            selectedUnitId: null,
            selectedDieId: null,
            boltMode: false,
            undoPoint: null,
          },
    ),

  undoActivation: () =>
    set((s) => {
      if (!s.undoPoint || outOfTurn(s) || !tutAllows(rx(s), 'undo')) return {};
      return {
        game: s.undoPoint,
        undoPoint: null,
        selectedUnitId: null,
        selectedDieId: null,
        boltMode: false,
      };
    }),

  attack: (targetId, attackerIds, rng) =>
    set((s) => {
      const { game, selectedUnitId } = s;
      if (!selectedUnitId || outOfTurn(s)) return {};
      const ids =
        attackerIds && attackerIds.length > 0
          ? attackerIds
          : plannedAttackers(game, selectedUnitId, targetId);
      if (ids.length === 0) return {};
      // Tutorial guardrail: only the taught attack (target + coordination size).
      const r = rx(s);
      if (
        r &&
        (!tutAllows(r, 'attack') ||
          (r.targets && !r.targets.includes(targetId)) ||
          (r.minAttackers !== undefined && ids.length < r.minAttackers))
      )
        return {};
      // Announce the matchup the moment the attack is declared — who, whom,
      // and which dice — so the fight is readable before anything lands.
      const lead = unitById(game, ids[0]);
      const target = unitById(game, targetId);
      let intro: CombatIntro | null = null;
      if (lead && target) {
        const isMage = lead.kind === 'mage';
        intro = {
          attacker: lead.owner,
          attackerKind: lead.kind,
          count: ids.length,
          defender: target.owner,
          defenderKind: target.kind,
          attackFaces: isMage ? `d${magePowerDie(lead.activated)}` : `${ids.length}d6`,
          defenseFaces: target.kind === 'mage' ? `d${magePowerDie(target.activated)}` : 'd6',
        };
      }
      // Tutorial rig: a task's staged fight rolls its scripted dice when the
      // player triggers it through the UI (script callers pass rng directly).
      let rngUsed = rng;
      if (!rngUsed && r?.rig) {
        const seq = r.rig;
        let i = 0;
        rngUsed = () => seq[Math.min(i++, seq.length - 1)];
      }
      const game2 = resolveAttack(game, ids, targetId, rngUsed);
      if (game2 === game) return {};
      const out: Partial<UIState> = {
        game: game2,
        selectedUnitId: null,
        selectedDieId: null,
        combatNonce: s.combatNonce + 1,
        combatIntro: intro,
      };
      // Snapshot the defeated unit from the PRE-attack state (it's gone in game2)
      // so the 3D layer can animate its collapse where it stood.
      const fallenId = game2.lastCombat?.defeatedId;
      if (fallenId) {
        const u = unitById(game, fallenId);
        if (u) {
          out.lastDeath = { id: u.id, kind: u.kind, owner: u.owner, cell: u.cell };
          out.deathNonce = s.deathNonce + 1;
        }
      }
      return out;
    }),

  setBoltMode: (on) => set((s) => (on && !tutAllows(rx(s), 'bolt') ? {} : { boltMode: on })),

  castBolt: (targetId, rng) => {
    const s = get();
    const mageId = s.selectedUnitId;
    if (!mageId || outOfTurn(s)) return;
    // Tutorial guardrail: only the taught bolt at the taught target.
    if (!tutAllows(rx(s), 'bolt')) return;
    const lim = rx(s);
    if (lim?.targets && !lim.targets.includes(targetId)) return;
    const game = s.game;
    const mage = unitById(game, mageId);
    const target = unitById(game, targetId);
    if (!mage || !target) return;
    const faces = magePowerDie(mage.activated);
    const game2 = resolveBolt(game, mageId, targetId, rng);
    if (game2 === game) return;
    // Only a Mage rolls to block, and then its duel plays out on the combat dice
    // like any fight. (A slain Mage respawns under the same id, so read the
    // outcome, not whether the unit still exists.)
    const duel = target.kind === 'mage' ? game2.lastCombat : null;
    const repelled = duel?.outcome === 'lose';
    const out: Partial<UIState> = {
      game: game2,
      boltMode: false,
      selectedUnitId: null,
      selectedDieId: null,
      combatNonce: s.combatNonce + 1,
      combatIntro: {
        kind: 'bolt',
        attacker: mage.owner,
        attackerKind: 'mage',
        count: 1,
        defender: target.owner,
        defenderKind: target.kind,
        attackFaces: `d${faces}`,
        defenseFaces: target.kind === 'mage' ? `d${magePowerDie(target.activated)}` : '—',
      },
    };
    if (!repelled) {
      out.lastDeath = { id: target.id, kind: target.kind, owner: target.owner, cell: target.cell };
      out.deathNonce = s.deathNonce + 1;
    }
    set(out);
    // Unopposed bolts have no dice to sweep the banner away — clear it after a beat.
    if (!duel) {
      window.setTimeout(() => {
        if (get().combatIntro?.kind === 'bolt') set({ combatIntro: null });
      }, 4200);
    }
  },

  castNova: (rng) => {
    const s = get();
    const mageId = s.selectedUnitId;
    if (!mageId || outOfTurn(s) || !tutAllows(rx(s), 'nova')) return;
    const game = s.game;
    const mage = unitById(game, mageId);
    if (!mage) return;
    const victims = novaVictims(game, mageId);
    const game2 = resolveNova(game, mageId, rng);
    if (game2 === game) return;
    set({
      game: game2,
      boltMode: false,
      selectedUnitId: null,
      selectedDieId: null,
      combatIntro: {
        kind: 'nova',
        attacker: mage.owner,
        attackerKind: 'mage',
        count: victims.length,
        defender: mage.owner,
        defenderKind: 'mage',
        attackFaces: '',
        defenseFaces: '',
      },
    });
    // Stagger the collapse animations — the death layer takes one event per
    // nonce, and a Nova fells several units at once.
    victims.forEach((v, i) => {
      window.setTimeout(() => {
        set((st) => ({
          lastDeath: { id: v.id, kind: v.kind, owner: v.owner, cell: v.cell },
          deathNonce: st.deathNonce + 1,
        }));
      }, i * 120);
    });
    window.setTimeout(() => {
      if (get().combatIntro?.kind === 'nova') set({ combatIntro: null });
    }, 4200);
  },

  collectStones: () =>
    set((s) => {
      if (!s.selectedUnitId || outOfTurn(s) || !tutAllows(rx(s), 'collect')) return {};
      const game = collect(s.game, s.selectedUnitId);
      return game === s.game ? {} : { game };
    }),

  activateStones: () =>
    set((s) => {
      if (!s.selectedUnitId || outOfTurn(s) || !tutAllows(rx(s), 'activate')) return {};
      const game = activate(s.game, s.selectedUnitId);
      return game === s.game ? {} : { game };
    }),

  doResurrect: () =>
    set((s) => {
      if (!s.selectedUnitId || outOfTurn(s) || !tutAllows(rx(s), 'resurrect')) return {};
      const game = resurrect(s.game, s.selectedUnitId);
      return game === s.game ? {} : { game, selectedUnitId: null };
    }),

  doRitual: () =>
    set((s) => {
      if (!s.selectedUnitId || outOfTurn(s) || !tutAllows(rx(s), 'ritual')) return {};
      const game = beginRitual(s.game, s.selectedUnitId);
      return game === s.game ? {} : { game };
    }),
}));

/**
 * Keep `undoPoint` — the board as the current activation began — up to date.
 *
 * Done here rather than inside each action because every play routes through
 * `game`, and the state to return to is simply the one BEFORE the first move
 * of the go was committed — so Undo hands back the whole go, not one step. A resolved fight closes the door: undoing it
 * would let a player re-roll a bad result, so any dice roll or defeat clears the
 * snapshot for the rest of the activation.
 */
const totalKills = (g: GameState) =>
  g.players.reduce((n, p) => n + (g.kills[p] ?? 0), 0);

useGame.subscribe((s, prev) => {
  const g = s.game;
  const p = prev.game;
  if (g === p) return; // not a game change (and stops this from re-entering)
  const fought =
    (g.lastCombat !== p.lastCombat && g.lastCombat !== null) ||
    totalKills(g) !== totalKills(p);
  if (fought) {
    if (s.undoPoint) useGame.setState({ undoPoint: null });
    return;
  }
  if (p.activationDice.length === 0 && g.activationDice.length > 0) {
    useGame.setState({ undoPoint: p });
  } else if (g.activationDice.length === 0 && s.undoPoint) {
    useGame.setState({ undoPoint: null });
  }
});

// View offset: rotate the board so YOUR home edge faces the camera (visual
// seat 2, the bottom) — like sitting at a chessboard. Online that is always
// this client's colour; against bots it is the one human. In hot-seat (two or
// more humans) the first human's side faces the camera, unless the camera
// lock is on, which turns the board to each human as their go begins (bots
// never move the view). The tutorial keeps the default view: its coach notes
// are laid out around that board.
useGame.subscribe((s) => {
  let next = s.viewOffset;
  const faceSeat = (c: PlayerColor) => (2 - (s.game.seats[c] ?? 2) + 4) % 4;
  const humans = s.game.players.filter((p) => !s.bots[p]);
  if (s.tutorial) next = 0;
  else if (s.online && s.myColor) next = faceSeat(s.myColor);
  else if (humans.length === 0) next = 0;
  else if (humans.length === 1 || !s.settings.cameraFix) next = faceSeat(humans[0]);
  else if (!s.bots[s.game.current]) next = faceSeat(s.game.current);
  if (next !== s.viewOffset) useGame.setState({ viewOffset: next });
});

// ---- Derived helpers used by the 3D view (pure; computed in components) ----

export function moveDestinations(
  game: GameState,
  unitId: string | null,
  dieId: string | null,
  restrict?: TutRestrict | null,
): Cell[] {
  if (game.turnPhase !== 'act' || !unitId) return [];
  const unit = unitById(game, unitId);
  if (!unit) return [];
  let all: Cell[];
  if (isBudget(game)) {
    // Movement allowance: this unit may walk as far as the round has squares
    // left, provided it hasn't gone yet and an activation is spare.
    if (unit.owner !== game.current) return [];
    if (game.unitsMovedThisTurn.includes(unit.id) || game.unitsActedThisTurn.includes(unit.id)) return [];
    if (slotsLeft(game, game.current) <= 0) return [];
    all = legalMoves(game, unit, movesLeft(game, game.current));
  } else {
    const die = game.dice.find((d) => d.id === dieId);
    if (!die || !canDieMoveUnit(die, unit, game)) return [];
    all = legalMoves(game, unit, die.value);
  }
  // Tutorial guardrail: only the taught square(s) glow.
  return restrict?.dests ? all.filter((m) => restrict.dests!.some((c) => sameCell(c, m))) : all;
}

export function attackTargetIds(
  game: GameState,
  unitId: string | null,
  restrict?: TutRestrict | null,
): Set<string> {
  if (game.turnPhase !== 'act' || !unitId) return new Set();
  if (restrict && !tutAllows(restrict, 'attack')) return new Set();
  let targets = attackTargets(game, unitId);
  if (restrict?.targets) targets = targets.filter((u) => restrict.targets!.includes(u.id));
  return new Set(targets.map((u) => u.id));
}

/** Enemies the selected Mage could BOLT (used while bolt-targeting). */
export function boltTargetIds(
  game: GameState,
  unitId: string | null,
  restrict?: TutRestrict | null,
): Set<string> {
  if (game.turnPhase !== 'act' || !unitId) return new Set();
  if (restrict && !tutAllows(restrict, 'bolt')) return new Set();
  let targets = boltTargets(game, unitId);
  if (restrict?.targets) targets = targets.filter((u) => restrict.targets!.includes(u.id));
  return new Set(targets.map((u) => u.id));
}

/** One selectable attack for the action bar: how many attackers coordinate, who
 *  they are, the enemy targeted, and the win odds. */
export interface AttackOption {
  label: string;
  count: number;
  attackerIds: string[];
  targetId: string;
  odds: number;
}

/**
 * Attack buttons to show on the action bar for the selected unit, so a player
 * can attack from the HUD instead of clicking the enemy on the 3D board. Targets
 * the best adjacent enemy (highest win odds, then most valuable kind) and offers
 * Single / Double / Triple for a Warrior (as coordinating Warriors + free dice
 * allow) or a lone Attack for a Mage (with its power die — Mages can't coordinate).
 */
export function attackOptions(
  game: GameState,
  unitId: string | null,
  restrict?: TutRestrict | null,
): AttackOption[] {
  if (game.turnPhase !== 'act' || !unitId) return [];
  if (restrict && !tutAllows(restrict, 'attack')) return [];
  const unit = unitById(game, unitId);
  if (!unit || unit.kind === 'priest') return [];
  let targets = attackTargets(game, unitId);
  if (restrict?.targets) targets = targets.filter((u) => restrict.targets!.includes(u.id));
  if (targets.length === 0) return [];
  // Pick the single best target: highest win odds at full coordination, breaking
  // ties toward the more valuable enemy (mage > priest > warrior).
  const kindRank = { mage: 3, priest: 2, warrior: 1 } as const;
  let best = targets[0];
  let bestScore = -Infinity;
  for (const t of targets) {
    const planned = plannedAttackers(game, unitId, t.id);
    const score = combatOdds(game, planned, t.id).win * 10 + kindRank[t.kind];
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  if (unit.kind === 'mage') {
    return [
      { label: 'Attack', count: 1, attackerIds: [unitId], targetId: best.id, odds: combatOdds(game, [unitId], best.id).win },
    ];
  }
  const planned = plannedAttackers(game, unitId, best.id);
  const labels = ['Single Attack', 'Double Attack', 'Triple Attack'];
  const opts: AttackOption[] = [];
  // Tutorial guardrail: only the taught coordination size(s) are offered.
  const minN = restrict?.minAttackers ?? 1;
  for (let n = minN; n <= Math.min(3, planned.length); n++) {
    const attackerIds = planned.slice(0, n);
    opts.push({
      label: labels[n - 1],
      count: n,
      attackerIds,
      targetId: best.id,
      odds: combatOdds(game, attackerIds, best.id).win,
    });
  }
  return opts;
}

export function unitActions(game: GameState, unitId: string | null, restrict?: TutRestrict | null) {
  if (!unitId) return { collect: false, activate: false, resurrect: false, ritual: false };
  return {
    collect: canCollect(game, unitId) && tutAllows(restrict, 'collect'),
    activate: canActivate(game, unitId) && tutAllows(restrict, 'activate'),
    resurrect: canResurrect(game, unitId) && tutAllows(restrict, 'resurrect'),
    ritual: canRitual(game, unitId) && tutAllows(restrict, 'ritual'),
  };
}

// Dev-only: expose the store so previews/tests can drive turns headlessly.
if (import.meta.env.DEV) {
  (window as unknown as { __game?: typeof useGame }).__game = useGame;
  // Raw engine hooks for the headless bot-balance arena (no store, no physics).
  (window as unknown as { __engine?: object }).__engine = {
    createGame,
    rollDice,
    moveUnit,
    plannedAttackers,
    resolveAttack,
    collect,
    activate,
    resurrect,
    beginRitual,
    resolveBolt,
    resolveNova,
    endActivation,
  };
}
