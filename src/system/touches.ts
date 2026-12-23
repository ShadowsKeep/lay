/**
 * What one file, symbol or System node touches and what touches it. The MCP `touches` tool and the page's
 * /api/touches both answer from here, so the two cannot differ.
 */
import type { SystemState, TouchGroup, TouchRow, TouchSite, TouchesResponse } from '../model/api.js';
import type { Entity, EntityId, Issue, Relation, RelationKind } from '../model/types.js';
import { compareStrings, isStructureKind } from '../model/types.js';
import type { ModelIndex } from '../query/index.js';
import { MAP_PACK } from './packs/map/report.js';
import { STRUCTURAL_KINDS, SystemGraph } from './packs/map/resolve.js';
import type { SystemLink, SystemModel, SystemNode } from './types.js';

const RANK: Record<string, number> = { error: 0, warn: 1, info: 2 };

export const isUnit = (n: SystemNode): boolean => n.kind === 'app' || n.kind === 'service';

/** The System model as detected from the code: without what the person wrote in their map. */
export function detected(system: SystemModel) {
  const nodes = system.nodes.filter((n) => n.pack !== MAP_PACK);
  const links = system.links.filter((l) => l.pack !== MAP_PACK && l.attrs?.status !== 'missing');
  const graph = new SystemGraph(nodes, links);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  /** The app or service a node is in: the smallest one that holds it. */
  const unitOf = new Map<string, SystemNode>();
  const units = nodes.filter(isUnit).sort((a, b) => graph.scope(b.id).size - graph.scope(a.id).size || compareStrings(b.id, a.id));
  for (const unit of units) for (const id of graph.scope(unit.id)) unitOf.set(id, unit);
  return { nodes, links, graph, byId, unitOf, units };
}

export interface TouchedCode {
  direction: 'out' | 'in';
  other: EntityId;
  entity?: Entity;
  kinds: RelationKind[];
  site?: { file: string; line: number };
  level: number;
}

export interface TouchedLink {
  link: SystemLink;
  /** By the link's ends: `usedBy` when it comes in, `uses` when it goes out, `inside` when both ends are here.
   *  A link from an outside service that is only declared here comes in too. */
  side: 'uses' | 'usedBy' | 'inside';
}

export interface Touched {
  code: TouchedCode[];
  nodes: SystemNode[];
  links: TouchedLink[];
  /** Errors first. */
  issues: Issue[];
}

export function collectTouches(
  ix: ModelIndex,
  system: SystemModel | undefined,
  /** `file`: one the code model does not hold, such as a PHP file the System model knows. */
  target: { entity?: Entity; node?: SystemNode; file?: string },
  options: { direction: 'in' | 'out' | 'both'; depth: number },
): Touched {
  const { entity, node } = target;
  const { direction, depth } = options;

  // code: relations that leave (or enter) the target, `depth` steps out
  const own = new Set(entity ? [entity.id, ...ix.descendantsOf(entity.id)] : []);
  const code: TouchedCode[] = [];
  for (const way of ['out', 'in'] as const) {
    if (direction !== 'both' && direction !== way) continue;
    const seen = new Set(own);
    let frontier = [...own];
    for (let level = 1; level <= depth && frontier.length; level++) {
      const next = new Map<string, Relation[]>();
      for (const id of frontier) {
        for (const r of way === 'out' ? ix.outRaw(id) : ix.inRaw(id)) {
          const other = way === 'out' ? r.to : r.from;
          if (r.kind === 'exports' || seen.has(other)) continue;
          const relations = next.get(other);
          if (relations) relations.push(r);
          else next.set(other, [r]);
        }
      }
      for (const [other, relations] of next) {
        seen.add(other);
        const e = ix.get(other);
        const site = relations[0]!.evidence[0];
        code.push({
          direction: way,
          other,
          ...(e ? { entity: e } : {}),
          kinds: [...new Set(relations.map((r) => r.kind))],
          ...(site ? { site } : {}),
          level,
        });
      }
      frontier = [...next.keys()];
    }
  }

  // system: the nodes that are this code, and the links made at its lines
  let nodes: SystemNode[] = [];
  let links: TouchedLink[] = [];
  if (system) {
    const file = entity?.file ?? target.file;
    const whole = !!entity && isStructureKind(entity.kind);
    const inCode = (e: { file: string; line: number }): boolean => {
      if (!file) return false;
      if (!entity || entity.kind === 'file') return e.file === file;
      if (whole) return file === '.' || e.file.startsWith(`${file}/`);
      return e.file === file && !!entity.range && e.line >= entity.range.start.line && e.line <= entity.range.end.line;
    };
    nodes = node
      ? [node]
      : system.nodes.filter((n) => n.pack !== MAP_PACK && (entity ? n.entity === entity.id || (!!n.entity && own.has(n.entity)) : !!file && n.file === file));
    const { graph } = detected(system);
    const ids = new Set(nodes.flatMap((n) => (n.pack === MAP_PACK ? [n.id] : [...graph.scope(n.id)])));
    // a symbol is part of the node its file declares: what reaches that node reaches the symbol
    const holders = !node && entity && !whole && entity.kind !== 'file' ? system.nodes.filter((n) => n.pack !== MAP_PACK && n.entity === `file:${file}`) : [];
    nodes = [...nodes, ...holders];
    const here = new Set([...ids, ...holders.map((n) => n.id)]);
    // an outside service is never this code: a link from one that is declared here comes in
    const outside = new Set(system.nodes.filter((n) => n.kind === 'external').map((n) => n.id));
    for (const link of system.links) {
      if (STRUCTURAL_KINDS.has(link.kind)) continue;
      const out = ids.has(link.from) || link.evidence.some(inCode);
      const into = here.has(link.to);
      if (!((direction !== 'in' && out) || (direction !== 'out' && into))) continue;
      const side = into ? (here.has(link.from) ? 'inside' : 'usedBy') : !here.has(link.from) && outside.has(link.from) ? 'usedBy' : 'uses';
      links.push({ link, side });
    }
  }

  const issues = entity ? [...ix.issuesUnder(entity.id)].sort((a, b) => RANK[a.severity]! - RANK[b.severity]!) : [];
  return { code, nodes, links, issues };
}

