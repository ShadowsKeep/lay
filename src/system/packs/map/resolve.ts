/**
 * The detected system as the user map sees it: which node a written reference means, what counts as
 * "inside" a node, and whether two nodes are connected.
 *
 * Containment: a node includes its descendants by `parent`; a node that stands for a package or folder
 * (code:app:<dir>, or anchored on one) also includes the code nodes declared under that folder. So an
 * assertion about an app is satisfied by any of its functions, screens or endpoints.
 */
import { compareStrings } from '../../../model/types.js';
import type { SystemLink, SystemNode } from '../../types.js';
import type { NodeDecl } from './parse.js';

/** Longest path a "reaches" declaration (or flow step) may take. */
export const MAX_HOPS = 3;
/** Kinds that say where something is declared, not that it talks to anything: never part of a path. */
export const STRUCTURAL_KINDS: ReadonlySet<string> = new Set(['contains', 'defines', 'extends']);

/** Targets and settings: they hold no code, so a folder never extends their contents. */
const HOLDS_NO_CODE: ReadonlySet<string> = new Set(['external', 'datastore', 'queue', 'scheduler', 'object', 'library', 'config']);
/** Deployment-level nodes are not "inside" a package just because their declaring file is. */
const NOT_CONTAINED_BY_FILE: ReadonlySet<string> = new Set(['system', 'service', 'datastore', 'queue', 'external', 'scheduler', 'config']);
/** Attributes that are other names for a node. */
const ALIAS_ATTRS = ['host', 'hosts', 'path', 'servedPath', 'universalIdentifier', 'aliases', 'nameSingular', 'namePlural', 'plural'];

export type Resolution =
  | { id: string; how: 'exact' | 'name' | 'substring' | 'node' }
  | { id?: undefined; why: 'unknown' | 'ambiguous'; message: string; planned?: NodeDecl };

interface Terms {
  /** Compared for equality. */
  names: Set<string>;
  /** Searched for substrings. */
  partial: string[];
}

/** The part of an id after "<pack>:<kind>:". */
export function nodeKey(id: string): string {
  const kind = id.indexOf(':');
  const key = kind < 0 ? -1 : id.indexOf(':', kind + 1);
  return key < 0 ? id : id.slice(key + 1);
}

function values(node: SystemNode, attr: string): string[] {
  const v = node.attrs?.[attr];
  if (Array.isArray(v)) return v;
  return typeof v === 'string' ? [v] : [];
}

function termsOf(node: SystemNode): Terms {
  const names = [node.name, nodeKey(node.id), ...ALIAS_ATTRS.flatMap((a) => values(node, a))];
  for (const method of values(node, 'method')) {
    for (const path of [...values(node, 'path'), ...values(node, 'servedPath')]) names.push(`${method} ${path}`);
  }
  return {
    names: new Set(names.map((n) => n.toLowerCase())),
    partial: [node.name, nodeKey(node.id), ...values(node, 'host')].map((n) => n.toLowerCase()),
  };
}

function packageDirOf(node: SystemNode): string | undefined {
  if (node.id.startsWith('code:app:')) {
    const dir = node.id.slice('code:app:'.length);
    return dir === '.' ? '' : dir;
  }
  if (HOLDS_NO_CODE.has(node.kind)) return undefined;
  const anchor = /^(?:package|chunk):(.+)$/.exec(node.entity ?? '');
  if (anchor) return anchor[1];
  const file = node.file;
  if (file && (file === 'package.json' || file.endsWith('/package.json'))) return file.slice(0, Math.max(0, file.length - '/package.json'.length));
  return undefined;
}

const globRegex = (pattern: string) => new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');

const listIds = (ids: string[]) => (ids.length > 6 ? `${ids.slice(0, 6).join(', ')} and ${ids.length - 6} more` : ids.join(', '));

export class SystemGraph {
  private readonly byId = new Map<string, SystemNode>();
  private readonly ids: string[];
  private readonly children = new Map<string, string[]>();
  private readonly outgoing = new Map<string, SystemLink[]>();
  private readonly scopes = new Map<string, ReadonlySet<string>>();
  private readonly terms = new Map<string, Terms>();

  /** `nodes` and `links` are the detected ones only: nothing the user map declared. */
  constructor(nodes: readonly SystemNode[], links: readonly SystemLink[]) {
    for (const n of nodes) this.byId.set(n.id, n);
    this.ids = Array.from(this.byId.keys()).sort(compareStrings);
    for (const id of this.ids) {
      const parent = this.byId.get(id)!.parent;
      if (parent !== undefined) this.push(this.children, parent, id);
    }
    for (const l of [...links].sort((a, b) => compareStrings(a.id, b.id))) this.push(this.outgoing, l.from, l);
  }

