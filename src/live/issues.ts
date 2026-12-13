/** Issues only live traffic can raise. Deterministic ids, same shape as the System model's issues. */
import { compareStrings, type IssueSeverity } from '../model/types.js';
import type { SystemIssue, SystemLink, SystemModel, SystemNode } from '../system/types.js';
import { SystemGraph } from './graph.js';
import {
  CALLER_HOSTS,
  DEFAULT_ERROR_MIN_COUNT,
  DEFAULT_ERROR_RATE,
  type LiveIssueKind,
  type LiveIssuesFn,
  type LiveStats,
} from './types.js';

type Draft = Omit<SystemIssue, 'id'>;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export const liveIssues: LiveIssuesFn = (system: SystemModel, overlay, config = {}) => {
  const graph = new SystemGraph(system, config);
  const nodes = new Map<string, SystemNode>([...overlay.liveNodes, ...system.nodes].map((n) => [n.id, n]));
  const links = new Map<string, SystemLink>(system.links.map((l) => [l.id, l]));
  const nameOf = (id: string): string => nodes.get(id)?.name ?? id;
  const drafts: Draft[] = [];

  const location = (nodeId: string | undefined, link?: SystemLink): Pick<Draft, 'file' | 'line' | 'col' | 'text'> => {
    const evidence = link?.evidence[0];
    if (evidence) return { file: evidence.file, line: evidence.line, col: evidence.col, text: evidence.text };
    const node = nodeId === undefined ? undefined : nodes.get(nodeId);
    return { file: node?.file ?? '.', line: 1, col: 1, text: '' };
  };
  const add = (kind: LiveIssueKind, severity: IssueSeverity, message: string, target: string, node: string | undefined, link?: SystemLink): void => {
    drafts.push({ kind, pack: 'live', severity, message, target, ...location(node, link), ...(node && graph.nodes.has(node) ? { node } : {}) });
  };

  // A call to something the model does not connect.
  for (const link of overlay.liveOnly) {
    if (link.from === 'live:external:unknown-caller' || link.to.startsWith('live:endpoint:')) continue;
    // The service-to-service connection is modelled, only not down to the endpoint.
    const scope = graph.nodes.has(link.from) ? graph.scope(link.from) : new Set<string>();
    const connected = system.links.some(
      (l) =>
        (l.kind === 'connects' || l.kind === 'http') &&
        l.pack !== 'map' &&
        scope.has(l.from) &&
        (l.to === link.to || (graph.nodes.has(l.to) && graph.served(l.to).has(link.to))),
    );
    if (connected) continue;
    const amount = link.stats.count || link.stats.connects || 0;
    add(
      'live/unmodeled-connection',
      'warn',
      `Live traffic from "${nameOf(link.from)}" to "${nameOf(link.to)}" (${plural(amount, link.stats.count ? 'call' : 'connection')}) that the code model does not contain`,
      nameOf(link.to),
      link.from,
    );
  }

  // Watched the whole time and never used.
  for (const [id, coverage] of Object.entries(overlay.coverage.links)) {
    const link = links.get(id);
    if (!link || link.pack === 'map' || coverage.level !== 'exact') continue;
    const stats = overlay.links[id];
    if (stats && (stats.count > 0 || (stats.connects ?? 0) > 0)) continue;
    add(
      'live/silent-link',
      'info',
      `No "${link.kind}" traffic from "${nameOf(link.from)}" to "${nameOf(link.to)}" although the sources covered the whole window`,
      nameOf(link.to),
      link.from,
      link,
    );
  }

  const threshold = config.errorRate?.threshold ?? DEFAULT_ERROR_RATE;
  const minCount = config.errorRate?.minCount ?? DEFAULT_ERROR_MIN_COUNT;
  const failing = (stats: LiveStats): boolean => stats.count >= minCount && stats.errors / stats.count > threshold;
  const rate = (stats: LiveStats): string => `${Math.round((stats.errors / stats.count) * 100)}% of calls (${stats.errors} of ${stats.count})`;
  for (const [id, stats] of Object.entries(overlay.links)) {
    const link = links.get(id);
    if (!link || !failing(stats)) continue;
    add('live/error-rate', 'warn', `"${nameOf(link.from)}" -> "${nameOf(link.to)}" fails ${rate(stats)}`, nameOf(link.to), link.from, link);
  }
  for (const link of overlay.liveOnly) {
    if (!failing(link.stats)) continue;
    add('live/error-rate', 'warn', `"${nameOf(link.from)}" -> "${nameOf(link.to)}" fails ${rate(link.stats)}`, nameOf(link.to), link.from);
  }
  for (const [id, stats] of Object.entries(overlay.nodes)) {
    if (failing(stats)) add('live/error-rate', 'warn', `"${nameOf(id)}" fails ${rate(stats)}`, nameOf(id), id);
  }

  // Requests for something nobody declares. Plain 404 noise (scanners) is left out.
  const firstSegments = new Set(graph.endpoints.map((e) => e.segments[0]).filter((s) => s?.type === 'literal').map((s) => s!.value));
  for (const group of overlay.unmatched) {
    if (group.reason !== 'unknown-endpoint' || group.kind !== 'http-in') continue;
    const caller = group.sample.attrs?.caller;
    const webhook = caller !== undefined && Object.hasOwn(CALLER_HOSTS, caller);
    const first = group.path?.split('/').filter(Boolean)[0];
    if (group.sample.status === 404 && !webhook && !(first && firstSegments.has(first))) continue;
    const target = `${group.method ?? 'ANY'} ${group.path ?? ''}`;
    add(
      'live/unknown-endpoint',
      'warn',
      `"${group.service}" received ${plural(group.count, 'request')} for ${target}${webhook ? ` from ${caller}` : ''}, which no endpoint declares`,
      target,
      graph.resolveReporter(group.service)?.id,
    );
  }

  const order = (a: Draft, b: Draft): number =>
    compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col || compareStrings(a.kind, b.kind) || compareStrings(a.message, b.message);
  const counts = new Map<string, number>();
  return drafts.sort(order).map((draft) => {
    const key = `${draft.kind}|${draft.file}|${draft.target}`;
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    return { id: `${key}|${n}`, ...draft };
  });
};
