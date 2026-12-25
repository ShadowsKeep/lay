/** Runtime numbers for a selected link (or drawn edge), a live-only link, or a node. */
import type { LiveStats, Observation } from '../../../src/live/types';
import type { SystemModel } from '../../../src/system/types';
import type { LiveState } from './controller';
import { coverageText, createDecorator, isIntendedLink, linkSamples, statusBars, type LinkLike, type LinkLiveState } from './decorate';
import { formatAgo, formatCount, formatDuration, formatRate, formatSpan, localTimes, windowMs } from './format';
import { ObservationRow } from './LiveFeed';
import { RESULT_TEXT } from './LiveTestPanel';
import './live.css';

export type LiveData = Pick<LiveState, 'overlay' | 'report' | 'recent' | 'now'>;

export interface LiveLinkDetailProps {
  /** One link, or every link of a drawn edge. Live-only links use their LiveOnlyLink id. */
  linkIds: readonly string[];
  live: LiveData;
  /** For names and to recognise lay.ts (map) links: pass the model that was drawn. */
  model?: SystemModel;
  onPickNode?: (id: string) => void;
}

const STATE_TEXT: Record<LinkLiveState, string> = {
  observed: 'observed',
  error: 'failing',
  silent: 'silent',
  unknown: 'not observable',
  'live-only': 'live only',
};

function nodeName(id: string, model: SystemModel | undefined, live: LiveData): string {
  return model?.nodes.find((n) => n.id === id)?.name ?? live.overlay?.liveNodes.find((n) => n.id === id)?.name ?? id;
}

