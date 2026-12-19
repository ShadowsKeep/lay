/**
 * Everything packs emit, with the merge semantics of src/system/types.ts, plus the per-pack staged
 * PackEmitter: a pack's operations are applied only when its extract()/finalize() returns, so a pack
 * that throws leaves nothing behind.
 */
import type { Evidence } from '../../model/types.js';
import { compareEvidence, compareStrings } from '../../model/types.js';
import { DETAIL_ATTR } from '../access-detail.js';
import type { AttrValue, EnvReadInput, KindStyle, PackEmitter, SystemIssue, SystemLink, SystemNode, SystemSnapshot } from '../types.js';
import { canonicalEvidence, isEvidence, safeRel, sortedUnique, toPosix } from './util.js';

export interface StoredLink {
  id: string;
  kind: string;
  from: string;
  to: string;
  pack: string;
  confidence: SystemLink['confidence'];
  attrs: Record<string, AttrValue> | undefined;
  /** key file\0line\0col */
  evidence: Map<string, Evidence>;
}

export interface RawIssue extends Omit<SystemIssue, 'id' | 'node'> {
  node?: string;
}

export interface SiteLink {
  pack: string;
  kind: string;
  to: string;
  /** Decides the owner. */
  site: Evidence;
  /** The site plus any further evidence the pack passed. */
  evidence: Evidence[];
  confidence: SystemLink['confidence'];
  attrs?: Record<string, AttrValue>;
}

export type Endpoint = SystemSnapshot['endpoints'][number];

const isScalar = (v: unknown): v is string | number | boolean =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

/** Copy of attrs with only legal values; undefined when empty. */
export function cleanAttrs(attrs: Record<string, AttrValue> | undefined): Record<string, AttrValue> | undefined {
  if (!attrs) return undefined;
  const out: Record<string, AttrValue> = {};
  let n = 0;
  for (const [k, v] of Object.entries(attrs)) {
    if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string');
    else if (isScalar(v)) out[k] = v;
    else continue;
    n++;
  }
  return n ? out : undefined;
}

/** Existing keys win; "host" is unioned (string, or sorted string[] once there are several); "detail" (one entry per code site) is a sorted union. */
export function mergeAttrs(
  into: Record<string, AttrValue> | undefined,
  from: Record<string, AttrValue> | undefined,
): Record<string, AttrValue> | undefined {
  if (!from) return into;
  if (!into) return { ...from };
  const out: Record<string, AttrValue> = { ...into };
  for (const [k, v] of Object.entries(from)) {
    if (!(k in out)) out[k] = v;
    else if (k === 'host') {
      const list = (x: AttrValue) => (Array.isArray(x) ? x : [String(x)]);
      const all = sortedUnique([...list(out[k]), ...list(v)]);
      out[k] = all.length === 1 ? all[0] : all;
    } else if (k === DETAIL_ATTR) {
      const list = (x: AttrValue) => (Array.isArray(x) ? x : [String(x)]);
      out[k] = sortedUnique([...list(out[k]), ...list(v)]);
    }
  }
  return out;
}

export function sortedAttrs(attrs: Record<string, AttrValue> | undefined): Record<string, AttrValue> | undefined {
  if (!attrs) return undefined;
  const keys = Object.keys(attrs).sort(compareStrings);
  if (!keys.length) return undefined;
  const out: Record<string, AttrValue> = {};
  for (const k of keys) {
    const v = attrs[k];
    out[k] = Array.isArray(v) ? [...v] : v;
  }
  return out;
}

/** Fixed key order, sorted attrs/tags: the output form of a node. */
export function canonicalNode(n: SystemNode): SystemNode {
  const out: SystemNode = { id: n.id, kind: n.kind, name: n.name, pack: n.pack };
  if (n.parent !== undefined) out.parent = n.parent;
  if (n.file !== undefined) out.file = n.file;
  if (n.line !== undefined) out.line = n.line;
  if (n.entity !== undefined) out.entity = n.entity;
  const attrs = sortedAttrs(n.attrs);
  if (attrs) out.attrs = attrs;
  if (n.tags?.length) out.tags = sortedUnique(n.tags);
  return out;
}

