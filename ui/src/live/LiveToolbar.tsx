/** Window picker, live / paused toggle, stream status and source dots. */
import type { SourceStatus } from '../../../src/live/types';
import { WINDOW_KEYS } from './api';
import type { LiveStatus } from './controller';
import { formatAgo, formatClock, formatCount } from './format';
import type { LiveHandle } from './useLive';
import './live.css';

export interface LiveToolbarProps {
  live: LiveHandle;
  /** Overlay switch: pass both to show the "live traffic" checkbox (and feed `useLive({ enabled })`). */
  overlayOn?: boolean;
  onOverlayOn?: (on: boolean) => void;
}

const STATUS_TEXT: Record<LiveStatus, string> = {
  off: 'Off',
  connecting: 'Connecting…',
  live: 'Live',
  polling: 'Asks every few seconds',
  reconnecting: 'Reconnecting…',
  paused: 'Paused',
  unavailable: 'Not served',
};

export function sourceTitle(s: SourceStatus, now: number): string {
  const lines = [`${s.name}: ${s.state}${s.detail ? ` (${s.detail})` : ''}`];
  lines.push(
    `${formatCount(s.accepted)} taken, ${formatCount(s.rejected)} refused${s.dropped ? `, ${formatCount(s.dropped)} dropped` : ''}`,
  );
  if (s.lastEventAt) lines.push(`The last one came ${formatAgo(s.lastEventAt, now)}`);
  return lines.join('\n');
}

export function LiveToolbar({ live, overlayOn, onOverlayOn }: LiveToolbarProps) {
  const off = overlayOn === false;
  const reporters = live.sources?.reporters ?? [];
  const totals = live.overlay?.totals;
  return (
    <div class="live-toolbar" role="toolbar" aria-label="Live traffic">
      {onOverlayOn ? (
        <label class="live-switch">
          <input type="checkbox" checked={!off} onChange={(e) => onOverlayOn((e.target as HTMLInputElement).checked)} />
          Live traffic
        </label>
      ) : null}
      {off ? null : (
        <>
          <span class="live-seg" role="group" aria-label="How far back">
            {WINDOW_KEYS.map((w) => (
              <button key={w} class={`live-seg-b${live.window === w ? ' live-on' : ''}`} aria-pressed={live.window === w} onClick={() => live.setWindow(w)}>
                {w}
              </button>
            ))}
          </span>
          <button class="btn btn-xs" aria-pressed={live.paused} title={live.paused ? 'Show new calls again' : 'Keep what is shown as it is'} onClick={() => live.setPaused(!live.paused)}>
            {live.paused ? 'Resume' : 'Pause'}
          </button>
          <span class={`live-status live-status-${live.status}`} role="status">
            <i class="live-dot" />
            {STATUS_TEXT[live.status]}
          </span>
          {live.sources?.sources.length ? (
            <span class="live-sources">
              {live.sources.sources.map((s) => (
                <span key={s.name} class="live-source" title={sourceTitle(s, live.now)}>
                  <i class={`live-dot live-dot-${s.state}`} />
                  {s.name}
                </span>
              ))}
            </span>
          ) : null}
          {live.sources ? (
            <span
              class="live-dim"
              title={reporters.map((r) => `${r.service} (${r.collector}, ${r.completeness}) ${formatAgo(r.lastSeen, live.now)}`).join('\n') || 'Nothing has sent traffic yet'}
            >
              {reporters.length} program{reporters.length === 1 ? '' : 's'}
            </span>
          ) : null}
          {totals ? (
            <span class="live-dim" title={`${totals.attributed} on the map, ${totals.unmatched} unmatched, ${totals.ignored} ignored`}>
              {formatCount(totals.observations)} call{totals.observations === 1 ? '' : 's'}
              {totals.unmatched ? `, ${formatCount(totals.unmatched)} unmatched` : ''}
            </span>
          ) : null}
          {live.paused && live.overlay ? <span class="live-dim">As of {formatClock(live.overlay.generatedAt)}</span> : null}
          {live.loading && !live.overlay ? <span class="live-dim">Loading…</span> : null}
          {live.error ? (
            <span class="live-error" title={live.error}>
              {live.error}
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}
