import type { CSSProperties } from 'react';
import { COLORS } from '../three/coords';
import { usePlayerLabel } from './playerNames';
import { useLastGo, useShowLastGo } from './lastGo';

/** "Green's last go" — what the previous player just did, in plain words. */
export function LastGoCard() {
  const last = useLastGo((s) => s.last);
  const dismiss = useLastGo((s) => s.dismiss);
  const show = useShowLastGo();
  const label = usePlayerLabel();
  if (!show || !last) return null;
  const lines = last.lines.slice(0, 6);
  const more = last.lines.length - lines.length;
  return (
    <div className="last-go" style={{ '--pc': COLORS[last.player] } as CSSProperties}>
      <div className="last-go-head">
        <span className="last-go-name">{label(last.player)}</span>
        <span>’s last go</span>
        <button type="button" className="last-go-x" onClick={dismiss} aria-label="Hide">
          ×
        </button>
      </div>
      <ul>
        {lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
        {more > 0 && <li className="muted">…and {more} more</li>}
      </ul>
      {last.moves.length > 0 && <div className="last-go-foot">Trails on the board show the moves</div>}
    </div>
  );
}
