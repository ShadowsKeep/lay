/**
 * Traffic that happened but could not be put on a link (ambiguous, or to an address lay does not know). The
 * links it could have been are not proven quiet: their exact coverage is withdrawn, so neither a silent-link
 * issue nor a failed live assertion follows from it.
 */
import { compareStrings } from '../model/types.js';
import type { SystemLink, SystemModel } from '../system/types.js';
import type { SystemGraph } from './graph.js';
import type { CoverageSpan, LinkCoverage, NodeCoverage } from './types.js';

export interface Doubt {
  /** Link kinds the traffic could have been. A map link of no particular kind is matched by 'reaches'. */
  kinds: ReadonlySet<string>;
  /** Possible origins: a link qualifies when its `from` contains one. Absent = anywhere. */
  from?: ReadonlySet<string>;
  /** Possible targets: a link qualifies when its `to` contains or serves one. Absent = anywhere. */
  to?: ReadonlySet<string>;
  /** Nodes whose own silence is in question, and which part of it. */
  nodes?: { ids: readonly string[]; part: 'inbound' | 'outbound' | 'runs' };
  why: string;
}

/** Kinds that only traffic of the same kind can prove. */
const OWN_KINDS: ReadonlySet<string> = new Set(['reads', 'writes', 'navigates']);

const fits = (doubt: Doubt, link: SystemLink): boolean =>
  doubt.kinds.has(link.kind) || (link.pack === 'map' && !OWN_KINDS.has(link.kind) && doubt.kinds.has('reaches'));

function meets(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  for (const id of small) if (large.has(id)) return true;
  return false;
}

const withdraw = <T extends CoverageSpan>(span: T, why: string): T => (span.exact.length ? { ...span, level: 'partial', exact: [], why } : span);

/** One entry per distinct doubt, in a stable order. */
function distinct(doubts: Iterable<Doubt>): Doubt[] {
  const out = new Map<string, Doubt>();
  const list = (set: Iterable<string> | undefined): string[] | null => (set ? [...set].sort(compareStrings) : null);
  const seen = new Map<ReadonlySet<string>, string>();
  const key = (set: ReadonlySet<string> | undefined): string => {
    if (!set) return '';
    let text = seen.get(set);
    if (text === undefined) seen.set(set, (text = JSON.stringify(list(set))));
    return text;
  };
  for (const doubt of doubts) {
    out.set(JSON.stringify([doubt.why, list(doubt.kinds), key(doubt.from), key(doubt.to), doubt.nodes ?? null]), doubt);
  }
  return [...out.keys()].sort(compareStrings).map((k) => out.get(k)!);
}

export function applyDoubts(
  graph: SystemGraph,
  system: SystemModel,
  coverage: { nodes: Record<string, NodeCoverage>; links: Record<string, LinkCoverage> },
  doubts: Iterable<Doubt>,
): void {
  const all = distinct(doubts);
  if (!all.length) return;
  for (const link of system.links) {
    const span = coverage.links[link.id];
    if (!span?.exact.length) continue;
    const doubt = all.find(
      (d) => fits(d, link) && (!d.from || meets(graph.scope(link.from), d.from)) && (!d.to || meets(graph.served(link.to), d.to)),
    );
    if (doubt) coverage.links[link.id] = withdraw(span, doubt.why);
  }
  for (const { nodes, why } of all) {
    for (const id of nodes?.ids ?? []) {
      const node = coverage.nodes[id];
      if (node) coverage.nodes[id] = { ...node, [nodes!.part]: withdraw(node[nodes!.part], why) };
    }
  }
}
