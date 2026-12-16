import { useState } from 'react';
import { useGame } from '../store';
import { PUZZLES, puzzleById } from '../game/puzzles';

/** The daily puzzle's brief, and the verdict when Red's go is over. */
export function PuzzlePanel() {
  const id = useGame((s) => s.puzzle);
  const game = useGame((s) => s.game);
  const startPuzzle = useGame((s) => s.startPuzzle);
  const [hintFor, setHintFor] = useState<string | null>(null);
  const p = id ? puzzleById(id) : undefined;
  if (!p) return null;
  const solved = game.winner === 'red';
  const failed = !solved && (game.current !== 'red' || !!game.winner);
  const next = PUZZLES[(PUZZLES.findIndex((q) => q.id === p.id) + 1) % PUZZLES.length];
  const showHint = hintFor === p.id;
  return (
    <div className={`puzzle-panel${solved ? ' solved' : failed ? ' failed' : ''}`}>
      <div className="puzzle-eyebrow">Daily Puzzle · win in one go</div>
      <div className="puzzle-title">{p.title}</div>
      {solved ? (
        <div className="puzzle-verdict">Solved! Well played.</div>
      ) : failed ? (
        <div className="puzzle-verdict">Not this time: Red's go is over without a win.</div>
      ) : (
        <div className="puzzle-goal">{p.goal}</div>
      )}
      {!solved && showHint && <div className="puzzle-hint">{p.hint}</div>}
      <div className="puzzle-actions">
        {!solved && !showHint && (
          <button type="button" className="ghost" onClick={() => setHintFor(p.id)}>
            Hint
          </button>
        )}
        <button type="button" className={failed ? 'primary' : 'ghost'} onClick={() => startPuzzle(p.id)}>
          {failed ? 'Try again' : 'Reset'}
        </button>
        {solved && (
          <button type="button" className="primary" onClick={() => startPuzzle(next.id)}>
            Another puzzle
          </button>
        )}
      </div>
    </div>
  );
}
