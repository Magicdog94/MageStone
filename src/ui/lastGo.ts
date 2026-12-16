import { create } from 'zustand';
import type { GameState } from '../game/types';
import { summariseGo, type LastGo } from './lastGoSummary';
export type { GoMove, LastGo } from './lastGoSummary';
import { useGame } from '../store';

// ---- "What just happened" --------------------------------------------------
// Keeps a summary of the most recent go that ended: which units moved where
// (drawn as trails on the board) and what they did (listed in a small card),
// so a player who looked away, or just watched a bot play fast, can catch up.

interface LastGoState {
  last: LastGo | null;
  /** Hidden by the player until the next go ends. */
  dismissed: boolean;
  dismiss: () => void;
}

export const useLastGo = create<LastGoState>((set) => ({
  last: null,
  dismissed: false,
  dismiss: () => set({ dismissed: true }),
}));

// The board as the go now being played began.
let goStart: GameState | null = null;

useGame.subscribe((s, prev) => {
  const g = s.game;
  const p = prev.game;
  if (g === p) return;
  // A new game, a resumed one or the tutorial: start afresh.
  if (!goStart || g.log.length < p.log.length || s.matchId !== prev.matchId || s.tutorial) {
    goStart = g;
    if (useLastGo.getState().last) useLastGo.setState({ last: null, dismissed: false });
    return;
  }
  if (g.current !== p.current) {
    useLastGo.setState({ last: summariseGo(goStart, g, p.current), dismissed: false });
    goStart = g;
  }
});

/** True while the summary of the previous go is still worth showing: the
 *  player now on turn has not moved or acted yet. */
export function useShowLastGo(): boolean {
  const last = useLastGo((s) => s.last);
  const dismissed = useLastGo((s) => s.dismissed);
  const fresh = useGame(
    (s) =>
      !s.game.winner &&
      s.game.unitsMovedThisTurn.length === 0 &&
      s.game.unitsActedThisTurn.length === 0 &&
      !s.tutorial,
  );
  return !!last && !dismissed && fresh;
}