  private push<T>(map: Map<string, T[]>, key: string, value: T): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  }

  nameOf(id: string): string {
    return this.byId.get(id)?.name ?? id;
  }

  /** The node and everything inside it. */
  scope(id: string): ReadonlySet<string> {
    const hit = this.scopes.get(id);
    if (hit) return hit;
    const out = new Set<string>([id]);
    const node = this.byId.get(id);
    const dir = node && packageDirOf(node);
    if (dir !== undefined) {
      for (const other of this.byId.values()) {
        if (other.file && !NOT_CONTAINED_BY_FILE.has(other.kind) && (dir === '' || other.file.startsWith(`${dir}/`))) out.add(other.id);
      }
    }
    const queue = Array.from(out);
    for (let i = 0; i < queue.length; i++) {
      for (const child of this.children.get(queue[i]) ?? []) {
        if (out.has(child)) continue;
        out.add(child);
        queue.push(child);
      }
    }
    this.scopes.set(id, out);
    return out;
  }

  // -- connections ----------------------------------------------------------------------------

  /** Detected links from inside `from` to inside `to`, of one of the kinds when given. */
  direct(from: string, to: string, kinds?: readonly string[]): SystemLink[] {
    const target = this.scope(to);
    const out: SystemLink[] = [];
    for (const id of this.scope(from)) {
      for (const l of this.outgoing.get(id) ?? []) {
        if (l.from !== l.to && target.has(l.to) && (!kinds || kinds.includes(l.kind))) out.push(l);
      }
    }
    return out.sort((a, b) => compareStrings(a.id, b.id));
  }

  /** The links of one shortest path of at most MAX_HOPS runtime links, or [] when there is none. */
  path(from: string, to: string): SystemLink[] {
    const target = this.scope(to);
    let frontier = Array.from(this.scope(from))
      .sort(compareStrings)
      .map((id) => ({ id, path: [] as SystemLink[] }));
    const seen = new Set(frontier.map((f) => f.id));
    for (let hop = 0; hop < MAX_HOPS && frontier.length; hop++) {
      const next: typeof frontier = [];
      for (const at of frontier) {
        for (const l of this.outgoing.get(at.id) ?? []) {
          if (STRUCTURAL_KINDS.has(l.kind) || l.from === l.to) continue;
          if (target.has(l.to)) return [...at.path, l];
          if (seen.has(l.to)) continue;
          seen.add(l.to);
          next.push({ id: l.to, path: [...at.path, l] });
        }
      }
      frontier = next;
    }
    return [];
  }

  // -- references -----------------------------------------------------------------------------

  private termsFor(id: string): Terms {
    let t = this.terms.get(id);
    if (!t) this.terms.set(id, (t = termsOf(this.byId.get(id)!)));
    return t;
  }

  /**
   * Several matches are one match only when there is a reason that is not a guess: compose base files
   * come before their variants, and a node that contains all the others stands for them.
   */
  private narrow(ids: string[]): string[] {
    if (ids.length < 2) return ids;
    const variant = (id: string) => id.startsWith('compose:') && /\.ya?ml\/[^/]+$/.test(nodeKey(id));
    const base = ids.filter((id) => !variant(id));
    const rest = base.length ? base : ids;
    const containers = rest.filter((c) => rest.every((other) => this.scope(c).has(other)));
    return containers.length === 1 ? containers : rest;
  }

  private decide(written: string, ids: string[], how: 'name' | 'substring' | 'node'): Resolution {
    const left = this.narrow(ids);
    if (left.length === 1) return { id: left[0], how };
    return {
      why: 'ambiguous',
      message: `"${written}" matches several nodes: ${listIds(left)}. Write the full id, or narrow it down under "nodes" with match, kind or parent.`,
    };
  }

  private search(written: string, pattern: string, pool: string[], how?: 'node'): Resolution | undefined {
    if (this.byId.has(pattern)) return { id: pattern, how: how ?? 'exact' };
    if (pattern.includes('*')) {
      const re = globRegex(pattern);
      const hits = pool.filter((id) => re.test(id) || Array.from(this.termsFor(id).names).some((n) => re.test(n)));
      return hits.length ? this.decide(written, hits, how ?? 'name') : undefined;
    }
    const q = pattern.toLowerCase();
    const equal = pool.filter((id) => this.termsFor(id).names.has(q));
    if (equal.length) return this.decide(written, equal, how ?? 'name');
    if (q.length < 2) return undefined;
    const partial = pool.filter((id) => this.termsFor(id).partial.some((p) => p.includes(q)));
    // reported as partial even under "nodes": it is the one way of matching that can pick the wrong thing
    return partial.length ? this.decide(written, partial, 'substring') : undefined;
  }

  /** What a key declared under "nodes" stands for. */
  private declared(decl: NodeDecl, locals: ReadonlyMap<string, NodeDecl>, seen: Set<string>): Resolution {
    if (decl.unreadable) return { why: 'unknown', message: decl.unreadable };
    if (seen.has(decl.key)) return { why: 'unknown', message: `Node "${decl.key}" is its own parent` };
    seen.add(decl.key);
    let pool = this.ids;
    if (decl.parent) {
      const parent = this.resolve(decl.parent.text, locals, seen);
      if (parent.id === undefined) return { why: parent.why, message: `Parent of node "${decl.key}": ${parent.message}`, planned: decl };
      const inside = this.scope(parent.id);
      pool = pool.filter((id) => id !== parent.id && inside.has(id));
    }
    if (decl.kind) pool = pool.filter((id) => this.byId.get(id)!.kind === decl.kind);
    const patterns = decl.match ?? Array.from(new Set([decl.name, decl.key].filter((s): s is string => !!s)));
    for (const pattern of patterns) {
      const hit = this.search(decl.key, pattern, pool, 'node');
      if (hit) return hit;
    }
    const wanted = [decl.kind ? `of kind ${decl.kind}` : '', decl.parent ? `inside "${decl.parent.text}"` : ''].filter(Boolean).join(' ');
    return {
      why: 'unknown',
      message: `Unknown node "${decl.key}": nothing detected${wanted ? ` ${wanted}` : ''} matches ${patterns.map((p) => `"${p}"`).join(' or ')}`,
      planned: decl,
    };
  }

  /** Exact id, then a key declared under "nodes", then equal name/key/alias, then a unique substring. */
  resolve(written: string, locals: ReadonlyMap<string, NodeDecl>, seen = new Set<string>()): Resolution {
    if (this.byId.has(written)) return { id: written, how: 'exact' };
    const decl = locals.get(written);
    if (decl) return this.declared(decl, locals, seen);
    return this.search(written, written, this.ids) ?? { why: 'unknown', message: `Unknown node "${written}": nothing detected has that id, name or key` };
  }
}
