/**
 * Pure System-view helpers: index the SystemModel tree, apply filters and collapse state, lift links
 * onto visible nodes, styles with fallbacks, attr lines, local node detail. No DOM, no ELK.
 * Everything is deterministic: inputs are iterated in sorted-id order.
 */
import type {
  AttrValue,
  KindStyle,
  SystemIssue,
  SystemLink,
  SystemModel,
  SystemNode,
  SystemNodeDetail,
} from '../../../src/system/types';

/** The user-map pack (lay.ts / intended architecture). One constant so the name lives in one place. */
export const MAP_PACK = 'map';

/** Link kinds that express structure rather than runtime communication. */
export const STRUCTURAL_LINK_KINDS: ReadonlySet<string> = new Set(['contains', 'defines']);

/** Local copy of the contract's well-known kinds (a value import would drag types.ts into the bundle). */
export const KNOWN_NODE_KINDS = [
  'system',
  'service',
  'datastore',
  'app',
  'function',
  'endpoint',
  'screen',
  'layout',
  'component',
  'object',
  'external',
  'scheduler',
  'queue',
  'config',
  'library',
] as const;

export const KNOWN_LINK_KINDS = [
  'depends-on',
  'connects',
  'http',
  'webhook',
  'triggers',
  'reads',
  'writes',
  'emits',
  'subscribes',
  'navigates',
  'renders',
  'uses',
  'defines',
  'extends',
  'contains',
] as const;

const DEFAULT_NODE_GLYPH: Record<string, string> = {
  system: 'sys',
  service: 'svc',
  datastore: 'db',
  app: 'app',
  function: 'fn',
  endpoint: 'ep',
  screen: 'scr',
  layout: 'lay',
  component: 'cmp',
  object: 'obj',
  external: 'ext',
  scheduler: 'cron',
  queue: 'q',
  config: 'cfg',
  library: 'lib',
};

/** Fallback link colours: theme variables from ui/src/styles.css (resolved by the browser). */
const DEFAULT_LINK_COLOR: Record<string, string> = {
  'depends-on': 'var(--fg-2)',
  connects: 'var(--rk-imports)',
  http: 'var(--rk-calls)',
  webhook: 'var(--rk-extends)',
  triggers: 'var(--warn)',
  reads: 'var(--rk-renders)',
  writes: 'var(--mutual)',
  emits: 'var(--rk-references)',
  subscribes: 'var(--rk-references)',
  navigates: 'var(--rk-implements)',
  renders: 'var(--rk-renders)',
  uses: 'var(--rk-exports)',
  defines: 'var(--fg-3)',
  extends: 'var(--rk-extends)',
  contains: 'var(--fg-3)',
};

export interface ResolvedStyle {
  label: string;
  glyph: string;
  color?: string;
  description?: string;
}

export function nodeStyleOf(styles: SystemModel['styles'] | undefined, kind: string): ResolvedStyle {
  const s: KindStyle | undefined = styles?.nodes?.[kind];
  const glyph = (s?.glyph || DEFAULT_NODE_GLYPH[kind] || kind.slice(0, 4) || '?').slice(0, 4);
  return { label: s?.label || kind, glyph, color: s?.color || undefined, description: s?.description };
}

export function linkStyleOf(styles: SystemModel['styles'] | undefined, kind: string): ResolvedStyle {
  const s: KindStyle | undefined = styles?.links?.[kind];
  return {
    label: s?.label || kind,
    glyph: (s?.glyph || kind.slice(0, 4)).slice(0, 4),
    color: s?.color || DEFAULT_LINK_COLOR[kind] || 'var(--rk-mixed)',
    description: s?.description,
  };
}

// ------------------------------------------------------------------ index

export interface SysIndex {
  byId: Map<string, SystemNode>;
  /** Resolved parent (exists, not self, no cycle) or undefined for roots. */
  parent: Map<string, string | undefined>;
  /** Child ids, sorted. */
  children: Map<string, string[]>;
  /** Root ids, sorted. */
  roots: string[];
  depth: Map<string, number>;
  /** Links touching a node (either end), in model order. */
  linksOf: Map<string, SystemLink[]>;
  /** Issues whose `node` is this node. */
  issuesOf: Map<string, SystemIssue[]>;
  linkById: Map<string, SystemLink>;
}

