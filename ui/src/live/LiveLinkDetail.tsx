/** Runtime numbers for a selected link (or drawn edge), a live-only link, or a node. */
import type { LiveStats, Observation } from '../../../src/live/types';
import type { SystemModel } from '../../../src/system/types';
import type { LiveState } from './controller';
import { coverageText, createDecorator, isIntendedLink, linkSamples, statusBars, type LinkLike, type LinkLiveState } from './decorate';
import { formatAgo, formatCount, formatDuration, formatRate, formatSpan, windowMs } from './format';
import { ObservationRow } from './LiveFeed';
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
  const rows: Array<[string, string]> = [['calls', `${formatCount(stats.count)}${stats.count ? ` (${formatRate(stats.count, span)})` : ''}`]];
  rows.push(['errors', stats.errors ? `${formatCount(stats.errors)} (${((100 * stats.errors) / Math.max(1, total)).toFixed(1)}%)` : '0']);
  if (stats.connects) rows.push(['connections', `${formatCount(stats.connects)} (not calls)`]);
  if (stats.p50Ms !== undefined) rows.push(['p50', `≤ ${formatDuration(stats.p50Ms)}`]);
  if (stats.p95Ms !== undefined) rows.push(['p95', `≤ ${formatDuration(stats.p95Ms)}`]);
  if (stats.maxMs !== undefined) rows.push(['max', formatDuration(stats.maxMs)]);
  if (stats.firstSeen) rows.push(['first seen', formatAgo(stats.firstSeen, now)]);
  if (stats.lastSeen) rows.push(['last seen', formatAgo(stats.lastSeen, now)]);
  if (stats.sources?.length) rows.push(['seen by', stats.sources.join(', ')]);
  if (stats.services?.length) rows.push(['reporters', stats.services.join(', ')]);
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
        <div class="live-hist" aria-label="status histogram">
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
    return <div class="live-dim live-note">no samples: nothing in the recent observations is known to belong to this link (only trace ids can tell).</div>;
  }
  return (
    <div class="live-samples" role="list">
      <div class="live-sub">recent samples</div>
      {samples.map((o, i) => (
        <ObservationRow key={i} o={o} />
      ))}
    </div>
  );
}

export function LiveLinkDetail({ linkIds, live, model, onPickNode }: LiveLinkDetailProps) {
  const overlay = live.overlay;
  if (!overlay) return <div class="live-detail live-dim">no live data yet</div>;
  const span = windowMs(overlay.window);
  const decorator = createDecorator({ overlay, report: live.report, now: live.now });
  const assertions = (live.report?.files ?? []).flatMap((f) => f.assertions);

  return (
    <div class="live-detail">
      <div class="live-sub">live traffic, last {formatSpan(span)}</div>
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
              {basis && basis !== 'direct' ? <span class="live-chip">{basis === 'derived' ? 'inferred' : 'shared'}</span> : null}
            </div>
            {extra ? <div class="live-note">this happened, and no code lay scanned explains it.</div> : null}
            {note ? <div class="live-note">{note}</div> : null}
            {basis === 'shared' && !note ? <div class="live-note">seen between these ends, but one of several links could have made it.</div> : null}
            {unchecked ? (
              <div class="live-note live-dim">
                not checked against traffic: add <code>live: true</code> to this link in lay.ts.
              </div>
            ) : null}
            {stats ? <Stats stats={stats} span={span} now={live.now} /> : deco?.label ? <div class="live-note">{deco.label}</div> : null}
            {test ? (
              <div class={`live-note live-result-${test.status}`}>
                lay.ts {test.status}: {test.message}
              </div>
            ) : null}
            {extra || (intended && !overlay.coverage.links[id]) ? null : <div class="live-dim live-note">coverage: {coverageText(overlay.coverage.links[id])}</div>}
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
      <div class="live-sub">live traffic, last {formatSpan(span)}</div>
      {isLive ? <div class="live-note">seen at runtime only: no pack found this in the code.</div> : null}
      {stats ? (
        <Stats stats={{ ...stats, count: stats.invocations }} span={span} now={live.now} />
      ) : (
        <div class="live-dim live-note">no inbound requests or runs seen here.</div>
      )}
      {coverage ? (
        <table class="live-stats">
          <tbody>
            {(['inbound', 'outbound', 'runs'] as const).map((k) => (
              <tr key={k}>
                <th>{k}</th>
                <td>{coverageText(coverage[k])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