/** The most rows /api/touches lists on each side; the totals count them all. */
export const TOUCH_GROUP_LIMIT = 100;

/** What touches one file, a row per other file, external or System node. Undefined: the file is not in either model. */
export function fileTouches(ix: ModelIndex, system: SystemModel | undefined, state: SystemState, file: string): TouchesResponse | undefined {
  const entity = ix.get(`file:${file}`);
  const { code, nodes: own, links, issues } = collectTouches(ix, system, entity ? { entity } : { file }, { direction: 'both', depth: 1 });
  // a file in neither model is unknown, unless the System model that might hold it is not ready
  if (!entity && !own.length && !links.length && state !== 'pending') return undefined;
  const uses = new Map<string, TouchGroup>();
  const usedBy = new Map<string, TouchGroup>();
  const add = (side: Map<string, TouchGroup>, key: string, name: string, kind: string, row: TouchRow): void => {
    let group = side.get(key);
    if (!group) side.set(key, (group = { key, name, kind, relation: '', items: [] }));
    group.items.push(row);
    group.relation = [...new Set(group.items.flatMap((i) => i.relation.split(',')))].join(',');
    group.at ??= row.at;
  };
  const site = (e: TouchSite | undefined): { at?: TouchSite } => (e ? { at: { file: e.file, line: e.line } } : {});

  for (const c of code) {
    const side = c.direction === 'out' ? uses : usedBy;
    const other = c.entity;
    const row = { name: other?.name ?? c.other, relation: c.kinds.join(','), ...site(c.site) };
    if (other?.file && other.kind !== 'external' && other.kind !== 'package') {
      if (other.file !== file) add(side, `file:${other.file}`, other.file, 'file', row);
    } else add(side, c.other, row.name, other?.kind ?? 'external', row);
  }

  const nodes = new Map((system?.nodes ?? []).map((n) => [n.id, n]));
  for (const { link, side } of links) {
    if (side === 'inside') continue;
    const id = side === 'uses' ? link.to : link.from;
    const node = nodes.get(id);
    const name = node?.name ?? id;
    add(side === 'uses' ? uses : usedBy, id, name, node?.kind ?? 'external', { name, relation: link.kind, ...site(link.evidence[0]) });
  }

  const sorted = (side: Map<string, TouchGroup>): TouchGroup[] => [...side.values()].sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.key, b.key));
  return {
    file,
    system: state,
    uses: sorted(uses).slice(0, TOUCH_GROUP_LIMIT),
    usesTotal: uses.size,
    usedBy: sorted(usedBy).slice(0, TOUCH_GROUP_LIMIT),
    usedByTotal: usedBy.size,
    issues: issues.slice(0, TOUCH_GROUP_LIMIT).map((i) => ({ severity: i.severity, kind: i.kind, message: i.message, line: i.line })),
    issueTotal: issues.length,
    ancestors: entity ? ix.ancestors(entity.id).map((e) => e.id) : [],
  };
}