function byId<T extends { id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortedNodes(model: SystemModel): SystemNode[] {
  return [...(model.nodes ?? [])].sort(byId);
}

export function sortedLinks(model: SystemModel): SystemLink[] {
  return [...(model.links ?? [])].sort(byId);
}

export function buildIndex(model: SystemModel): SysIndex {
  const nodes = sortedNodes(model);
  const map = new Map<string, SystemNode>();
  for (const n of nodes) if (!map.has(n.id)) map.set(n.id, n);
  const parent = new Map<string, string | undefined>();
  for (const n of map.values()) {
    const p = n.parent;
    if (!p || p === n.id || !map.has(p)) {
      parent.set(n.id, undefined);
      continue;
    }
    // Cycle guard: walk up; if we come back to n, n is on a cycle and becomes a root. A node merely
    // hanging below a cycle keeps its parent (the cycle members are roots, so it stays reachable).
    const seen = new Set<string>();
    let cur: string | undefined = p;
    let ok = true;
    while (cur && !seen.has(cur)) {
      if (cur === n.id) {
        ok = false;
        break;
      }
      seen.add(cur);
      const next: string | undefined = map.get(cur)?.parent;
      cur = next && map.has(next) && next !== cur ? next : undefined;
    }
    parent.set(n.id, ok ? p : undefined);
  }
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const id of map.keys()) {
    const p = parent.get(id);
    if (p) {
      const list = children.get(p) ?? [];
      list.push(id);
      children.set(p, list);
    } else roots.push(id);
  }
  // map keys are already in sorted order (nodes sorted), so children/roots are sorted.
  const depth = new Map<string, number>();
  const visit = (id: string, d: number) => {
    depth.set(id, d);
    for (const c of children.get(id) ?? []) visit(c, d + 1);
  };
  for (const r of roots) visit(r, 0);
  // Nodes caught in a parent cycle whose own link was kept (unreachable from roots) — give them a depth.
  for (const id of map.keys()) if (!depth.has(id)) depth.set(id, 0);

  const linksOf = new Map<string, SystemLink[]>();
  const linkById = new Map<string, SystemLink>();
  for (const l of sortedLinks(model)) {
    linkById.set(l.id, l);
    for (const end of l.from === l.to ? [l.from] : [l.from, l.to]) {
      const list = linksOf.get(end) ?? [];
      list.push(l);
      linksOf.set(end, list);
    }
  }
  const issuesOf = new Map<string, SystemIssue[]>();
  for (const i of model.issues ?? []) {
    if (!i || !i.node) continue;
    const list = issuesOf.get(i.node) ?? [];
    list.push(i);
    issuesOf.set(i.node, list);
  }
  return { byId: map, parent, children, roots, depth, linksOf, issuesOf, linkById };
}

/** Ancestor ids, nearest first. */
export function ancestorsOf(index: SysIndex, id: string): string[] {
  const out: string[] = [];
  let p = index.parent.get(id);
  let guard = 0;
  while (p && guard++ < 256) {
    out.push(p);
    p = index.parent.get(p);
  }
  return out;
}

