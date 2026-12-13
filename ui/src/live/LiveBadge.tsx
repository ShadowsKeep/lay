/** SVG badge for a node box on the System canvas: invocation rate, errors, or "0×" for silent. */
import type { NodeBadge } from './decorate';
import './live.css';

const CHAR = 6.2; // same advance as the canvas' 10.5px labels

export function badgeText(badge: NodeBadge): string {
  return badge.errors > 0 ? `${badge.text} ✗${badge.errors}` : badge.text;
}

/** Sits on the bottom-right edge of a node of size w x h (the top-right corner belongs to issue markers). */
export function LiveNodeBadge({ badge, w, h }: { badge: NodeBadge; w: number; h: number }) {
  const text = badgeText(badge);
  const width = Math.max(18, Math.ceil(text.length * CHAR) + 8);
  return (
    <g class={`live-badge live-badge-${badge.state}`} transform={`translate(${Math.max(0, w - width - 4)},${h - 5})`}>
      <title>{badge.title}</title>
      <rect width={width} height={12} rx={6} />
      <text x={width / 2} y={9} text-anchor="middle">
        {text}
      </text>
    </g>
  );
}