export function canonicalLink(l: StoredLink): SystemLink {
  const out: SystemLink = {
    id: l.id,
    kind: l.kind,
    from: l.from,
    to: l.to,
    pack: l.pack,
    evidence: Array.from(l.evidence.values()).sort(compareEvidence).map(canonicalEvidence),
    confidence: l.confidence,
  };
  const attrs = sortedAttrs(l.attrs);
  if (attrs) out.attrs = attrs;
  return out;
}

/** "twenty" + "unknown-object" and "twenty" + "twenty/unknown-object" both give "twenty/unknown-object". */
export function issueKind(pack: string, kind: string): string {
  return kind.includes('/') ? kind : `${pack}/${kind}`;
}

/**
 * Dedupe and assign ids `${kind}|${file}|${target}|${n}` (kind is already pack-scoped; n = occurrence
 * index in source order among issues sharing the prefix), then sort by (file, line, col, id).
 */
export function finalizeIssues(raw: readonly RawIssue[]): SystemIssue[] {
  const ordered = [...raw].sort(
    (a, b) =>
      compareStrings(a.file, b.file) ||
      a.line - b.line ||
      a.col - b.col ||
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.target, b.target) ||
      compareStrings(a.message, b.message) ||
      compareStrings(a.pack, b.pack),
  );
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const out: SystemIssue[] = [];
  for (const i of ordered) {
    const key = [i.pack, i.kind, i.file, i.line, i.col, i.target, i.message].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    const prefix = `${i.kind}|${i.file}|${i.target}`;
    const n = counts.get(prefix) ?? 0;
    counts.set(prefix, n + 1);
    const issue: SystemIssue = {
      id: `${prefix}|${n}`,
      kind: i.kind,
      pack: i.pack,
      severity: i.severity,
      message: i.message,
      file: i.file,
      line: i.line,
      col: i.col,
      text: i.text,
      target: i.target,
    };
    if (i.node !== undefined) issue.node = i.node;
    if (i.scope !== undefined) issue.scope = i.scope;
    out.push(issue);
  }
  return out.sort((a, b) => compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col || compareStrings(a.id, b.id));
}

export class SystemStore {
  readonly nodes = new Map<string, SystemNode>();
  readonly links = new Map<string, StoredLink>();
  issues: RawIssue[] = [];
  /** Waiting for owner resolution. */
  pendingLinks: SiteLink[] = [];
  pendingIssues: RawIssue[] = [];
  readonly envBindings = new Map<string, { nodeId: string; evidence?: Evidence }>();
  private readonly endpointMap = new Map<string, Endpoint>();
  /** By site and name, so two packs that see one read report it once. */
  readonly envReads = new Map<string, EnvReadInput>();
  readonly nodeStyles = new Map<string, KindStyle>();
  readonly linkStyles = new Map<string, KindStyle>();

  constructor(private readonly log: (message: string) => void) {}

  addNode(node: SystemNode): void {
    const existing = this.nodes.get(node.id);
    if (!existing) {
      this.nodes.set(node.id, { ...node, attrs: node.attrs && { ...node.attrs }, tags: node.tags && [...node.tags] });
      return;
    }
    if (existing.parent === undefined && node.parent !== undefined) existing.parent = node.parent;
    if (existing.file === undefined && node.file !== undefined) {
      existing.file = node.file;
      existing.line = node.line;
    } else if (existing.line === undefined && node.file === existing.file) existing.line = node.line;
    if (existing.entity === undefined && node.entity !== undefined) existing.entity = node.entity;
    existing.attrs = mergeAttrs(existing.attrs, node.attrs);
    if (node.tags?.length) existing.tags = sortedUnique([...(existing.tags ?? []), ...node.tags]);
  }