/** All descendant ids (depth-first, sorted per level). */
export function descendantsOf(index: SysIndex, id: string): string[] {
  const out: string[] = [];
  const stack = [...(index.children.get(id) ?? [])].reverse();
  let guard = 0;
  while (stack.length && guard++ < 1_000_000) {
    const c = stack.pop()!;
    out.push(c);
    const kids = index.children.get(c);
    if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  return out;
}

export function isAncestorOf(index: SysIndex, anc: string, id: string): boolean {
  let p = index.parent.get(id);
  let guard = 0;
  while (p && guard++ < 256) {
    if (p === anc) return true;
    p = index.parent.get(p);
  }
  return false;
}

// ------------------------------------------------------------------ link semantics

export function isIntended(l: SystemLink): boolean {
  return l.pack === MAP_PACK || l.attrs?.intended === true;
}

export type LinkStatus = 'missing' | 'confirmed' | undefined;

export function linkStatus(l: SystemLink): LinkStatus {
  const s = l.attrs?.status;
  return s === 'missing' || s === 'confirmed' ? s : undefined;
}

// ------------------------------------------------------------------ filters + view graph

export interface SysFilters {
  /** Packs switched off (their nodes and links hidden). */
  packsOff: ReadonlySet<string>;
  nodeKindsOff: ReadonlySet<string>;
  linkKindsOff: ReadonlySet<string>;
  hideInferred: boolean;
  onlyIssues: boolean;
  text: string;
}

export function emptyFilters(): SysFilters {
  return {
    packsOff: new Set(),
    nodeKindsOff: new Set(),
    linkKindsOff: new Set(),
    hideInferred: false,
    onlyIssues: false,
    text: '',
  };
}

export type Severity = 'error' | 'warn' | 'info';

const SEV_RANK: Record<Severity, number> = { error: 3, warn: 2, info: 1 };

export function maxSeverity(a: Severity | undefined, b: Severity | undefined): Severity | undefined {
  if (!a) return b;
  if (!b) return a;
  return SEV_RANK[a] >= SEV_RANK[b] ? a : b;
}

/** Per-node derived flag from the checks (see checks.ts). */
export interface NodeFlag {
  rule: string;
  severity: Severity;
  message: string;
}

export interface ViewNode {
  id: string;
  node: SystemNode;
  /** Visible parent (nearest ancestor that is shown). */
  parent?: string;
  depth: number;
  /** Drawn as a container (has visible children). */
  container: boolean;
  /** Collapsed with hidden children. */
  collapsed: boolean;
  /** Number of descendants hidden inside this collapsed node. */
  hiddenCount: number;
  /** Has children at all (in the filtered tree) — can be toggled. */
  expandable: boolean;
  /** Issues on this node (+ hidden descendants when collapsed). */
  issueCount: number;
  issueLevel?: Severity;
  /** Check flags on this node (+ hidden descendants when collapsed). */
  flags: NodeFlag[];
  flagLevel?: Severity;
  /** Text filter: node or a hidden descendant matches. */
  match: boolean;
  /** Focus views (focus.ts): box text, emphasis, and what a click does. */
  title?: string;
  sub?: string;
  tone?: 'focus' | 'more' | 'group' | 'note';
  action?: 'open' | 'more' | 'list';
}

export interface ViewEdge {
  /** `${kind}|${from}|${to}` (+ `|map` for intended links) over visible ends. */
  key: string;
  kind: string;
  from: string;
  to: string;
  links: SystemLink[];
  /** All underlying links inferred. */
  inferred: boolean;
  /** Any underlying link comes from the user map / is intended. */
  intended: boolean;
  status: LinkStatus;
  /** At least one underlying link was lifted onto a collapsed ancestor. */
  lifted: boolean;
  /** Focus views: text on the line, no arrow head (membership), dashed (a record change starts it). */
  label?: string;
  plain?: boolean;
  dashed?: boolean;
  /** Drawn weaker, with `tip` as its hover text. */
  weak?: boolean;
  tip?: string;
}

export interface ViewGraph {
  /** Containers before their children (depth-first), each level sorted by id. */
  nodes: ViewNode[];
  /** Sorted by key. */
  edges: ViewEdge[];
  /** Links between a visible node and its own visible ancestor/descendant (not drawn; listed in the panel). */
  nested: SystemLink[];
  /** Links not drawn because an end is filtered out. */
  hiddenLinks: number;
  /** Links that passed link filters (drawn, nested or internal to a collapsed node). */
  shownLinks: number;
  /** Nodes that pass the filters (visible or inside a collapsed node). */
  filteredNodes: number;
  /** Ids of nodes matching the text filter (any visibility). */
  matches: string[];
  /** Representative visible node for every filtered-in node id. */
  rep: Map<string, string>;
}

export interface ViewOptions {
  filters: SysFilters;
  collapsed: ReadonlySet<string>;
  /** Derived check flags per node id. */
  flags?: ReadonlyMap<string, readonly NodeFlag[]>;
}

export function attrText(v: AttrValue | undefined): string {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}

/** What is written in one field of a value that a pack stored as data: "op: create · fields: trackingNumber". */
function dataText(v: unknown): string {
  if (Array.isArray(v)) return v.map(dataText).join(', ');
  if (v && typeof v === 'object')
    return Object.entries(v)
      .map(([k, x]) => `${k}: ${dataText(x)}`)
      .join(' · ');
  return String(v);
}

/** An attribute as lines to read. A list of data has one line for each. */
export function attrLines(v: AttrValue | undefined): string[] {
  const plain = (x: unknown): string => {
    if (typeof x !== 'string' || !/^\s*[{[]/.test(x)) return String(x);
    try {
      return dataText(JSON.parse(x));
    } catch {
      return x;
    }
  };
  if (Array.isArray(v) && v.some((x) => typeof x === 'string' && /^\s*\{/.test(x))) return v.map(plain);
  return [Array.isArray(v) ? v.map(plain).join(', ') : v === undefined || v === null ? '' : plain(v)];
}

/** Is the text in what the part is called? What is found has the words on it, as in every Find. */
export function matchesText(n: SystemNode, q: string): boolean {
  const t = q.trim().toLowerCase();
  return !!t && (n.name || n.id).toLowerCase().includes(t);
}

export function linkPassesFilters(l: SystemLink, f: SysFilters): boolean {
  if (f.linkKindsOff.has(l.kind)) return false;
  if (f.packsOff.has(l.pack)) return false;
  if (f.hideInferred && l.confidence === 'inferred') return false;
  return true;
}

/**
 * Nodes that carry an issue or a failing / warning check flag (onlyIssues keeps these plus their
 * ancestors). Info-level flags (isolated nodes) do not count: on a real repo they are numerous.
 */
export function issueNodeIds(index: SysIndex, flags?: ReadonlyMap<string, readonly NodeFlag[]>): Set<string> {
  const out = new Set<string>();
  for (const id of index.issuesOf.keys()) if (index.byId.has(id)) out.add(id);
  if (flags) for (const [id, fl] of flags) if (fl.some((f) => f.severity !== 'info') && index.byId.has(id)) out.add(id);
  return out;
}

export function buildViewGraph(model: SystemModel, index: SysIndex, opts: ViewOptions): ViewGraph {
  const f = opts.filters;
  const flags = opts.flags;
  // 1. node filter
  let keep: Set<string> | undefined;
  if (f.onlyIssues) {
    keep = new Set<string>();
    for (const id of issueNodeIds(index, flags)) {
      keep.add(id);
      for (const a of ancestorsOf(index, id)) keep.add(a);
    }
  }
  const passes = (id: string): boolean => {
    const n = index.byId.get(id);
    if (!n) return false;
    if (f.packsOff.has(n.pack)) return false;
    if (f.nodeKindsOff.has(n.kind)) return false;
    if (keep && !keep.has(id)) return false;
    return true;
  };
  const filteredParent = (id: string): string | undefined => {
    let p = index.parent.get(id);
    let guard = 0;
    while (p && guard++ < 256) {
      if (passes(p)) return p;
      p = index.parent.get(p);
    }
    return undefined;
  };
  // 2. filtered tree
  const fParent = new Map<string, string | undefined>();
  const fChildren = new Map<string, string[]>();
  const fRoots: string[] = [];
  for (const id of index.byId.keys()) {
    if (!passes(id)) continue;
    const p = filteredParent(id);
    fParent.set(id, p);
    if (p) {
      const list = fChildren.get(p) ?? [];
      list.push(id);
      fChildren.set(p, list);
    } else fRoots.push(id);
  }
  // 3. representatives: outermost collapsed filtered ancestor, else self.
  const rep = new Map<string, string>();
  const viewNodes: ViewNode[] = [];
  const vnById = new Map<string, ViewNode>();
  const text = f.text.trim();
  const matches: string[] = [];
  const walk = (id: string, depth: number, hiddenBy: string | undefined, visParent: string | undefined) => {
    const n = index.byId.get(id)!;
    const kids = fChildren.get(id) ?? [];
    if (text && matchesText(n, text)) matches.push(id);
    if (hiddenBy) {
      rep.set(id, hiddenBy);
      const host = vnById.get(hiddenBy)!;
      host.hiddenCount++;
      const own = index.issuesOf.get(id);
      if (own?.length) {
        host.issueCount += own.length;
        for (const i of own) host.issueLevel = maxSeverity(host.issueLevel, i.severity);
      }
      const fl = flags?.get(id);
      if (fl?.length) {
        host.flags.push(...fl);
        for (const x of fl) host.flagLevel = maxSeverity(host.flagLevel, x.severity);
      }
      if (text && matchesText(n, text)) host.match = true;
      for (const c of kids) walk(c, depth + 1, hiddenBy, visParent);
      return;
    }
    const isCollapsed = kids.length > 0 && opts.collapsed.has(id);
    const own = index.issuesOf.get(id) ?? [];
    const fl = [...(flags?.get(id) ?? [])];
    let issueLevel: Severity | undefined;
    for (const i of own) issueLevel = maxSeverity(issueLevel, i.severity);
    let flagLevel: Severity | undefined;
    for (const x of fl) flagLevel = maxSeverity(flagLevel, x.severity);
    const vn: ViewNode = {
      id,
      node: n,
      parent: visParent,
      depth,
      container: kids.length > 0 && !isCollapsed,
      collapsed: isCollapsed,
      hiddenCount: 0,
      expandable: kids.length > 0,
      issueCount: own.length,
      issueLevel,
      flags: fl,
      flagLevel,
      match: !!text && matchesText(n, text),
    };
    viewNodes.push(vn);
    vnById.set(id, vn);
    rep.set(id, id);
    for (const c of kids) walk(c, depth + 1, isCollapsed ? id : undefined, id);
  };
  for (const r of fRoots) walk(r, 0, undefined, undefined);

  // 4. links
  const visAncestor = (anc: string, id: string): boolean => {
    let p = vnById.get(id)?.parent;
    let guard = 0;
    while (p && guard++ < 256) {
      if (p === anc) return true;
      p = vnById.get(p)?.parent;
    }
    return false;
  };
  const edges = new Map<string, ViewEdge>();
  const nested: SystemLink[] = [];
  let hiddenLinks = 0;
  let shownLinks = 0;
  for (const l of sortedLinks(model)) {
    if (!linkPassesFilters(l, f)) continue;
    const rf = rep.get(l.from);
    const rt = rep.get(l.to);
    if (!rf || !rt) {
      hiddenLinks++;
      continue;
    }
    shownLinks++;
    if (rf === rt) continue; // internal to a collapsed node (or a self link)
    if (visAncestor(rf, rt) || visAncestor(rt, rf)) {
      nested.push(l);
      continue;
    }
    const intended = isIntended(l);
    const key = `${l.kind}|${rf}|${rt}${intended ? '|map' : ''}`;
    let e = edges.get(key);
    if (!e) {
      e = { key, kind: l.kind, from: rf, to: rt, links: [], inferred: true, intended, status: undefined, lifted: false };
      edges.set(key, e);
    }
    e.links.push(l);
    if (l.confidence !== 'inferred') e.inferred = false;
    if (rf !== l.from || rt !== l.to) e.lifted = true;
  }
  for (const e of edges.values()) {
    if (e.intended) {
      const st = e.links.map(linkStatus);
      e.status = st.includes('missing') ? 'missing' : st.length && st.every((s) => s === 'confirmed') ? 'confirmed' : undefined;
    } else {
      e.status = e.links.some((l) => linkStatus(l) === 'missing') ? 'missing' : undefined;
    }
  }
  const edgeList = [...edges.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    nodes: viewNodes,
    edges: edgeList,
    nested,
    hiddenLinks,
    shownLinks,
    filteredNodes: fParent.size,
    matches: matches.sort(),
    rep,
  };
}

// ------------------------------------------------------------------ default collapse

/** Leaf count when the given containers are collapsed (over the unfiltered tree). */
export function visibleLeafCount(index: SysIndex, collapsed: ReadonlySet<string>): number {
  let count = 0;
  const visit = (id: string) => {
    const kids = index.children.get(id) ?? [];
    if (!kids.length || collapsed.has(id)) {
      count++;
      return;
    }
    for (const c of kids) visit(c);
  };
  for (const r of index.roots) visit(r);
  return count;
}

/**
 * Initial collapse set. Everything open when there are at most `threshold` leaves; otherwise collapse
 * containers deepest level first until the visible leaf count fits, so functions close before the apps
 * holding them, and top-level containers (systems) always stay open one level. Apps do close when their
 * functions alone exceed the threshold: left open, that many boxes fit only at an unreadable zoom.
 */
export function defaultCollapsed(index: SysIndex, threshold = 60): Set<string> {
  const collapsed = new Set<string>();
  if (visibleLeafCount(index, collapsed) <= threshold) return collapsed;
  const byDepth = new Map<number, string[]>();
  let maxDepth = 0;
  for (const [id, kids] of index.children) {
    if (!kids.length) continue;
    const d = index.depth.get(id) ?? 0;
    const list = byDepth.get(d) ?? [];
    list.push(id);
    byDepth.set(d, list);
    if (d > maxDepth) maxDepth = d;
  }
  for (let d = maxDepth; d >= 1; d--) {
    for (const id of (byDepth.get(d) ?? []).sort()) collapsed.add(id);
    if (visibleLeafCount(index, collapsed) <= threshold) break;
  }
  return collapsed;
}

/** Collapse set with every ancestor of `id` opened (so `id` becomes visible). */
export function revealIn(index: SysIndex, collapsed: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(collapsed);
  for (const a of ancestorsOf(index, id)) next.delete(a);
  return next;
}

// ------------------------------------------------------------------ display helpers

const ATTR_PRIORITY = ['route', 'host', 'url', 'eventName', 'event', 'topic', 'queue', 'table', 'object', 'port'];

/** Attrs never used as the fallback subtitle (identifiers / bookkeeping). */
const ATTR_HIDDEN: ReadonlySet<string> = new Set([
  'intended', 'status', 'universalIdentifier', 'servedPath', 'id', 'uuid',
  // other names of the same part, and what only the details explain
  'displayName', 'nameSingular', 'namePlural', 'labelSingular', 'labelPlural', 'label', 'files', 'standard', 'results',
]);

/** Small attr line under a node name: "POST /x", "cron 0 * * * *", "postgres:17", "/settings/[id]". */
export function attrLine(n: SystemNode): string {
  const a = n.attrs ?? {};
  const method = attrText(a.method);
  const path = attrText(a.path) || attrText(a.servedPath);
  if (method && path) return `${method.toUpperCase()} ${path}`;
  const sched = attrText(a.schedule) || attrText(a.cron);
  if (sched) return `cron ${sched}`;
  const image = attrText(a.image);
  if (image) return image;
  if (path) return path;
  for (const k of ATTR_PRIORITY) {
    const v = attrText(a[k]);
    if (v) return k === 'eventName' || k === 'event' ? `on ${v}` : k === 'port' ? `:${v}` : v;
  }
  const keys = Object.keys(a)
    .filter((k) => !ATTR_HIDDEN.has(k))
    .sort();
  if (keys.length) {
    const k = keys[0];
    const v = attrText(a[k]);
    return v === 'true' ? k : `${k} ${v}`;
  }
  return '';
}

export function truncateText(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max <= 1) return '…';
  return `${s.slice(0, max - 1)}…`;
}

export interface IssueGroup {
  kind: string;
  count: number;
  severity: Severity;
  issues: SystemIssue[];
}

/** Issues grouped by kind, most severe group first, then by count desc, then kind. */
export function groupIssues(issues: readonly SystemIssue[]): IssueGroup[] {
  const map = new Map<string, IssueGroup>();
  for (const i of issues ?? []) {
    if (!i) continue;
    const kind = i.kind || 'unknown';
    let g = map.get(kind);
    if (!g) {
      g = { kind, count: 0, severity: i.severity ?? 'info', issues: [] };
      map.set(kind, g);
    }
    g.count++;
    g.severity = maxSeverity(g.severity, i.severity) ?? 'info';
    g.issues.push(i);
  }
  return [...map.values()].sort(
    (a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.count - a.count || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
}

/** Kinds present in the model (sorted, well-known first in contract order). */
export function presentKinds(values: readonly string[], known: readonly string[]): string[] {
  const set = new Set(values.filter(Boolean));
  const out: string[] = [];
  for (const k of known) if (set.has(k)) out.push(k);
  for (const k of [...set].sort()) if (!known.includes(k)) out.push(k);
  return out;
}

export interface LinkGroup {
  kind: string;
  items: Array<{ link: SystemLink; other: SystemNode }>;
}

/** Group detail links by kind (sorted by kind, then other node id). */
export function groupByKind(items: ReadonlyArray<{ link: SystemLink; other: SystemNode }>): LinkGroup[] {
  const map = new Map<string, LinkGroup>();
  for (const it of items ?? []) {
    if (!it?.link) continue;
    let g = map.get(it.link.kind);
    if (!g) {
      g = { kind: it.link.kind, items: [] };
      map.set(it.link.kind, g);
    }
    g.items.push(it);
  }
  const groups = [...map.values()].sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  for (const g of groups) g.items.sort((a, b) => (a.other.id < b.other.id ? -1 : a.other.id > b.other.id ? 1 : 0));
  return groups;
}

/** Same shape as GET /api/system/node, derived from the model (fallback when the endpoint is absent). */
export function localNodeDetail(model: SystemModel, id: string, index: SysIndex = buildIndex(model)): SystemNodeDetail | undefined {
  const node = index.byId.get(id);
  if (!node) return undefined;
  const ancestors = ancestorsOf(index, id).map((a) => index.byId.get(a)!);
  const children = (index.children.get(id) ?? []).map((c) => index.byId.get(c)!);
  const placeholder = (oid: string): SystemNode => ({ id: oid, kind: 'unknown', name: oid, pack: '' });
  const outgoing: SystemNodeDetail['outgoing'] = [];
  const incoming: SystemNodeDetail['incoming'] = [];
  for (const l of index.linksOf.get(id) ?? []) {
    if (l.from === id) outgoing.push({ link: l, other: index.byId.get(l.to) ?? placeholder(l.to) });
    if (l.to === id) incoming.push({ link: l, other: index.byId.get(l.from) ?? placeholder(l.from) });
  }
  const scope = new Set([id, ...descendantsOf(index, id)]);
  const issues = (model.issues ?? []).filter((i) => i?.node && scope.has(i.node));
  return { node, ancestors, children, outgoing, incoming, issues };
}

/** The node and everything drawn inside it. */
export function visibleSubtree(view: ViewGraph, id: string): Set<string> {
  const out = new Set<string>([id]);
  // view.nodes is parent-before-child, one pass is enough.
  for (const n of view.nodes) if (n.parent && out.has(n.parent)) out.add(n.id);
  return out;
}

/**
 * Visible-graph neighbourhood of a node: the drawn edges touching it (or, for an open container,
 * anything inside it) and their other ends.
 */
export function neighbours(view: ViewGraph, id: string): { nodes: Set<string>; edges: Set<string> } {
  const inside = visibleSubtree(view, id);
  const nodes = new Set<string>();
  const edges = new Set<string>();
  for (const e of view.edges) {
    const f = inside.has(e.from);
    const g = inside.has(e.to);
    if (!f && !g) continue;
    edges.add(e.key);
    if (f && g) {
      if (e.from !== id) nodes.add(e.from);
      if (e.to !== id) nodes.add(e.to);
    } else nodes.add(f ? e.to : e.from);
  }
  return { nodes, edges };
}

// ------------------------------------------------------------------ selection

/** What the user picked: a node, one link, or a drawn edge standing for several links. */
export type Selection = { type: 'node'; id: string } | { type: 'link'; id: string } | { type: 'edge'; key: string };

/** A selection string (initialSelection prop) is a node id or a link id `kind|from|to`. */
export function resolveSelection(index: SysIndex, value: string | undefined): Selection | undefined {
  if (!value) return undefined;
  if (index.byId.has(value)) return { type: 'node', id: value };
  if (index.linkById.has(value)) return { type: 'link', id: value };
  return undefined;
}

/** The string reported through onSelectionChange (a multi-link edge has no stable id). */
export function selectionString(sel: Selection | undefined): string | undefined {
  return sel && sel.type !== 'edge' ? sel.id : undefined;
}

export interface Highlight {
  /** Drawn nodes marked as selected. */
  selected: Set<string>;
  neighbours: Set<string>;
  /** Drawn edges marked as selected. */
  edges: Set<string>;
  /** Drawn edges in the selection's neighbourhood. */
  near: Set<string>;
}

/** What to light up for a selection; undefined when nothing of it is drawn (then nothing dims). */
export function highlightFor(view: ViewGraph, index: SysIndex, sel: Selection | undefined): Highlight | undefined {
  if (!sel) return undefined;
  const h: Highlight = { selected: new Set(), neighbours: new Set(), edges: new Set(), near: new Set() };
  if (sel.type === 'node') {
    const shown = view.rep.get(sel.id);
    if (!shown) return undefined;
    h.selected.add(shown);
    const n = neighbours(view, shown);
    h.neighbours = n.nodes;
    h.near = n.edges;
    return h;
  }
  if (sel.type === 'edge') {
    const e = view.edges.find((x) => x.key === sel.key);
    if (!e) return undefined;
    h.edges.add(e.key);
    h.neighbours.add(e.from);
    h.neighbours.add(e.to);
    return h;
  }
  const l = index.linkById.get(sel.id);
  if (!l) return undefined;
  for (const e of view.edges) if (e.links.some((x) => x.id === l.id)) h.edges.add(e.key);
  for (const end of [l.from, l.to]) {
    const shown = view.rep.get(end);
    if (shown) h.neighbours.add(shown);
  }
  return h.edges.size || h.neighbours.size ? h : undefined;
}

/** Everything that leads to a box, and everything that it leads to; undefined when it is not drawn. `before` and `after`: how many boxes. */
export function pathOf(view: ViewGraph, id: string): (Highlight & { before: number; after: number }) | undefined {
  if (!view.nodes.some((n) => n.id === id)) return undefined;
  const near = new Set<string>();
  // one way only: turning round at a box would light everything that box has to do with
  const walk = (from: (e: ViewEdge) => string, to: (e: ViewEdge) => string): Set<string> => {
    const seen = new Set([id]);
    // what is added to a set while it is gone through comes too
    for (const at of seen) {
      for (const e of view.edges) {
        if (from(e) !== at) continue;
        near.add(e.key);
        seen.add(to(e));
      }
    }
    seen.delete(id);
    return seen;
  };
  const before = walk((e) => e.to, (e) => e.from);
  const after = walk((e) => e.from, (e) => e.to);
  return { selected: new Set([id]), neighbours: new Set([...before, ...after]), edges: new Set(), near, before: before.size, after: after.size };
}

/**
 * Links of a node's descendants that leave its subtree (what the canvas draws on a collapsed
 * container, but which are not the container's own links).
 */
export function crossingLinks(index: SysIndex, id: string): Array<{ link: SystemLink; inside: SystemNode; other: SystemNode; out: boolean }> {
  const inside = new Set<string>([id, ...descendantsOf(index, id)]);
  const out: Array<{ link: SystemLink; inside: SystemNode; other: SystemNode; out: boolean }> = [];
  const seen = new Set<string>();
  for (const d of inside) {
    if (d === id) continue;
    for (const l of index.linksOf.get(d) ?? []) {
      if (seen.has(l.id)) continue;
      const f = inside.has(l.from);
      const g = inside.has(l.to);
      if (f === g) continue;
      // links naming the container itself are its own links, listed separately
      if (l.from === id || l.to === id) continue;
      seen.add(l.id);
      const a = index.byId.get(f ? l.from : l.to);
      const b = index.byId.get(f ? l.to : l.from);
      if (a && b) out.push({ link: l, inside: a, other: b, out: f });
    }
  }
  return out.sort((x, y) => (x.link.id < y.link.id ? -1 : x.link.id > y.link.id ? 1 : 0));
}

/**
 * Filters relaxed just enough for `id` to be shown (used when an issue / check / panel link jumps to
 * a node that is currently filtered out). Returns the same object when nothing has to change.
 */
export function unhide(index: SysIndex, filters: SysFilters, id: string, flags?: ReadonlyMap<string, readonly NodeFlag[]>): SysFilters {
  const n = index.byId.get(id);
  if (!n) return filters;
  let next = filters;
  if (next.packsOff.has(n.pack)) next = { ...next, packsOff: without(next.packsOff, n.pack) };
  if (next.nodeKindsOff.has(n.kind)) next = { ...next, nodeKindsOff: without(next.nodeKindsOff, n.kind) };
  if (next.onlyIssues) {
    const keep = issueNodeIds(index, flags);
    const relevant = keep.has(id) || descendantsOf(index, id).some((d) => keep.has(d));
    if (!relevant) next = { ...next, onlyIssues: false };
  }
  return next;
}

export function without<T>(set: ReadonlySet<T>, v: T): Set<T> {
  const next = new Set(set);
  next.delete(v);
  return next;
}

export function toggled<T>(set: ReadonlySet<T>, v: T): Set<T> {
  const next = new Set(set);
  if (next.has(v)) next.delete(v);
  else next.add(v);
  return next;
}
