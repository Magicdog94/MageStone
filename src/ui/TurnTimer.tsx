import { useEffect, useState } from 'react';
import { useGame } from '../store';

/**
 * Per-turn countdown. The parent remounts this (via `key`) on each new turn or
 * limit change, so a single interval per mount drives the countdown; it pauses
 * while a modal is open and auto-ends the turn at zero.
 */
export function TurnTimer({ width }: { width?: number }) {
  const winner = useGame((s) => s.game.winner);
  const turnSeconds = useGame((s) => s.settings.turnSeconds);
  const modal = useGame((s) => s.modal);
  const tutorial = useGame((s) => s.tutorial || !!s.puzzle);
  const quickStart = useGame((s) => s.quickStart || s.welcomeOpen);
  const endActivation = useGame((s) => s.endActivation);

  const [remaining, setRemaining] = useState<number | null>(turnSeconds);

  // One interval for the life of this mount (deps exclude `remaining`, so it is
  // never re-created mid-countdown). Pauses while a modal or the Quick Start is
  // open. The guided Tutorial has no clock — the learner reads at their own pace.
  useEffect(() => {
    if (turnSeconds == null || winner || modal || tutorial || quickStart) return;
    const id = setInterval(() => {
      setRemaining((r) => (r == null ? r : Math.max(0, r - 1)));
    }, 1000);
    return () => clearInterval(id);
  }, [turnSeconds, winner, modal, tutorial, quickStart]);

  // Auto-end the turn once it reaches zero (changes turn → parent remounts us).
  useEffect(() => {
    if (remaining === 0 && turnSeconds != null && !winner && !modal && !tutorial && !quickStart) endActivation();
  }, [remaining, turnSeconds, winner, modal, tutorial, quickStart, endActivation]);

  if (turnSeconds == null || remaining == null || tutorial) return null;

  const low = remaining <= 5;
  const pct = Math.max(0, Math.min(1, remaining / turnSeconds));

  return (
    <div
      className={`turn-timer-top${low ? ' low' : ''}`}
      style={width ? { width } : undefined}
      role="timer"
      aria-label={`${remaining} seconds left this turn`}
      title="Time left this turn"
    >
      <span className="turn-timer-fill" style={{ width: `${pct * 100}%` }} />
    </div>
  );
}