  addLink(link: { kind: string; from: string; to: string; pack: string; evidence: readonly Evidence[]; confidence: SystemLink['confidence']; attrs?: Record<string, AttrValue> }): void {
    const id = `${link.kind}|${link.from}|${link.to}`;
    let l = this.links.get(id);
    if (!l) {
      l = { id, kind: link.kind, from: link.from, to: link.to, pack: link.pack, confidence: link.confidence, attrs: link.attrs && { ...link.attrs }, evidence: new Map() };
      this.links.set(id, l);
    } else {
      if (link.confidence === 'declared') l.confidence = 'declared';
      l.attrs = mergeAttrs(l.attrs, link.attrs);
    }
    // one row per source line: two packs that see the same call point at different columns of it
    for (const e of link.evidence) {
      const key = `${e.file}\u0000${e.line}\u0000${e.text}`;
      const prev = l.evidence.get(key);
      if (!prev || e.col < prev.col) l.evidence.set(key, canonicalEvidence(e));
    }
  }

  bindEnv(name: string, nodeId: string, evidence?: Evidence): void {
    const prev = this.envBindings.get(name);
    if (!prev) this.envBindings.set(name, evidence ? { nodeId, evidence } : { nodeId });
    else if (prev.nodeId !== nodeId) this.log(`env ${name} is already bound to ${prev.nodeId}; ignoring binding to ${nodeId}`);
    else if (!prev.evidence && evidence) prev.evidence = evidence;
  }

  addEndpoint(ep: Endpoint): void {
    this.endpointMap.set([ep.nodeId, ep.method, ep.path, ep.host ?? '', (ep.baseEnv ?? []).join(',')].join('\u0000'), ep);
  }

  endpoints(): Endpoint[] {
    return Array.from(this.endpointMap.keys())
      .sort(compareStrings)
      .map((k) => this.endpointMap.get(k)!);
  }

  snapshot(): SystemSnapshot {
    const nodes = Array.from(this.nodes.values())
      .sort((a, b) => compareStrings(a.id, b.id))
      .map(canonicalNode);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const links = Array.from(this.links.values())
      .sort((a, b) => compareStrings(a.id, b.id))
      .map(canonicalLink);
    return {
      nodes,
      links,
      issues: finalizeIssues(this.issues),
      envBindings: new Map(
        Array.from(this.envBindings.keys())
          .sort(compareStrings)
          .map((k) => [k, { ...this.envBindings.get(k)! }]),
      ),
      endpoints: this.endpoints().map((e) => ({ ...e })),
      envReads: Array.from(this.envReads.values())
        .sort((a, b) => compareEvidence(a.site, b.site) || compareStrings(a.name, b.name))
        .map((r) => ({ ...r })),
      node: (id) => byId.get(id),
    };
  }
}

/** Evidence with a safe root-relative POSIX path, or a thrown error naming the pack's mistake. */
function checkEvidence(e: unknown, what: string): Evidence {
  if (!isEvidence(e)) throw new Error(`${what}: evidence must be {file, line >= 1, col >= 1, text}`);
  const file = safeRel(toPosix(e.file));
  if (file === undefined) throw new Error(`${what}: evidence file must be relative to the scan root (got an absolute or escaping path)`);
  return { file, line: e.line, col: e.col, text: e.text };
}

function requireString(v: unknown, what: string): string {
  if (typeof v !== 'string' || v === '') throw new Error(`${what} is required`);
  return v;
}

export interface StagedEmitter {
  emit: PackEmitter;
  /** Apply everything the pack emitted, in emission order. */
  commit(): void;
}

/**
 * Pack colours end up in CSS, so only plain colours are kept: anything else (url(), var() with a
 * fallback) could make the workbench fetch an outside address.
 */
function safeColor(color: unknown, log: (m: string) => void): string {
  if (typeof color === 'string' && /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,32}|var\(--[A-Za-z0-9-]+\))$/.test(color)) return color;
  log(`ignored a style colour that is not a plain colour`);
  return '#9a9a9a';
}