function Stats({ stats, span, now }: { stats: LiveStats; span: number; now: number }) {
  const total = stats.count + (stats.connects ?? 0);
  const rows: Array<[string, string]> = [['Calls', `${formatCount(stats.count)}${stats.count ? ` (${formatRate(stats.count, span)})` : ''}`]];
  rows.push(['Errors', stats.errors ? `${formatCount(stats.errors)} (${((100 * stats.errors) / Math.max(1, total)).toFixed(1)}%)` : '0']);
  if (stats.connects) rows.push(['Connections', `${formatCount(stats.connects)} (not calls)`]);
  if (stats.p50Ms !== undefined) rows.push(['p50', `≤ ${formatDuration(stats.p50Ms)}`]);
  if (stats.p95Ms !== undefined) rows.push(['p95', `≤ ${formatDuration(stats.p95Ms)}`]);
  if (stats.maxMs !== undefined) rows.push(['Slowest', formatDuration(stats.maxMs)]);
  if (stats.firstSeen) rows.push(['First seen', formatAgo(stats.firstSeen, now)]);
  if (stats.lastSeen) rows.push(['Last seen', formatAgo(stats.lastSeen, now)]);
  if (stats.sources?.length) rows.push(['Seen by', stats.sources.join(', ')]);
  if (stats.services?.length) rows.push(['Reported by', stats.services.join(', ')]);
  const bars = statusBars(stats.statuses);
  return (
    <>
      <table class="live-stats">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th>{k}</th>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {bars.length ? (
        <div class="live-hist" aria-label="How the calls ended">
          {bars.map((b) => (
            <div key={b.status} class="live-hist-row">
              <span class="live-hist-k">{b.status}</span>
              <span class="live-hist-track">
                <span class={`live-hist-bar live-bar-${b.tone}`} style={{ width: `${Math.max(2, Math.round(b.fraction * 100))}%` }} />
              </span>
              <span class="live-hist-n">{formatCount(b.count)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

function Samples({ samples, traffic }: { samples: Observation[]; traffic: boolean }) {
  if (!samples.length) {
    if (!traffic) return null;
    return <div class="live-dim live-note">No recent calls to show: lay can only tell by a trace id which ones went over this link.</div>;
  }
  return (
    <div class="live-samples" role="list">
      <div class="live-sub">Recent calls</div>
      {samples.map((o, i) => (
        <ObservationRow key={i} o={o} />
      ))}
    </div>
  );
}

export function LiveLinkDetail({ linkIds, live, model, onPickNode }: LiveLinkDetailProps) {
  const overlay = live.overlay;
  if (!overlay) return <div class="live-detail live-dim">No live traffic yet.</div>;
  const span = windowMs(overlay.window);
  const decorator = createDecorator({ overlay, report: live.report, now: live.now });
  const assertions = (live.report?.files ?? []).flatMap((f) => f.assertions);

  return (
    <div class="live-detail">
      <div class="live-sub">Live traffic, last {formatSpan(span)}</div>
      {linkIds.map((id) => {
        const extra = overlay.liveOnly.find((l) => l.id === id);
        const known = model?.links.find((l) => l.id === id);
        const link: LinkLike = extra ? { id, kind: extra.kind, pack: 'live' } : (known ?? { id, kind: id.split('|')[0], pack: '' });
        const ends = extra ?? known;
        const deco = decorator.link(link);
        const stats: LiveStats | undefined = extra?.stats ?? overlay.links[id];
        const basis = overlay.links[id]?.basis ?? deco?.basis;
        const note = overlay.links[id]?.note;
        const test = assertions.find((a) => a.linkId === id);
        const samples = linkSamples(overlay, [id], live.recent);
        // lay.ts links are judged by their live assertion, not by collector coverage.
        const intended = isIntendedLink(link);
        const unchecked = intended && !test;
        return (
          <section key={id} class="live-link">
            <div class="live-link-h">
              {ends ? (
                <>
                  <button class="live-ref" disabled={!onPickNode} onClick={() => onPickNode?.(ends.from)}>
                    {nodeName(ends.from, model, live)}
                  </button>
                  <span class="live-dim">→ {link.kind} →</span>
                  <button class="live-ref" disabled={!onPickNode} onClick={() => onPickNode?.(ends.to)}>
                    {nodeName(ends.to, model, live)}
                  </button>
                </>
              ) : (
                <code>{id}</code>
              )}
              {deco && !unchecked ? <span class={`live-chip live-chip-${deco.state}`}>{STATE_TEXT[deco.state]}</span> : null}
              {basis && basis !== 'direct' ? <span class="live-chip">{basis === 'derived' ? 'worked out' : 'shared'}</span> : null}
            </div>
            {extra ? <div class="live-note">This happened, and no code lay scanned explains it.</div> : null}
            {note ? <div class="live-note">{note}</div> : null}
            {basis === 'shared' && !note ? <div class="live-note">Seen between these two, but one of several links could have made it.</div> : null}
            {unchecked ? (
              <div class="live-note live-dim">
                Not checked against traffic: add <code>live: true</code> to this link in lay.ts.
              </div>
            ) : null}
            {stats ? <Stats stats={stats} span={span} now={live.now} /> : deco?.label && deco.state !== 'unknown' ? <div class="live-note">{deco.label}</div> : null}
            {test ? (
              <div class={`live-note live-result-${test.status}`}>
                Live test {RESULT_TEXT[test.status]}: {localTimes(test.message)}
              </div>
            ) : null}
            {extra || (intended && !overlay.coverage.links[id]) ? null : <div class="live-dim live-note">Coverage: {coverageText(overlay.coverage.links[id])}</div>}
            <Samples samples={samples} traffic={!!stats && stats.count + (stats.connects ?? 0) > 0} />
          </section>
        );
      })}
    </div>
  );
}

/** Invocations of one node plus what could be observed about it. Renders nothing when there is nothing to say. */
export function LiveNodeDetail({ nodeId, live }: { nodeId: string; live: LiveData }) {
  const overlay = live.overlay;
  if (!overlay) return null;
  const stats = overlay.nodes[nodeId];
  const coverage = overlay.coverage.nodes[nodeId];
  const isLive = overlay.liveNodes.some((n) => n.id === nodeId);
  if (!stats && !coverage && !isLive) return null;
  const span = windowMs(overlay.window);
  return (
    <div class="live-detail">
      <div class="live-sub">Live traffic, last {formatSpan(span)}</div>
      {isLive ? <div class="live-note">Seen in traffic only: lay did not find this in the code.</div> : null}
      {stats ? (
        <Stats stats={{ ...stats, count: stats.invocations }} span={span} now={live.now} />
      ) : isLive ? null : (
        <div class="live-dim live-note">No calls or runs seen here.</div>
      )}
      {coverage ? (
        <table class="live-stats">
          <tbody>
            {(
              [
                ['inbound', 'Calls to it'],
                ['outbound', 'Calls from it'],
                ['runs', 'Runs'],
              ] as const
            ).map(([k, text]) => (
              <tr key={k}>
                <th>{text}</th>
                <td>{coverageText(coverage[k])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
