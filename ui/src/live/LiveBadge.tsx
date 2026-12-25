/** SVG badge for a node box on the System canvas: invocation rate, errors, or "0×" for silent. */
import { textWidth } from '../measure';
import type { NodeBadge } from './decorate';
import './live.css';

/** As in live.css. */
const SIZE = 10;

export function badgeText(badge: NodeBadge): string {
  return badge.errors > 0 ? `${badge.text} ✗${badge.errors}` : badge.text;
}

/** Sits on the bottom-right edge of a node of size w x h (the top-right corner belongs to issue markers). */
export function LiveNodeBadge({ badge, w, h }: { badge: NodeBadge; w: number; h: number }) {
  const text = badgeText(badge);
  const width = Math.max(18, Math.ceil(textWidth(text, SIZE)) + 10);
  return (
    <g class={`live-badge live-badge-${badge.state}`} transform={`translate(${Math.max(0, w - width - 4)},${h - 6})`}>
      <title>{badge.title}</title>
      <rect width={width} height={14} rx={7} />
      <text x={width / 2} y={10.5} text-anchor="middle">
        {text}
      </text>
    </g>
  );
}