export function createEmitter(packName: string, store: SystemStore, entityAt: (file: string, line: number) => string | undefined, log: (m: string) => void): StagedEmitter {
  const ops: Array<() => void> = [];
  const emit: PackEmitter = {
    node(input) {
      const { key, id: given, ...rest } = input;
      const kind = requireString(rest.kind, 'node.kind');
      const id = given || (key !== undefined && key !== '' ? `${packName}:${kind}:${key}` : '');
      if (!id) throw new Error(`node: either "id" or "key" is required (kind ${kind})`);
      const node: SystemNode = { id, kind, name: rest.name || key || id, pack: packName };
      if (rest.parent) node.parent = rest.parent;
      if (rest.file) node.file = toPosix(rest.file);
      if (rest.line !== undefined) node.line = rest.line;
      if (rest.entity) node.entity = rest.entity;
      const attrs = cleanAttrs(rest.attrs);
      if (attrs) node.attrs = attrs;
      if (rest.tags?.length) node.tags = [...rest.tags];
      ops.push(() => store.addNode(node));
      return id;
    },
    link(input) {
      const kind = requireString(input.kind, 'link.kind');
      const from = requireString(input.from, 'link.from');
      const to = requireString(input.to, 'link.to');
      const evidence = (input.evidence ?? []).map((e) => checkEvidence(e, `link ${kind} ${from} -> ${to}`));
      if (!evidence.length) {
        log(`dropped link without evidence: ${kind} ${from} -> ${to}`);
        return;
      }
      const attrs = cleanAttrs(input.attrs);
      const confidence = input.confidence ?? 'declared';
      ops.push(() => store.addLink({ kind, from, to, pack: packName, evidence, confidence, attrs }));
    },
    linkFromSite(input) {
      const kind = requireString(input.kind, 'linkFromSite.kind');
      const to = requireString(input.to, 'linkFromSite.to');
      const site = checkEvidence(input.site, `linkFromSite ${kind} -> ${to}`);
      // types.ts asks callers for `evidence` as well as `site`; both are kept (duplicates merge).
      const more = (input.evidence ?? []).map((e) => checkEvidence(e, `linkFromSite ${kind} -> ${to}`));
      const link: SiteLink = { pack: packName, kind, to, site, evidence: [site, ...more], confidence: input.confidence ?? 'declared', attrs: cleanAttrs(input.attrs) };
      ops.push(() => store.pendingLinks.push(link));
    },
    issue(input) {
      const kind = issueKind(packName, requireString(input.kind, 'issue.kind'));
      const site = checkEvidence({ file: input.file, line: input.line, col: input.col, text: input.text }, `issue ${kind}`);
      const issue: RawIssue = {
        kind,
        pack: packName,
        severity: input.severity,
        message: requireString(input.message, 'issue.message'),
        ...site,
        target: input.target ?? '',
      };
      if (input.node) issue.node = input.node;
      const scope = input.scope ?? entityAt(site.file, site.line);
      if (scope) issue.scope = scope;
      ops.push(() => (issue.node ? store.issues.push(issue) : store.pendingIssues.push(issue)));
    },
    bindEnv(name, nodeId, evidence) {
      requireString(name, 'bindEnv name');
      requireString(nodeId, 'bindEnv nodeId');
      const ev = evidence && checkEvidence(evidence, `bindEnv ${name}`);
      ops.push(() => store.bindEnv(name, nodeId, ev));
    },
    endpoint(ep) {
      const nodeId = requireString(ep.nodeId, 'endpoint.nodeId');
      const path = requireString(ep.path, 'endpoint.path');
      const out: Endpoint = { nodeId, method: (ep.method || '*').toUpperCase(), path };
      if (ep.baseEnv?.length) out.baseEnv = sortedUnique(ep.baseEnv);
      if (ep.host) out.host = ep.host;
      ops.push(() => store.addEndpoint(out));
    },
    envRead(read) {
      const name = requireString(read.name, 'envRead name');
      const out: EnvReadInput = { name, site: checkEvidence(read.site, `envRead ${name}`) };
      if (read.hasDefault) out.hasDefault = true;
      const key = `${out.site.file}\u0000${out.site.line}\u0000${out.site.col}\u0000${name}`;
      ops.push(() => store.envReads.set(key, out));
    },
    nodeStyle(kind, style) {
      const copy = { ...style, color: safeColor(style.color, log) };
      ops.push(() => store.nodeStyles.set(kind, copy));
    },
    linkStyle(kind, style) {
      const copy = { ...style, color: safeColor(style.color, log) };
      ops.push(() => store.linkStyles.set(kind, copy));
    },
  };
  return {
    emit,
    commit() {
      for (const op of ops) op();
      ops.length = 0;
    },
  };
}
