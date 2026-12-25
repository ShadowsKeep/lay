/**
 * ModelIndex + projections over a Model (see docs/DESIGN.md "src/query/index.ts" and the
 * doc comments in src/model/api.ts). Projections never re-parse code: they only read the
 * substrate. Everything here is deterministic: every list is sorted with compareStrings /
 * numeric keys and an id tie-break, and no Map/Set iteration order leaks into results.
 */
import type { Entity, EntityId, EntityKind, Evidence, Issue, IssueKind, IssueSeverity, Model, Relation, RelationKind, TypecheckInfo } from '../model/types.js';
import { ISSUE_KINDS, RELATION_KINDS, STRUCTURE_KINDS, SYMBOL_KINDS, compareEvidence, compareIssues, compareStrings, isStructureKind, isSymbolKind } from '../model/types.js';
import type {
  AggregateEdge,
  AggregateGraph,
  AggregateNode,
  AggregateRequest,
  Cycle,
  EdgeDetail,
  EntityDetail,
  EntitySummary,
  FlowNode,
  IssueCounts,
  IssueView,
  IssuesResponse,
  MetaResponse,
  PathResult,
  RelationDetail,
  RelationGroup,
  SearchHit,
  Summary,
  TableResult,
  TableRow,
  TableSortKey,
  TreeNode,
} from '../model/api.js';
import { EXTERNALS_GROUP_ID } from '../model/api.js';
import { USE_KINDS, compareIssuesBySeverity, computeDerivedIssues, isUnusedExport } from './issues.js';
import { withModelDefaults } from './normalize.js';
import { type RulesConfig, compileRules } from './rules.js';

export { EXTERNALS_GROUP_ID, USE_KINDS };
export { type DraftIssue, assignIssueIds, compareIssuesBySeverity, cycleLabel, isUnusedExport, orphanExemption } from './issues.js';
export { type CompiledRule, type LayRule, type RulesConfig, DEFAULT_RULE_KINDS, RULES_FILE, compileRules, globToRegExp, parseRules } from './rules.js';
export { normalizeModelInPlace, withModelDefaults } from './normalize.js';

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** Id of the project entity (default aggregate root, tree root). */
export const PROJECT_ID = 'project:.';

// EXTERNALS_GROUP_ID (re-exported above, defined in src/model/api.ts) is the synthetic container
// of ext:* nodes in the Map when `externals: true`. It is not an entity: entityDetail/summarize
// return a synthetic answer for it, and edgeDetail accepts it as an endpoint (every external).

/** Aggregate default kinds: everything except `exports`. */
export const DEFAULT_AGGREGATE_KINDS: readonly RelationKind[] = ['imports', 'calls', 'renders', 'references', 'extends', 'implements'];
/** Fan-in / fan-out kinds (EntityDetail definition). */
export const FAN_KINDS: readonly RelationKind[] = ['calls', 'references', 'renders', 'imports', 'extends', 'implements'];
/** Flow default kinds (call/render tree). */
export const DEFAULT_FLOW_KINDS: readonly RelationKind[] = ['calls', 'renders'];

/** Canonical kind order used for counts and the `kind` table sort. */
export const KIND_ORDER: readonly EntityKind[] = [...STRUCTURE_KINDS, ...SYMBOL_KINDS, 'external'];

/** Search tie-break order (lower first). */
const SEARCH_KIND_PRIORITY: Record<EntityKind, number> = {
  component: 0,
  function: 1,
  class: 2,
  hook: 3,
  method: 4,
  interface: 5,
  type: 6,
  enum: 7,
  variable: 8,
  file: 9,
  chunk: 10,
  package: 11,
  project: 12,
  external: 13,
};

/** Search score tiers (score == tier; ties broken by kind priority, then id). */
export const SEARCH_SCORES = {
  exactId: 2000,
  exactNameCase: 1100,
  exactName: 1000,
  prefix: 800,
  camelHump: 600,
  substring: 500,
  subsequence: 400,
  path: 200,
} as const;

const MAX_GROUP_ITEMS = 200;
const MAX_EVIDENCE_PREVIEW = 5;
const MAX_FLOW_EVIDENCE = 20;
const MAX_FLOW_NODES = 2000;
/** Files in a cycle of which the way round goes through every one. */
const MAX_CYCLE_TOUR = 60;
const MAX_EDGE_RELATIONS = 500;
/** EntityDetail.issues cap for structure entities. */
const MAX_DETAIL_ISSUES = 200;
/** IssuesResponse page size: default / max. */
const DEFAULT_ISSUES_LIMIT = 500;
const MAX_ISSUES_LIMIT = 100_000;

const CHILD_RANK: Record<EntityKind, number> = {
  project: 0,
  package: 1,
  chunk: 2,
  file: 3,
  component: 4,
  hook: 4,
  function: 4,
  class: 4,
  method: 4,
  interface: 4,
  type: 4,
  enum: 4,
  variable: 4,
  external: 5,
};

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/** Thrown for unknown entity / relation ids. The server maps it to 404. */
export class NotFoundError extends Error {
  readonly id: string;
  constructor(id: string) {
    super(`not found: ${id}`);
    this.name = 'NotFoundError';
    this.id = id;
  }
}

// ---------------------------------------------------------------------------------------------
// ModelIndex
// ---------------------------------------------------------------------------------------------

interface Stats {
  files: number;
  testFiles: number;
  symbols: number;
  loc: number;
  /** Same counts with test files (and their symbols) left out. */
  filesNT: number;
  symbolsNT: number;
  locNT: number;
}

interface SearchEntry {
  e: Entity;
  idLower: string;
  names: string[]; // original case candidates (name, qualified name)
  namesLower: string[];
  humps: string[][]; // lowercased humps per candidate
  pathLower?: string; // structure only
}

/** Optional inputs of a ModelIndex besides the model. */
export interface ModelIndexOptions {
  /** Parsed `<root>/lay.rules.json` (undefined: no rules file). Produces rule-violation issues. */
  rules?: RulesConfig;
}

interface IssueState {
  /** Analyzer + derived, deduped by id, sorted with compareIssues. */
  all: Issue[];
  /** Same, sorted by severity then position. */
  bySeverity: Issue[];
  derived: Issue[];
  /** Entity each issue is attached to (scope, else its file entity), undefined when neither exists. */
  owner: Map<Issue, EntityId | undefined>;
  /** Rolled-up counts per entity (self + descendants), all severities. */
  rolled: Map<EntityId, IssueCounts>;
  /** Same, leaving out issues attached to test files / their symbols. */
  rolledNT: Map<EntityId, IssueCounts>;
  total: IssueCounts;
}

function zeroCounts(): IssueCounts {
  return { error: 0, warn: 0, info: 0 };
}

function bumpCounts(c: IssueCounts, sev: IssueSeverity): void {
  if (sev === 'error' || sev === 'warn' || sev === 'info') c[sev]++;
}

const EMPTY_RELATIONS: readonly Relation[] = Object.freeze([]) as readonly Relation[];
const EMPTY_ENTITIES: readonly Entity[] = Object.freeze([]) as readonly Entity[];

function compareChildren(a: Entity, b: Entity): number {
  const ra = CHILD_RANK[a.kind] ?? 9;
  const rb = CHILD_RANK[b.kind] ?? 9;
  if (ra !== rb) return ra - rb;
  if (ra === 4) {
    const la = a.range?.start.line ?? Number.MAX_SAFE_INTEGER;
    const lb = b.range?.start.line ?? Number.MAX_SAFE_INTEGER;
    if (la !== lb) return la - lb;
    const ca = a.range?.start.col ?? 0;
    const cb = b.range?.start.col ?? 0;
    if (ca !== cb) return ca - cb;
    return compareStrings(a.id, b.id);
  }
  return compareStrings(a.name, b.name) || compareStrings(a.id, b.id);
}

export class ModelIndex {
  readonly model: Model;
  private readonly byId = new Map<EntityId, Entity>();
  private readonly childMap = new Map<EntityId, Entity[]>();
  private readonly outMap = new Map<EntityId, Relation[]>();
  private readonly inMap = new Map<EntityId, Relation[]>();
  private readonly relMap = new Map<string, Relation>();
  private readonly kindMap = new Map<EntityKind, Entity[]>();
  private readonly entityList: Entity[];
  private readonly relationList: Relation[];
  private statsCache?: Map<EntityId, Stats>;
  private fanInCache?: Map<EntityId, number>;
  private fanOutCache?: Map<EntityId, number>;
  private cycleCache?: Cycle[];
  private searchCache?: SearchEntry[];
  private testCache?: Map<EntityId, boolean>;
  private issueCache?: IssueState;
  /** The parsed lay.rules.json applied by this index (undefined: no rules file). */
  readonly rules?: RulesConfig;

  constructor(model: Model, opts?: ModelIndexOptions) {
    model = withModelDefaults(model);
    this.model = model;
    if (opts?.rules) this.rules = opts.rules;
    const entities = [...(model.entities ?? [])].sort((a, b) => compareStrings(a.id, b.id));
    this.entityList = [];
    for (const e of entities) {
      if (this.byId.has(e.id)) continue; // first wins (models never contain duplicates)
      this.byId.set(e.id, e);
      this.entityList.push(e);
      let list = this.kindMap.get(e.kind);
      if (!list) this.kindMap.set(e.kind, (list = []));
      list.push(e);
    }
    for (const e of this.entityList) {
      if (e.parent === undefined || e.parent === e.id || !this.byId.has(e.parent)) continue;
      let list = this.childMap.get(e.parent);
      if (!list) this.childMap.set(e.parent, (list = []));
      list.push(e);
    }
    for (const list of this.childMap.values()) list.sort(compareChildren);

    const relations = [...(model.relations ?? [])].sort((a, b) => compareStrings(a.id, b.id));
    this.relationList = [];
    for (const r of relations) {
      if (this.relMap.has(r.id)) continue;
      this.relMap.set(r.id, r);
      this.relationList.push(r);
      let out = this.outMap.get(r.from);
      if (!out) this.outMap.set(r.from, (out = []));
      out.push(r);
      let inn = this.inMap.get(r.to);
      if (!inn) this.inMap.set(r.to, (inn = []));
      inn.push(r);
    }
  }

  get(id: EntityId): Entity | undefined {
    return this.byId.get(id);
  }

  has(id: EntityId): boolean {
    return this.byId.has(id);
  }

  /** The entity, or NotFoundError. */
  require(id: EntityId): Entity {
    const e = this.byId.get(id);
    if (!e) throw new NotFoundError(id);
    return e;
  }

  summary(id: EntityId): EntitySummary {
    return toSummary(this.require(id));
  }

  /** Structure first (packages, chunks), then files, then symbols by line. Throws on unknown id. */
  children(id: EntityId): Entity[] {
    this.require(id);
    return [...this.childrenRaw(id)];
  }

  /** Nearest first. Throws on unknown id. */
  ancestors(id: EntityId): Entity[] {
    const e = this.require(id);
    const out: Entity[] = [];
    const seen = new Set<EntityId>([id]);
    let cur = e.parent;
    while (cur !== undefined && !seen.has(cur)) {
      const p = this.byId.get(cur);
      if (!p) break;
      out.push(p);
      seen.add(cur);
      cur = p.parent;
    }
    return out;
  }

  out(id: EntityId, kinds?: RelationKind[]): Relation[] {
    return filterKinds(this.outRaw(id), kinds);
  }

  in(id: EntityId, kinds?: RelationKind[]): Relation[] {
    return filterKinds(this.inRaw(id), kinds);
  }

  relation(id: string): Relation | undefined {
    return this.relMap.get(id);
  }

  /** All entities under id (not including id), depth-first in children order. Throws on unknown id. */
  descendantsOf(id: EntityId): EntityId[] {
    this.require(id);
    const out: EntityId[] = [];
    const stack: Entity[] = [...this.childrenRaw(id)].reverse();
    const seen = new Set<EntityId>([id]);
    while (stack.length) {
      const e = stack.pop()!;
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      out.push(e.id);
      const kids = this.childrenRaw(e.id);
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    return out;
  }

  // ---- extra (non-contract) helpers used by projections, server and diff ----------------

  /** Entities sorted by id (internal array: do not mutate). */
  entities(): readonly Entity[] {
    return this.entityList;
  }

  /** Relations sorted by id (internal array: do not mutate). */
  relations(): readonly Relation[] {
    return this.relationList;
  }

  /** Entities of one kind, sorted by id (internal array: do not mutate). */
  ofKind(kind: EntityKind): readonly Entity[] {
    return this.kindMap.get(kind) ?? EMPTY_ENTITIES;
  }

  /** Children in display order (internal array: do not mutate). */
  childrenRaw(id: EntityId): readonly Entity[] {
    return this.childMap.get(id) ?? EMPTY_ENTITIES;
  }

  /** Outgoing relations sorted by id (internal array: do not mutate). */
  outRaw(id: EntityId): readonly Relation[] {
    return this.outMap.get(id) ?? EMPTY_RELATIONS;
  }

  /** Incoming relations sorted by id (internal array: do not mutate). */
  inRaw(id: EntityId): readonly Relation[] {
    return this.inMap.get(id) ?? EMPTY_RELATIONS;
  }

  /**
   * files = file entities in the subtree (incl. self), symbols = symbol descendants,
   * loc = entity loc (structure: sum of files). `excludeTests` leaves test files out.
   */
  stats(id: EntityId, opts?: { excludeTests?: boolean }): { files: number; symbols: number; loc: number } {
    const s = this.allStats().get(id);
    if (!s) return { files: 0, symbols: 0, loc: 0 };
    return opts?.excludeTests ? { files: s.filesNT, symbols: s.symbolsNT, loc: s.locNT } : { files: s.files, symbols: s.symbols, loc: s.loc };
  }

  /**
   * True if the entity belongs to tests: a file tagged 'test', a symbol inside such a file,
   * or a chunk/package whose files are all tests.
   */
  isTest(id: EntityId): boolean {
    let cache = this.testCache;
    if (!cache) cache = this.testCache = new Map();
    const hit = cache.get(id);
    if (hit !== undefined) return hit;
    const v = this.computeIsTest(id);
    cache.set(id, v);
    return v;
  }

  private computeIsTest(id: EntityId): boolean {
    const e = this.byId.get(id);
    if (!e) return false;
    if (e.kind === 'external' || e.kind === 'project') return false;
    if (e.kind === 'file') return hasTag(e, 'test');
    if (isSymbolKind(e.kind)) {
      const f = this.fileEntityOf(e);
      return f ? hasTag(f, 'test') : hasTag(e, 'test');
    }
    const s = this.allStats().get(id);
    return !!s && s.files > 0 && s.testFiles === s.files;
  }

  /** The file entity a symbol lives in (walks up parents). */
  fileEntityOf(e: Entity): Entity | undefined {
    if (e.kind === 'file') return e;
    if (e.file !== undefined) {
      const f = this.byId.get(`file:${e.file}`);
      if (f) return f;
    }
    let cur = e.parent;
    const seen = new Set<EntityId>();
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const p = this.byId.get(cur);
      if (!p) return undefined;
      if (p.kind === 'file') return p;
      cur = p.parent;
    }
    return undefined;
  }

  /** Distinct other entities with incoming calls/references/renders/imports. */
  fanIn(id: EntityId): number {
    this.ensureFan();
    return this.fanInCache!.get(id) ?? 0;
  }

  /** Distinct other entities reached by outgoing calls/references/renders/imports. */
  fanOut(id: EntityId): number {
    this.ensureFan();
    return this.fanOutCache!.get(id) ?? 0;
  }

  /** File-level import cycles (cached). */
  cycles(): Cycle[] {
    if (!this.cycleCache) this.cycleCache = computeCycles(this);
    return this.cycleCache;
  }

  // ---- issues (analyzer + query-derived), computed once on first use -----------------------

  /** True when a lay.rules.json was found and loaded (even when it reported problems). */
  get hasRules(): boolean {
    return this.rules !== undefined;
  }

  /** Problems of the rules file (empty when none or no file). */
  rulesErrors(): string[] {
    return this.rules ? [...this.rules.errors] : [];
  }

  /** Analyzer + derived issues sorted with compareIssues (internal array: do not mutate). */
  allIssues(): readonly Issue[] {
    return this.issueState().all;
  }

  /** All issues sorted by severity (error, warn, info), then position (internal array: do not mutate). */
  issuesBySeverity(): readonly Issue[] {
    return this.issueState().bySeverity;
  }

  /** Query-derived issues only: import-cycle, orphan-file, unused-export, rule-violation. */
  derivedIssues(): readonly Issue[] {
    return this.issueState().derived;
  }

  /** Per-severity counts over every issue. */
  totalIssueCounts(): IssueCounts {
    return { ...this.issueState().total };
  }

  /** Rolled-up counts of issues inside the entity (self + descendants). `excludeTests` leaves out issues in test files. */
  issueCounts(id: EntityId, opts?: { excludeTests?: boolean }): IssueCounts {
    const st = this.issueState();
    const c = (opts?.excludeTests ? st.rolledNT : st.rolled).get(id);
    return c ? { ...c } : zeroCounts();
  }

  /** The entity an issue is attached to: its scope when it exists, else its file entity. */
  issueOwner(issue: Issue): EntityId | undefined {
    const st = this.issueState();
    return st.owner.has(issue) ? st.owner.get(issue) : this.resolveIssueOwner(issue);
  }

  /**
   * Issues inside the entity (self + descendants), sorted by severity then position. Issues whose
   * scope and file are both unknown to the model belong to the root (project) only.
   */
  issuesUnder(id: EntityId): Issue[] {
    const st = this.issueState();
    const root = this.byId.has(PROJECT_ID) ? PROJECT_ID : undefined;
    const out: Issue[] = [];
    const memo = new Map<EntityId, boolean>();
    for (const i of st.bySeverity) {
      const o = st.owner.get(i) ?? root;
      if (o !== undefined && this.isWithin(o, id, memo)) out.push(i);
    }
    return out;
  }

  private isWithin(start: EntityId, id: EntityId, memo: Map<EntityId, boolean>): boolean {
    const hit = memo.get(start);
    if (hit !== undefined) return hit;
    const path: EntityId[] = [];
    let cur: EntityId | undefined = start;
    let result = false;
    const seen = new Set<EntityId>();
    while (cur !== undefined && !seen.has(cur)) {
      if (cur === id) {
        result = true;
        break;
      }
      const m = memo.get(cur);
      if (m !== undefined) {
        result = m;
        break;
      }
      seen.add(cur);
      path.push(cur);
      cur = this.byId.get(cur)?.parent;
    }
    for (const p of path) memo.set(p, result);
    return result;
  }

  private resolveIssueOwner(issue: Issue): EntityId | undefined {
    if (typeof issue.scope === 'string' && this.byId.has(issue.scope)) return issue.scope;
    const f = `file:${issue.file}`;
    return this.byId.has(f) ? f : undefined;
  }

  private issueState(): IssueState {
    if (this.issueCache) return this.issueCache;
    const derived = computeDerivedIssues(this, compileRules(this.rules));
    const seen = new Set<string>();
    const all: Issue[] = [];
    for (const i of [...(this.model.issues ?? []), ...derived]) {
      if (!i || typeof i.id !== 'string' || seen.has(i.id)) continue; // first wins (analyzer before derived)
      seen.add(i.id);
      all.push(i);
    }
    all.sort(compareIssues);
    const bySeverity = [...all].sort(compareIssuesBySeverity);
    const owner = new Map<Issue, EntityId | undefined>();
    const rolled = new Map<EntityId, IssueCounts>();
    const rolledNT = new Map<EntityId, IssueCounts>();
    const total = zeroCounts();
    const root = this.byId.has(PROJECT_ID) ? PROJECT_ID : undefined;
    const bump = (m: Map<EntityId, IssueCounts>, id: EntityId, sev: IssueSeverity): void => {
      let c = m.get(id);
      if (!c) m.set(id, (c = zeroCounts()));
      bumpCounts(c, sev);
    };
    for (const i of all) {
      bumpCounts(total, i.severity);
      const o = this.resolveIssueOwner(i);
      owner.set(i, o);
      const inTest = o !== undefined && this.isTest(o);
      let cur: EntityId | undefined = o ?? root;
      const visited = new Set<EntityId>();
      while (cur !== undefined && !visited.has(cur)) {
        visited.add(cur);
        bump(rolled, cur, i.severity);
        if (!inTest) bump(rolledNT, cur, i.severity);
        cur = this.byId.get(cur)?.parent;
      }
    }
    this.issueCache = { all, bySeverity, derived, owner, rolled, rolledNT, total };
    return this.issueCache;
  }

  /** @internal */
  searchEntries(): SearchEntry[] {
    if (!this.searchCache) {
      this.searchCache = this.entityList.map((e) => {
        const names = [e.name];
        if (isSymbolKind(e.kind)) {
          const hash = e.id.indexOf('#');
          const qualified = hash >= 0 ? e.id.slice(hash + 1) : '';
          if (qualified && qualified !== e.name) names.push(qualified);
        }
        const entry: SearchEntry = {
          e,
          idLower: e.id.toLowerCase(),
          names,
          namesLower: names.map((n) => n.toLowerCase()),
          humps: names.map((n) => splitHumps(n).map((h) => h.toLowerCase())),
        };
        if (isStructureKind(e.kind)) entry.pathLower = (e.file ?? '').toLowerCase();
        return entry;
      });
    }
    return this.searchCache;
  }

  private allStats(): Map<EntityId, Stats> {
    if (this.statsCache) return this.statsCache;
    const cache = new Map<EntityId, Stats>();
    const visiting = new Set<EntityId>();
    const compute = (e: Entity): Stats => {
      const hit = cache.get(e.id);
      if (hit) return hit;
      if (visiting.has(e.id)) return { files: 0, testFiles: 0, symbols: 0, loc: 0, filesNT: 0, symbolsNT: 0, locNT: 0 };
      visiting.add(e.id);
      const selfTest = e.kind === 'file' && hasTag(e, 'test');
      let files = e.kind === 'file' ? 1 : 0;
      let testFiles = selfTest ? 1 : 0;
      let symbols = 0;
      let childLoc = 0;
      let filesNT = e.kind === 'file' && !selfTest ? 1 : 0;
      let symbolsNT = 0;
      let childLocNT = 0;
      for (const c of this.childrenRaw(e.id)) {
        const s = compute(c);
        const isStruct = c.kind === 'file' || c.kind === 'chunk' || c.kind === 'package';
        files += s.files;
        testFiles += s.testFiles;
        symbols += s.symbols + (isSymbolKind(c.kind) ? 1 : 0);
        filesNT += s.filesNT;
        symbolsNT += s.symbolsNT + (isSymbolKind(c.kind) ? 1 : 0);
        if (isStruct) {
          childLoc += s.loc;
          childLocNT += s.locNT;
        }
      }
      const isContainer = e.kind === 'project' || e.kind === 'package' || e.kind === 'chunk';
      const loc = e.loc ?? (isContainer ? childLoc : 0);
      let locNT = loc;
      if (selfTest) {
        symbolsNT = 0;
        locNT = 0;
      } else if (isContainer && testFiles > 0) locNT = childLocNT;
      const s: Stats = { files, testFiles, symbols, loc, filesNT, symbolsNT, locNT };
      visiting.delete(e.id);
      cache.set(e.id, s);
      return s;
    };
    for (const e of this.entityList) compute(e);
    this.statsCache = cache;
    return cache;
  }

  private ensureFan(): void {
    if (this.fanInCache && this.fanOutCache) return;
    const fanKinds = new Set<RelationKind>(FAN_KINDS);
    const ins = new Map<EntityId, Set<EntityId>>();
    const outs = new Map<EntityId, Set<EntityId>>();
    const put = (map: Map<EntityId, Set<EntityId>>, at: EntityId, other: EntityId): void => {
      const known = map.get(at);
      if (known) known.add(other);
      else map.set(at, new Set([other]));
    };
    const foldersOf = new Map<EntityId, EntityId[]>();
    const folders = (id: EntityId): EntityId[] => {
      let list = foldersOf.get(id);
      if (!list) foldersOf.set(id, (list = this.has(id) ? this.ancestors(id).flatMap((a) => (a.kind === 'chunk' || a.kind === 'package' ? [a.id] : [])) : []));
      return list;
    };
    const fileOf = (id: EntityId): EntityId => {
      const e = this.get(id);
      return (e && this.fileEntityOf(e)?.id) ?? id;
    };
    for (const r of this.relationList) {
      if (!fanKinds.has(r.kind) || r.from === r.to) continue;
      put(outs, r.from, r.to);
      put(ins, r.to, r.from);
      // a folder is used by the files outside it, and uses those
      const [from, to] = [folders(r.from), folders(r.to)];
      for (const f of to) if (!from.includes(f)) put(ins, f, fileOf(r.from));
      for (const f of from) if (!to.includes(f)) put(outs, f, fileOf(r.to));
    }
    this.fanInCache = new Map([...ins].map(([k, v]) => [k, v.size]));
    this.fanOutCache = new Map([...outs].map(([k, v]) => [k, v.size]));
  }
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

function filterKinds(list: readonly Relation[], kinds?: RelationKind[]): Relation[] {
  if (!kinds || kinds.length === 0) return [...list];
  const set = new Set(kinds);
  return list.filter((r) => set.has(r.kind));
}

function hasTag(e: Entity, tag: string): boolean {
  return !!e.tags && e.tags.includes(tag);
}

function clampInt(v: number | undefined, def: number, min: number, max: number): number {
  if (v === undefined || v === null || !Number.isFinite(v)) return def;
  return Math.max(min, Math.min(max, Math.trunc(v)));
}

/** Compact reference used in every payload. Optional fields are omitted when absent. */
export function toSummary(e: Entity): EntitySummary {
  const s: EntitySummary = { id: e.id, kind: e.kind, name: e.name };
  if (e.file !== undefined) s.file = e.file;
  if (e.range) s.line = e.range.start.line;
  if (e.exported !== undefined) s.exported = e.exported;
  return s;
}

function externalsGroupSummary(): EntitySummary {
  return { id: EXTERNALS_GROUP_ID, kind: 'external', name: 'Outside packages' };
}

/** Summary for an id that should exist; falls back to a stub derived from the id prefix. */
function summaryOrStub(ix: ModelIndex, id: EntityId): EntitySummary {
  const e = ix.get(id);
  if (e) return toSummary(e);
  if (id === EXTERNALS_GROUP_ID) return externalsGroupSummary();
  return stubSummary(id);
}

/** Summary from a raw id when no entity is available (e.g. diff of a dangling relation end). */
export function stubSummary(id: EntityId): EntitySummary {
  const colon = id.indexOf(':');
  const prefix = colon > 0 ? id.slice(0, colon) : '';
  const rest = colon > 0 ? id.slice(colon + 1) : id;
  let kind: EntityKind = 'variable';
  let name = rest;
  let file: string | undefined;
  if (prefix === 'ext') kind = 'external';
  else if (prefix === 'file') {
    kind = 'file';
    file = rest;
    name = rest.slice(rest.lastIndexOf('/') + 1);
  } else if (prefix === 'chunk' || prefix === 'package' || prefix === 'project') {
    kind = prefix;
    file = prefix === 'project' ? '' : rest;
  } else if (prefix === 'sym') {
    const hash = rest.indexOf('#');
    file = hash >= 0 ? rest.slice(0, hash) : undefined;
    const q = hash >= 0 ? rest.slice(hash + 1) : rest;
    name = q.slice(q.lastIndexOf('.') + 1);
  }
  const s: EntitySummary = { id, kind, name };
  if (file !== undefined) s.file = file;
  return s;
}

function kindCounts<T>(order: readonly T[], counts: Map<T, number>): Partial<Record<string, number>> {
  const out: Partial<Record<string, number>> = {};
  for (const k of order) {
    const n = counts.get(k);
    if (n) out[k as unknown as string] = n;
  }
  return out;
}

function firstEvidenceCompare(a: Relation, b: Relation): number {
  const ea = a.evidence[0];
  const eb = b.evidence[0];
  if (ea && eb) {
    const c = compareEvidence(ea, eb);
    if (c) return c;
  } else if (ea || eb) {
    return ea ? -1 : 1;
  }
  return compareStrings(a.id, b.id);
}

function byEvidenceCountDesc(a: Relation, b: Relation): number {
  return b.evidence.length - a.evidence.length || compareStrings(a.id, b.id);
}

function viaOf(r: Relation, maxEvidence: number): { relationId: string; kind: RelationKind; evidence: Evidence[]; total?: number } {
  return { relationId: r.id, kind: r.kind, evidence: r.evidence.slice(0, maxEvidence), ...(r.evidence.length > maxEvidence ? { total: r.evidence.length } : {}) };
}

// ---------------------------------------------------------------------------------------------
// meta / tree
// ---------------------------------------------------------------------------------------------

export function meta(ix: ModelIndex, extra: { revision: number; watching: boolean; hasDiff: boolean; refreshing?: boolean; refreshFailed?: string }): MetaResponse {
  const m = ix.model;
  const entityCounts = new Map<EntityKind, number>();
  for (const k of KIND_ORDER) entityCounts.set(k, ix.ofKind(k).length);
  const relCounts = new Map<RelationKind, number>();
  for (const r of ix.relations()) relCounts.set(r.kind, (relCounts.get(r.kind) ?? 0) + 1);
  const counts = kindCounts(KIND_ORDER, entityCounts) as MetaResponse['counts'];
  counts.relations = ix.relations().length;
  const res: MetaResponse = {
    rootName: m.rootName,
    root: m.root,
    generatedAt: m.generatedAt,
    toolVersion: m.tool?.version ?? '',
    revision: extra.revision,
    watching: extra.watching,
    hasDiff: extra.hasDiff,
    refreshing: extra.refreshing ?? false,
    ...(extra.refreshFailed ? { refreshFailed: extra.refreshFailed } : {}),
    counts,
    relationCounts: kindCounts(RELATION_KINDS, relCounts) as MetaResponse['relationCounts'],
    diagnostics: m.diagnostics ?? [],
    issueCounts: ix.totalIssueCounts(),
    typecheck: typecheckOf(m),
    dependenciesInstalled: m.dependenciesInstalled ?? true,
    hasRules: ix.hasRules,
  };
  if (m.source !== undefined) res.source = m.source;
  return res;
}

function typecheckOf(m: Model): TypecheckInfo {
  const t = m.typecheck;
  return t && typeof t === 'object' ? { ...t } : { enabled: false };
}

/** Error + warn part of rolled-up counts, or undefined when there are none (TreeNode/AggregateNode.issues). */
function badgeCounts(c: IssueCounts): IssueCounts | undefined {
  return c.error + c.warn > 0 ? { error: c.error, warn: c.warn, info: 0 } : undefined;
}

function toTreeNode(ix: ModelIndex, e: Entity): TreeNode {
  const s = ix.stats(e.id);
  const n: TreeNode = {
    id: e.id,
    kind: e.kind,
    name: e.name,
    files: s.files,
    symbols: s.symbols,
    loc: s.loc,
    hasChildren: ix.childrenRaw(e.id).length > 0,
  };
  if (e.exported !== undefined) n.exported = e.exported;
  if (e.tags && e.tags.length) n.tags = [...e.tags];
  const badge = badgeCounts(ix.issueCounts(e.id));
  if (badge) n.issues = badge;
  return n;
}

/** Children for the tree pane. Omit parentId for the project's children. */
export function tree(ix: ModelIndex, parentId?: EntityId): TreeNode[] {
  if (parentId === undefined || parentId === '') {
    if (ix.has(PROJECT_ID)) return ix.childrenRaw(PROJECT_ID).map((e) => toTreeNode(ix, e));
    // No project entity (unusual model): top-level non-external entities.
    return ix
      .entities()
      .filter((e) => e.kind !== 'external' && (e.parent === undefined || !ix.has(e.parent)))
      .sort(compareChildren)
      .map((e) => toTreeNode(ix, e));
  }
  ix.require(parentId);
  return ix.childrenRaw(parentId).map((e) => toTreeNode(ix, e));
}

// ---------------------------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------------------------

/** Split an identifier / file name into camel humps: "fetchUser" -> ["fetch","User"], "HTTPServer" -> ["HTTP","Server"]. */
export function splitHumps(name: string): string[] {
  return name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g) ?? [];
}

/**
 * Camel-hump match: the query (lowercase) must start at the first hump, may continue inside
 * the current hump or jump to the start of any later hump. Backtracking, case-insensitive.
 * "fu"/"fetus" match ["fetch","user"]; "fs" matches ["fetch","user","settings"].
 */
export function camelHumpMatch(qLower: string, humpsLower: string[]): boolean {
  if (!qLower || humpsLower.length === 0) return false;
  if (humpsLower[0][0] !== qLower[0]) return false;
  const memo = new Set<string>(); // failed states
  const n = humpsLower.length;
  const rec = (qi: number, hi: number, ci: number): boolean => {
    if (qi === qLower.length) return true;
    const key = `${qi},${hi},${ci}`;
    if (memo.has(key)) return false;
    const ch = qLower[qi];
    const hump = humpsLower[hi];
    if (ci < hump.length && hump[ci] === ch && rec(qi + 1, hi, ci + 1)) return true;
    for (let h = hi + 1; h < n; h++) {
      if (humpsLower[h][0] === ch && rec(qi + 1, h, 1)) return true;
    }
    memo.add(key);
    return false;
  };
  return rec(1, 0, 1);
}

function isSubsequence(q: string, s: string): boolean {
  let i = 0;
  for (let j = 0; j < s.length && i < q.length; j++) if (s[j] === q[i]) i++;
  return i === q.length;
}

function scoreEntry(entry: SearchEntry, q: string, ql: string): number {
  if (entry.idLower === ql) return SEARCH_SCORES.exactId;
  let best = 0;
  for (let i = 0; i < entry.names.length; i++) {
    const n = entry.names[i];
    const nl = entry.namesLower[i];
    let s = 0;
    if (nl === ql) s = n === q ? SEARCH_SCORES.exactNameCase : SEARCH_SCORES.exactName;
    else if (nl.startsWith(ql)) s = SEARCH_SCORES.prefix;
    else if (camelHumpMatch(ql, entry.humps[i])) s = SEARCH_SCORES.camelHump;
    else if (nl.includes(ql)) s = SEARCH_SCORES.substring;
    else if (isSubsequence(ql, nl)) s = SEARCH_SCORES.subsequence;
    if (s > best) best = s;
  }
  if (best === 0 && entry.pathLower !== undefined && (entry.pathLower.includes(ql) || entry.idLower.includes(ql))) {
    best = SEARCH_SCORES.path;
  }
  return best;
}

/** Disambiguation label: file path for symbols (+ "#Class" for methods), dir/path for structure. */
export function contextLabel(ix: ModelIndex, e: Entity): string {
  if (e.kind === 'external') return 'external';
  if (e.kind === 'project') return '.';
  if (isSymbolKind(e.kind)) {
    const file = e.file ?? ix.fileEntityOf(e)?.file ?? '';
    const parent = e.parent !== undefined ? ix.get(e.parent) : undefined;
    if (parent && isSymbolKind(parent.kind)) return `${file}#${parent.name}`;
    return file;
  }
  return e.file === undefined || e.file === '' ? '.' : e.file;
}

export function search(ix: ModelIndex, q: string, opts?: { kinds?: EntityKind[]; limit?: number }): SearchHit[] {
  const query = (q ?? '').trim();
  if (!query) return [];
  const ql = query.toLowerCase();
  const words = query.split(/\s+/);
  const kinds = opts?.kinds && opts.kinds.length ? new Set(opts.kinds) : undefined;
  const limit = clampInt(opts?.limit, 50, 1, 1000);
  const hits: Array<{ e: Entity; score: number }> = [];
  for (const entry of ix.searchEntries()) {
    if (kinds && !kinds.has(entry.e.kind)) continue;
    // of more than one word, each must be found, in any order
    let score = scoreEntry(entry, query, ql);
    if (!score && words.length > 1) for (const w of words) if (!(score = Math.min(score || Infinity, scoreEntry(entry, w, w.toLowerCase())))) break;
    if (score > 0) hits.push({ e: entry.e, score });
  }
  hits.sort(
    (a, b) =>
      b.score - a.score ||
      (SEARCH_KIND_PRIORITY[a.e.kind] ?? 99) - (SEARCH_KIND_PRIORITY[b.e.kind] ?? 99) ||
      compareStrings(a.e.id, b.e.id),
  );
  return hits.slice(0, limit).map((h) => ({ entity: toSummary(h.e), score: h.score, context: contextLabel(ix, h.e) }));
}

// ---------------------------------------------------------------------------------------------
// entity / relation detail
// ---------------------------------------------------------------------------------------------

export function entityDetail(ix: ModelIndex, id: EntityId): EntityDetail {
  if (id === EXTERNALS_GROUP_ID && !ix.has(id)) return externalsGroupDetail(ix);
  const e = ix.require(id);
  const relations: RelationGroup[] = [];
  for (const kind of RELATION_KINDS) {
    for (const direction of ['out', 'in'] as const) {
      const all = direction === 'out' ? ix.outRaw(id) : ix.inRaw(id);
      const rels = all.filter((r) => r.kind === kind);
      if (rels.length === 0) continue;
      rels.sort(byEvidenceCountDesc);
      relations.push({
        kind,
        direction,
        total: rels.length,
        items: rels.slice(0, MAX_GROUP_ITEMS).map((r) => {
          const item: RelationGroup['items'][number] = {
            relationId: r.id,
            other: summaryOrStub(ix, direction === 'out' ? r.to : r.from),
            evidenceCount: r.evidence.length,
            evidence: r.evidence.slice(0, MAX_EVIDENCE_PREVIEW),
          };
          if (r.attrs) item.attrs = { ...r.attrs };
          return item;
        }),
      });
    }
  }
  const under = ix.issuesUnder(id);
  return {
    entity: e,
    ancestors: ix.ancestors(id).map(toSummary),
    children: ix.childrenRaw(id).map(toSummary),
    relations,
    fanIn: ix.fanIn(id),
    fanOut: ix.fanOut(id),
    issues: (isStructureKind(e.kind) ? under.slice(0, MAX_DETAIL_ISSUES) : under).map((i) => issueView(ix, i)),
    issueCounts: ix.issueCounts(id),
    ...(ix.isTest(id) ? { test: true } : {}),
  };
}

/** Synthetic detail for the Map's externals group: its children are every external. */
function externalsGroupDetail(ix: ModelIndex): EntityDetail {
  const exts = ix.ofKind('external');
  let fanIn = 0;
  const users = new Set<EntityId>();
  for (const x of exts) for (const r of ix.inRaw(x.id)) if (FAN_KINDS.includes(r.kind) && r.from !== r.to) users.add(r.from);
  fanIn = users.size;
  return {
    entity: { id: EXTERNALS_GROUP_ID, kind: 'external', name: 'Outside packages' },
    ancestors: [],
    children: exts.map(toSummary),
    relations: [],
    fanIn,
    fanOut: 0,
    issues: [],
    issueCounts: zeroCounts(),
  };
}

export function relationDetail(ix: ModelIndex, id: string): RelationDetail {
  const r = ix.relation(id);
  if (!r) throw new NotFoundError(id);
  return { relation: r, from: summaryOrStub(ix, r.from), to: summaryOrStub(ix, r.to) };
}

// ---------------------------------------------------------------------------------------------
// aggregate (Map) / edge detail
// ---------------------------------------------------------------------------------------------

interface Frontier {
  rootId: EntityId;
  /** Visible nodes, depth-first in tree order (containers before their children). */
  nodes: AggregateNode[];
  visible: Map<EntityId, AggregateNode>;
  /** Nearest visible ancestor-or-self of an entity (externals: themselves when enabled), or null. */
  liftEnd: (id: EntityId) => EntityId | null;
  /** Children left out because of `maxNodes`, and how many each container lost. */
  dropped: Set<EntityId>;
  /** The limit as a number: Infinity when there is none. */
  max: number;
}

/** The limit of a request as a number: unset, 0 or anything that is not a positive number means no limit. */
function nodeLimit(maxNodes: number | undefined): number {
  return typeof maxNodes === 'number' && maxNodes > 0 && Number.isFinite(maxNodes) ? Math.floor(maxNodes) : Infinity;
}

/** Packages always shown when a limit is on, however full the map is. */
const MIN_EXTERNALS = 20;

/** The Map's visible frontier for a request plus the lifting function (shared by aggregate and edgeDetail). */
function buildFrontier(ix: ModelIndex, req: { root?: EntityId; expanded?: EntityId[]; externals?: boolean; hideTests?: boolean; maxNodes?: number }): Frontier {
  const rootId = req?.root || PROJECT_ID;
  ix.require(rootId);
  const externals = !!req?.externals;
  const hideTests = !!req?.hideTests;
  const expandedSet = new Set<EntityId>(req?.expanded ?? []);
  const hidden = (e: Entity): boolean => hideTests && ix.isTest(e.id);
  const visibleKids = (id: EntityId): Entity[] => ix.childrenRaw(id).filter((c) => !hidden(c));

  // 0. With a limit, choose what is drawn level by level, so the parts near the top always come first; inside a
  //    container the ones with broken links come before the rest. Without a limit everything is drawn.
  const max = nodeLimit(req?.maxNodes);
  const dropped = new Set<EntityId>();
  const lost = new Map<EntityId, number>();
  const drawn = new Map<EntityId, Set<EntityId>>();
  if (max !== Infinity) {
    let used = 0;
    for (let level: EntityId[] = [rootId]; level.length > 0; ) {
      const next: EntityId[] = [];
      for (const parentId of level) {
        const kids = visibleKids(parentId);
        let take = kids;
        if (used + kids.length > max) {
          const room = Math.max(0, max - used);
          const ranked = kids
            .map((c, i) => ({ c, i, broken: badgeCounts(ix.issueCounts(c.id, { excludeTests: hideTests })) ? 0 : 1 }))
            .sort((a, b) => a.broken - b.broken || a.i - b.i)
            .slice(0, room);
          const keep = new Set(ranked.map((r) => r.c.id));
          take = kids.filter((c) => keep.has(c.id));
          for (const c of kids) if (!keep.has(c.id)) dropped.add(c.id);
          if (take.length < kids.length) lost.set(parentId, kids.length - take.length);
        }
        used += take.length;
        drawn.set(parentId, new Set(take.map((c) => c.id)));
        for (const c of take) if (expandedSet.has(c.id) && visibleKids(c.id).length > 0) next.push(c.id);
      }
      level = next;
    }
  }
  const drawnKids = (id: EntityId): Entity[] => (max === Infinity ? visibleKids(id) : visibleKids(id).filter((c) => drawn.get(id)?.has(c.id)));

  // 1. Visible frontier, depth-first in tree order (containers before their children).
  const nodes: AggregateNode[] = [];
  const visible = new Map<EntityId, AggregateNode>();
  const addChildren = (parentId: EntityId, container: EntityId | undefined): void => {
    for (const c of drawnKids(parentId)) {
      const kids = visibleKids(c.id);
      const expanded = kids.length > 0 && expandedSet.has(c.id);
      const s = ix.stats(c.id, { excludeTests: hideTests });
      const node: AggregateNode = {
        id: c.id,
        kind: c.kind,
        name: c.name,
        expanded,
        expandable: kids.length > 0,
        files: s.files,
        symbols: s.symbols,
        loc: s.loc,
        degreeIn: 0,
        degreeOut: 0,
      };
      if (container !== undefined) node.container = container;
      const badge = badgeCounts(ix.issueCounts(c.id, { excludeTests: hideTests }));
      if (badge) node.issues = badge;
      const left = lost.get(c.id);
      if (left) node.hiddenChildren = left;
      nodes.push(node);
      visible.set(c.id, node);
      if (expanded) addChildren(c.id, c.id);
    }
  };
  addChildren(rootId, undefined);

  // 2. Lift every relation to the nearest visible ancestor-or-self on both sides.
  const repCache = new Map<EntityId, EntityId | null>();
  const rep = (id: EntityId): EntityId | null => {
    if (visible.has(id)) return id;
    const hit = repCache.get(id);
    if (hit !== undefined) return hit;
    const path: EntityId[] = [];
    let cur: EntityId | undefined = id;
    let result: EntityId | null = null;
    const seen = new Set<EntityId>();
    while (cur !== undefined) {
      if (dropped.has(cur)) break; // not drawn: neither is anything inside it, and nothing stands in for it
      if (visible.has(cur)) {
        result = cur;
        break;
      }
      const cached = repCache.get(cur);
      if (cached !== undefined) {
        result = cached;
        break;
      }
      if (seen.has(cur)) break;
      seen.add(cur);
      path.push(cur);
      cur = ix.get(cur)?.parent;
    }
    for (const p of path) repCache.set(p, result);
    return result;
  };
  const liftEnd = (id: EntityId): EntityId | null => {
    const e = ix.get(id);
    if (!e) return null;
    if (e.kind === 'external') return externals ? e.id : null;
    if (hideTests && ix.isTest(id)) return null;
    return rep(id);
  };
  return { rootId, nodes, visible, liftEnd, dropped, max };
}

export function aggregate(ix: ModelIndex, req: AggregateRequest): AggregateGraph {
  const { rootId, nodes, visible, liftEnd, dropped, max } = buildFrontier(ix, req);
  const kinds = new Set<RelationKind>(req?.kinds ?? DEFAULT_AGGREGATE_KINDS);

  interface Acc {
    from: EntityId;
    to: EntityId;
    kinds: Map<RelationKind, number>;
    weight: number;
    evidenceCount: number;
  }
  const acc = new Map<string, Acc>();
  const extUsed = new Set<EntityId>();
  for (const r of ix.relations()) {
    if (!kinds.has(r.kind)) continue;
    const a = liftEnd(r.from);
    if (a === null) continue;
    const b = liftEnd(r.to);
    if (b === null || a === b) continue;
    const key = `${a}->${b}`;
    let x = acc.get(key);
    if (!x) acc.set(key, (x = { from: a, to: b, kinds: new Map(), weight: 0, evidenceCount: 0 }));
    x.kinds.set(r.kind, (x.kinds.get(r.kind) ?? 0) + 1);
    x.weight += 1;
    x.evidenceCount += r.evidence.length;
    if (!visible.has(a)) extUsed.add(a);
    if (!visible.has(b)) extUsed.add(b);
  }

  // 2b. With a limit, only the most used packages are drawn (at least MIN_EXTERNALS); links to the rest go too.
  let hiddenExternals = 0;
  const room = Math.max(MIN_EXTERNALS, max - nodes.length);
  if (max !== Infinity && extUsed.size > room) {
    const use = new Map<EntityId, number>();
    for (const x of acc.values()) for (const end of [x.from, x.to]) if (extUsed.has(end)) use.set(end, (use.get(end) ?? 0) + x.weight);
    const keep = new Set([...extUsed].sort((a, b) => (use.get(b) ?? 0) - (use.get(a) ?? 0) || compareStrings(a, b)).slice(0, room));
    for (const [key, x] of acc) {
      if ((extUsed.has(x.from) && !keep.has(x.from)) || (extUsed.has(x.to) && !keep.has(x.to))) acc.delete(key);
    }
    hiddenExternals = extUsed.size - keep.size;
    for (const id of [...extUsed]) if (!keep.has(id)) extUsed.delete(id);
  }

  // 3. Externals as a synthetic top-level container.
  if (extUsed.size > 0) {
    const group: AggregateNode = {
      id: EXTERNALS_GROUP_ID,
      kind: 'external',
      name: 'Outside packages',
      expanded: true,
      expandable: false,
      files: 0,
      symbols: 0,
      loc: 0,
      degreeIn: 0,
      degreeOut: 0,
      synthetic: true,
    };
    nodes.push(group);
    visible.set(group.id, group);
    for (const id of [...extUsed].sort(compareStrings)) {
      const e = ix.get(id)!;
      const n: AggregateNode = {
        id,
        kind: e.kind,
        name: e.name,
        container: EXTERNALS_GROUP_ID,
        expanded: false,
        expandable: false,
        files: 0,
        symbols: 0,
        loc: 0,
        degreeIn: 0,
        degreeOut: 0,
      };
      nodes.push(n);
      visible.set(id, n);
    }
  }

  // 4. Edges, sorted by id; mutual flags and degrees.
  const edges: AggregateEdge[] = [...acc.keys()].sort(compareStrings).map((key) => {
    const x = acc.get(key)!;
    return {
      id: key,
      from: x.from,
      to: x.to,
      kinds: kindCounts(RELATION_KINDS, x.kinds) as AggregateEdge['kinds'],
      weight: x.weight,
      evidenceCount: x.evidenceCount,
      mutual: acc.has(`${x.to}->${x.from}`),
    };
  });
  for (const ed of edges) {
    visible.get(ed.from)!.degreeOut++;
    visible.get(ed.to)!.degreeIn++;
  }
  const hidden = dropped.size + hiddenExternals;
  return { root: rootId, nodes, edges, ...(hidden > 0 ? { hidden } : {}) };
}

/** Subtree (incl. self) of an endpoint; the externals group stands for every external. */
function endpointSet(ix: ModelIndex, id: EntityId): Set<EntityId> {
  if (id === EXTERNALS_GROUP_ID && !ix.has(id)) return new Set(ix.ofKind('external').map((e) => e.id));
  ix.require(id);
  return new Set([id, ...ix.descendantsOf(id)]);
}

/**
 * Underlying relations of one aggregate edge.
 *
 * Exact mode (optional `expanded`, and `root`, as sent to aggregate): a relation belongs to the
 * edge iff it lifts onto exactly (from, to) for that frontier, so `total` equals the edge weight.
 *
 * Contract mode (no `expanded`): relations whose `from` lies in from's subtree and whose `to`
 * lies in to's subtree; when one endpoint is an ancestor of the other, the container side matches
 * only relations attached to the container itself. This over-counts when an endpoint is itself
 * an expanded file/class that carries relations of its own (its descendants are drawn separately).
 */
export function edgeDetail(
  ix: ModelIndex,
  from: EntityId,
  to: EntityId,
  req: Omit<AggregateRequest, 'expanded' | 'root'> & { expanded?: EntityId[]; root?: EntityId },
): EdgeDetail {
  let fromSet = endpointSet(ix, from);
  let toSet = endpointSet(ix, to);
  const kinds = new Set<RelationKind>(req?.kinds && req.kinds.length ? req.kinds : DEFAULT_AGGREGATE_KINDS);
  const hideTests = !!req?.hideTests;
  let accept: (r: Relation) => boolean;
  if (req?.expanded !== undefined) {
    const isExtSide = (id: EntityId): boolean => id === EXTERNALS_GROUP_ID || ix.get(id)?.kind === 'external';
    const frontier = buildFrontier(ix, { root: req.root, expanded: req.expanded, hideTests, externals: !!req.externals || isExtSide(from) || isExtSide(to), maxNodes: req.maxNodes });
    const matches = (lifted: EntityId | null, target: EntityId): boolean =>
      target === EXTERNALS_GROUP_ID && !ix.has(target) ? lifted !== null && ix.get(lifted)?.kind === 'external' : lifted === target;
    accept = (r) => matches(frontier.liftEnd(r.from), from) && matches(frontier.liftEnd(r.to), to);
  } else {
    if (from !== to) {
      if (fromSet.has(to)) fromSet = new Set([from]);
      else if (toSet.has(from)) toSet = new Set([to]);
    }
    accept = (r) => toSet.has(r.to) && !(hideTests && (ix.isTest(r.from) || ix.isTest(r.to)));
  }
  const list: Relation[] = [];
  for (const id of fromSet) {
    for (const r of ix.outRaw(id)) {
      if (!kinds.has(r.kind) || r.from === r.to) continue;
      if (accept(r)) list.push(r);
    }
  }
  list.sort(byEvidenceCountDesc);
  return {
    from: summaryOrStub(ix, from),
    to: summaryOrStub(ix, to),
    total: list.length,
    relations: list.slice(0, MAX_EDGE_RELATIONS).map((r) => ({ relation: r, from: summaryOrStub(ix, r.from), to: summaryOrStub(ix, r.to) })),
  };
}

// ---------------------------------------------------------------------------------------------
// flow / paths
// ---------------------------------------------------------------------------------------------

export function flow(ix: ModelIndex, opts: { id: EntityId; direction: 'out' | 'in'; kinds?: RelationKind[]; depth?: number }): FlowNode {
  ix.require(opts.id);
  const kinds = new Set<RelationKind>(opts.kinds && opts.kinds.length ? opts.kinds : DEFAULT_FLOW_KINDS);
  const depth = clampInt(opts.depth, 3, 0, 25);
  const dirOut = opts.direction !== 'in';
  let budget = MAX_FLOW_NODES;
  const next = (id: EntityId): Relation[] =>
    (dirOut ? ix.outRaw(id) : ix.inRaw(id)).filter((r) => kinds.has(r.kind) && r.from !== r.to).sort(firstEvidenceCompare);
  const onPath = new Set<EntityId>();

  const build = (id: EntityId, via: FlowNode['via'], level: number): FlowNode => {
    budget--;
    const node: FlowNode = { entity: summaryOrStub(ix, id), children: [] };
    if (via) node.via = via;
    const rels = next(id);
    if (rels.length === 0) return node;
    if (level >= depth || budget <= 0) {
      node.truncated = true;
      return node;
    }
    onPath.add(id);
    for (const r of rels) {
      const other = dirOut ? r.to : r.from;
      const v = viaOf(r, MAX_FLOW_EVIDENCE);
      if (onPath.has(other)) {
        budget--;
        node.children.push({ entity: summaryOrStub(ix, other), via: v, cycle: true, children: [] });
        continue;
      }
      if (budget <= 0) {
        node.truncated = true;
        break;
      }
      node.children.push(build(other, v, level + 1));
    }
    onPath.delete(id);
    return node;
  };
  return build(opts.id, undefined, 0);
}

export function findPaths(ix: ModelIndex, from: EntityId, to: EntityId, opts?: { kinds?: RelationKind[]; max?: number }): PathResult {
  const fromE = ix.require(from);
  const toE = ix.require(to);
  const kinds = new Set<RelationKind>(opts?.kinds && opts.kinds.length ? opts.kinds : DEFAULT_AGGREGATE_KINDS);
  const max = clampInt(opts?.max, 5, 1, 100);
  const result: PathResult = { from: toSummary(fromE), to: toSummary(toE), paths: [] };
  if (from === to) {
    result.paths.push([{ entity: toSummary(fromE) }]);
    return result;
  }
  const kindRank = (k: RelationKind): number => RELATION_KINDS.indexOf(k);
  // BFS; preds keeps one relation per (u -> v) pair (lowest kind rank, then id).
  const dist = new Map<EntityId, number>([[from, 0]]);
  const preds = new Map<EntityId, Map<EntityId, Relation>>();
  let frontier: EntityId[] = [from];
  let found = false;
  while (frontier.length && !found) {
    const nextFrontier: EntityId[] = [];
    for (const u of frontier) {
      const du = dist.get(u)!;
      for (const r of ix.outRaw(u)) {
        if (!kinds.has(r.kind) || r.to === u) continue;
        const v = r.to;
        const dv = dist.get(v);
        if (dv === undefined) {
          dist.set(v, du + 1);
          preds.set(v, new Map([[u, r]]));
          nextFrontier.push(v);
          if (v === to) found = true;
        } else if (dv === du + 1) {
          const pm = preds.get(v)!;
          const prev = pm.get(u);
          if (!prev || kindRank(r.kind) < kindRank(prev.kind) || (r.kind === prev.kind && compareStrings(r.id, prev.id) < 0)) pm.set(u, r);
        }
      }
    }
    frontier = nextFrontier;
  }
  if (!dist.has(to)) return result;

  // back from the end, the first by name first; with a list and not calls, because a path can have any number of steps
  const found_: Relation[][] = [];
  const stepsTo = (v: EntityId) => [...(preds.get(v) ?? [])].sort(([a], [b]) => compareStrings(a, b)).values();
  const trail: Relation[] = [];
  const open = [stepsTo(to)];
  while (open.length > 0 && found_.length < max) {
    const step = open.at(-1)!.next();
    if (step.done) {
      open.pop();
      trail.pop();
      continue;
    }
    const [u, rel] = step.value;
    trail.push(rel);
    if (u === from) {
      found_.push([...trail].reverse());
      trail.pop();
    } else open.push(stepsTo(u));
  }
  const keyOf = (rels: Relation[]): string => rels.map((r) => r.to).join('\u0000');
  found_.sort((a, b) => compareStrings(keyOf(a), keyOf(b)));
  result.paths = found_.map((rels) => [
    { entity: toSummary(fromE) },
    ...rels.map((r) => ({ entity: summaryOrStub(ix, r.to), via: viaOf(r, MAX_EVIDENCE_PREVIEW) })),
  ]);
  return result;
}

// ---------------------------------------------------------------------------------------------
// summary
// ---------------------------------------------------------------------------------------------

type Weighted = { entity: EntitySummary; weight: number; kinds: Partial<Record<RelationKind, number>> };

function rankWeighted(m: Map<EntityId, { weight: number; kinds: Map<RelationKind, number> }>, ix: ModelIndex): Weighted[] {
  return [...m.entries()]
    .sort((a, b) => b[1].weight - a[1].weight || compareStrings(a[0], b[0]))
    .map(([id, v]) => ({ entity: summaryOrStub(ix, id), weight: v.weight, kinds: kindCounts(RELATION_KINDS, v.kinds) as Weighted['kinds'] }));
}

export function summarize(ix: ModelIndex, id: EntityId): Summary {
  if (id === EXTERNALS_GROUP_ID && !ix.has(id)) return externalsGroupSummaryProjection(ix);
  const e = ix.require(id);
  const descendants = ix.descendantsOf(id);
  const inside = new Set<EntityId>([id, ...descendants]);
  const ancestorIds = new Set<EntityId>(ix.ancestors(id).map((a) => a.id));
  const aggKinds = new Set<RelationKind>(DEFAULT_AGGREGATE_KINDS);
  const useKinds = new Set<RelationKind>(USE_KINDS);

  // contents / files
  const kindCount = new Map<EntityKind, number>();
  let files = 0;
  const insideEntities: Entity[] = [];
  for (const x of inside) {
    const xe = ix.get(x);
    if (!xe) continue;
    insideEntities.push(xe);
    if (xe.kind === 'file') files++;
    if (x !== id && isSymbolKind(xe.kind)) kindCount.set(xe.kind, (kindCount.get(xe.kind) ?? 0) + 1);
  }
  insideEntities.sort((a, b) => compareStrings(a.id, b.id));

  // Lift an outside end to the node just below the lowest common ancestor ("sibling level").
  const liftCache = new Map<EntityId, EntityId | null>();
  const liftOutside = (other: EntityId): EntityId | null => {
    if (inside.has(other) || ancestorIds.has(other)) return null;
    const cached = liftCache.get(other);
    if (cached !== undefined) return cached;
    let cur = ix.get(other);
    let result: EntityId | null = null;
    if (cur) {
      if (cur.kind === 'external') result = cur.id;
      else {
        const seen = new Set<EntityId>();
        while (cur.parent !== undefined && !ancestorIds.has(cur.parent) && !seen.has(cur.id)) {
          seen.add(cur.id);
          const p = ix.get(cur.parent);
          if (!p) break;
          cur = p;
        }
        result = cur.id;
      }
    }
    liftCache.set(other, result);
    return result;
  };

  const dependsOn = new Map<EntityId, { weight: number; kinds: Map<RelationKind, number> }>();
  const dependedOnBy = new Map<EntityId, { weight: number; kinds: Map<RelationKind, number> }>();
  const bump = (m: typeof dependsOn, key: EntityId, kind: RelationKind): void => {
    let v = m.get(key);
    if (!v) m.set(key, (v = { weight: 0, kinds: new Map() }));
    v.weight++;
    v.kinds.set(kind, (v.kinds.get(kind) ?? 0) + 1);
  };

  const publicSurface: Summary['publicSurface'] = [];
  const unused: EntitySummary[] = [];
  const hotspots: Summary['hotspots'] = [];
  const entryPoints: EntitySummary[] = [];

  for (const xe of insideEntities) {
    const x = xe.id;
    for (const r of ix.outRaw(x)) {
      if (!aggKinds.has(r.kind) || r.from === r.to) continue;
      const t = liftOutside(r.to);
      if (t !== null) bump(dependsOn, t, r.kind);
    }
    const incoming = ix.inRaw(x);
    for (const r of incoming) {
      if (!aggKinds.has(r.kind) || r.from === r.to) continue;
      const s = liftOutside(r.from);
      if (s !== null) bump(dependedOnBy, s, r.kind);
    }
    if (xe.kind === 'file' && (hasTag(xe, 'route') || hasTag(xe, 'entry'))) entryPoints.push(toSummary(xe));
    if (!isSymbolKind(xe.kind)) continue;
    const fi = ix.fanIn(x);
    if (fi > 0) hotspots.push({ entity: toSummary(xe), fanIn: fi });
    if (xe.exported !== true) continue;
    const outsideUsers = new Set<EntityId>();
    let used = false;
    for (const r of incoming) {
      if (!useKinds.has(r.kind) || r.from === x) continue;
      used = true;
      if (!inside.has(r.from)) outsideUsers.add(r.from);
    }
    if (outsideUsers.size > 0) publicSurface.push({ entity: toSummary(xe), outsideUsers: outsideUsers.size });
    // Same predicate as the unused-export issue (src/query/issues.ts), so the two never disagree.
    if (!used && isUnusedExport(ix, xe)) unused.push(toSummary(xe));
  }

  publicSurface.sort((a, b) => b.outsideUsers - a.outsideUsers || compareStrings(a.entity.id, b.entity.id));
  hotspots.sort((a, b) => b.fanIn - a.fanIn || compareStrings(a.entity.id, b.entity.id));
  unused.sort((a, b) => compareStrings(a.id, b.id));
  entryPoints.sort((a, b) => compareStrings(a.id, b.id));

  const deps = rankWeighted(dependsOn, ix);
  return {
    entity: toSummary(e),
    contents: kindCounts(SYMBOL_KINDS, kindCount) as Summary['contents'],
    files,
    loc: ix.stats(id).loc,
    publicSurface: publicSurface.slice(0, 25),
    unusedExports: unused.slice(0, 50),
    dependsOn: deps.slice(0, 25),
    dependedOnBy: rankWeighted(dependedOnBy, ix).slice(0, 25),
    hotspots: hotspots.slice(0, 10),
    entryPoints,
    cycles: ix.cycles().filter((c) => c.files.some((f) => inside.has(f.id))),
    externals: deps.filter((d) => d.entity.kind === 'external').map((d) => ({ entity: d.entity, weight: d.weight })),
  };
}

function externalsGroupSummaryProjection(ix: ModelIndex): Summary {
  const aggKinds = new Set<RelationKind>(DEFAULT_AGGREGATE_KINDS);
  const exts = ix.ofKind('external');
  const users = new Map<EntityId, { weight: number; kinds: Map<RelationKind, number> }>();
  const weights = new Map<EntityId, number>();
  for (const x of exts) {
    for (const r of ix.inRaw(x.id)) {
      if (!aggKinds.has(r.kind)) continue;
      weights.set(x.id, (weights.get(x.id) ?? 0) + 1);
      const f = ix.get(r.from);
      const top = f ? (ix.ancestors(f.id).reverse()[1] ?? f) : undefined; // child of the project
      const key = top?.id ?? r.from;
      let v = users.get(key);
      if (!v) users.set(key, (v = { weight: 0, kinds: new Map() }));
      v.weight++;
      v.kinds.set(r.kind, (v.kinds.get(r.kind) ?? 0) + 1);
    }
  }
  return {
    entity: externalsGroupSummary(),
    contents: {},
    files: 0,
    loc: 0,
    publicSurface: [],
    unusedExports: [],
    dependsOn: [],
    dependedOnBy: rankWeighted(users, ix).slice(0, 25),
    hotspots: [],
    entryPoints: [],
    cycles: [],
    externals: [...weights.entries()]
      .sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]))
      .map(([id, weight]) => ({ entity: summaryOrStub(ix, id), weight })),
  };
}

// ---------------------------------------------------------------------------------------------
// table
// ---------------------------------------------------------------------------------------------

function tableContext(ix: ModelIndex, e: Entity): string {
  if (isSymbolKind(e.kind)) return contextLabel(ix, e);
  if (e.kind === 'external') return 'external';
  if (e.kind === 'project') return '';
  const f = e.file ?? '';
  const slash = f.lastIndexOf('/');
  return slash >= 0 ? f.slice(0, slash) : '.';
}

export function table(
  ix: ModelIndex,
  opts: { kind?: EntityKind | 'symbol' | 'structure'; parent?: EntityId; sort?: TableSortKey; dir?: 'asc' | 'desc'; limit?: number; offset?: number; q?: string },
): TableResult {
  const o = opts ?? {};
  let pool: readonly Entity[];
  if (o.parent) {
    pool = ix
      .descendantsOf(o.parent)
      .map((d) => ix.get(d)!)
      .sort((a, b) => compareStrings(a.id, b.id));
  } else pool = ix.entities();

  const kindFilter = o.kind;
  const ql = (o.q ?? '').trim().toLowerCase();
  const filtered = pool.filter((e) => {
    if (kindFilter === 'symbol') {
      if (!isSymbolKind(e.kind)) return false;
    } else if (kindFilter === 'structure') {
      if (!isStructureKind(e.kind)) return false;
    } else if (kindFilter && e.kind !== kindFilter) return false;
    if (ql) {
      const hay = `${e.name}\u0000${e.file ?? ''}\u0000${e.id}`.toLowerCase();
      if (!hay.includes(ql)) return false;
    }
    return true;
  });

  const sort: TableSortKey = o.sort ?? 'name';
  const numeric = sort === 'loc' || sort === 'fanIn' || sort === 'fanOut' || sort === 'exported';
  const dir = o.dir ?? (numeric ? 'desc' : 'asc');
  const sign = dir === 'desc' ? -1 : 1;
  const kindIdx = (k: EntityKind): number => KIND_ORDER.indexOf(k);
  const rows = filtered.map((e) => ({ e, loc: ix.stats(e.id).loc, fanIn: ix.fanIn(e.id), fanOut: ix.fanOut(e.id) }));
  const primary = (a: (typeof rows)[number], b: (typeof rows)[number]): number => {
    switch (sort) {
      case 'name':
        return compareStrings(a.e.name.toLowerCase(), b.e.name.toLowerCase()) || compareStrings(a.e.name, b.e.name);
      case 'kind':
        return kindIdx(a.e.kind) - kindIdx(b.e.kind);
      case 'file':
        return compareStrings(a.e.file ?? '', b.e.file ?? '') || (a.e.range?.start.line ?? 0) - (b.e.range?.start.line ?? 0);
      case 'loc':
        return a.loc - b.loc;
      case 'fanIn':
        return a.fanIn - b.fanIn;
      case 'fanOut':
        return a.fanOut - b.fanOut;
      case 'exported':
        return (a.e.exported ? 1 : 0) - (b.e.exported ? 1 : 0);
      default:
        return 0;
    }
  };
  rows.sort((a, b) => sign * primary(a, b) || compareStrings(a.e.id, b.e.id));
  const offset = clampInt(o.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = clampInt(o.limit, 100, 1, 10000);
  return {
    total: rows.length,
    rows: rows.slice(offset, offset + limit).map((r): TableRow => {
      const row: TableRow = { entity: toSummary(r.e), loc: r.loc, fanIn: r.fanIn, fanOut: r.fanOut, context: tableContext(ix, r.e) };
      if (r.e.tags && r.e.tags.length) row.tags = [...r.e.tags];
      return row;
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// cycles
// ---------------------------------------------------------------------------------------------

/** File-level import cycles: SCCs (size > 1) of the file->file imports graph, plus self-imports. */
export function cycles(ix: ModelIndex): Cycle[] {
  return ix.cycles();
}

function computeCycles(ix: ModelIndex): Cycle[] {
  const files = ix.ofKind('file');
  const isFile = (id: EntityId): boolean => ix.get(id)?.kind === 'file';
  const adj = new Map<EntityId, Relation[]>();
  for (const f of files) {
    adj.set(
      f.id,
      ix.outRaw(f.id).filter((r) => r.kind === 'imports' && isFile(r.to)),
    );
  }
  // Iterative Tarjan.
  const index = new Map<EntityId, number>();
  const low = new Map<EntityId, number>();
  const onStack = new Set<EntityId>();
  const stack: EntityId[] = [];
  const sccs: EntityId[][] = [];
  let counter = 0;
  for (const f of files) {
    if (index.has(f.id)) continue;
    const work: Array<{ v: EntityId; i: number }> = [{ v: f.id, i: 0 }];
    index.set(f.id, counter);
    low.set(f.id, counter);
    counter++;
    stack.push(f.id);
    onStack.add(f.id);
    while (work.length) {
      const top = work[work.length - 1];
      const edges = adj.get(top.v) ?? [];
      if (top.i < edges.length) {
        const w = edges[top.i++].to;
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter);
          counter++;
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(top.v, Math.min(low.get(top.v)!, index.get(w)!));
        }
      } else {
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1].v;
          low.set(parent, Math.min(low.get(parent)!, low.get(top.v)!));
        }
        if (low.get(top.v) === index.get(top.v)) {
          const comp: EntityId[] = [];
          let w: EntityId;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
          } while (w !== top.v);
          sccs.push(comp);
        }
      }
    }
  }

  const out: Cycle[] = [];
  for (const comp of sccs) {
    comp.sort(compareStrings);
    const start = comp[0];
    if (comp.length === 1) {
      const self = (adj.get(start) ?? []).find((r) => r.to === start);
      if (self) out.push({ files: [summaryOrStub(ix, start)], loop: [self.id] });
      continue;
    }
    const members = new Set(comp);
    /** The shortest way from a file to one that is looked for (BFS, sorted adjacency). */
    const way = (from: EntityId, wanted: (id: EntityId) => boolean): Relation[] => {
      const parent = new Map<EntityId, Relation>();
      const queue: EntityId[] = [from];
      const seen = new Set<EntityId>([from]);
      for (let qi = 0; qi < queue.length; qi++) {
        const u = queue[qi];
        for (const r of adj.get(u) ?? []) {
          if (!members.has(r.to)) continue;
          if (wanted(r.to)) {
            const back: Relation[] = [r];
            for (let cur = r.from; cur !== from; cur = back[back.length - 1].from) back.push(parent.get(cur)!);
            return back.reverse();
          }
          if (!seen.has(r.to)) {
            seen.add(r.to);
            parent.set(r.to, r);
            queue.push(r.to);
          }
        }
      }
      return [];
    };
    // Round through all of them and back to the first. Of a very big one only the shortest way round is told.
    const loop: string[] = [];
    let at = start;
    if (comp.length <= MAX_CYCLE_TOUR) {
      const left = new Set(comp.slice(1));
      while (left.size) {
        const steps = way(at, (id) => left.has(id));
        if (!steps.length) break;
        for (const r of steps) loop.push(r.id);
        at = steps[steps.length - 1].to;
        left.delete(at);
      }
    }
    for (const r of way(at, (id) => id === start)) loop.push(r.id);
    out.push({ files: comp.map((id) => summaryOrStub(ix, id)), loop });
  }
  out.sort((a, b) => compareStrings(a.files[0].id, b.files[0].id));
  return out;
}

// ---------------------------------------------------------------------------------------------
// issues (broken links)
// ---------------------------------------------------------------------------------------------

/** An issue plus display summaries of its scope / related entity. */
export function issueView(ix: ModelIndex, issue: Issue): IssueView {
  const v: IssueView = { ...issue, scopeSummary: summaryOrStub(ix, issue.scope) };
  if (issue.related !== undefined) v.relatedSummary = summaryOrStub(ix, issue.related);
  return v;
}

export interface IssuesQueryOptions {
  severity?: IssueSeverity[];
  kind?: IssueKind[];
  /** Subtree entity id (EXTERNALS_GROUP_ID: none). */
  scope?: EntityId;
  /** Case-insensitive substring over message, file, target, kind and scope. */
  q?: string;
  limit?: number;
  offset?: number;
}

/**
 * The Broken links projection (GET /api/issues).
 *
 * `total` counts issues matching every filter (before limit/offset). The facets follow the usual
 * faceted-search rule so a filter UI can show what toggling would give: `counts` (per severity)
 * applies every filter except `severity`, and `byKind` applies every filter except `kind`.
 * Issues are sorted by severity (error, warn, info), then file, line, col, id.
 */
export function issues(ix: ModelIndex, opts: IssuesQueryOptions = {}): IssuesResponse {
  const sev = opts.severity && opts.severity.length ? new Set<IssueSeverity>(opts.severity) : undefined;
  const kinds = opts.kind && opts.kind.length ? new Set<IssueKind>(opts.kind) : undefined;
  const q = (opts.q ?? '').trim().toLowerCase();
  const limit = clampInt(opts.limit, DEFAULT_ISSUES_LIMIT, 0, MAX_ISSUES_LIMIT);
  const offset = clampInt(opts.offset, 0, 0, Number.MAX_SAFE_INTEGER);

  let base: readonly Issue[];
  if (opts.scope === undefined || opts.scope === '') base = ix.issuesBySeverity();
  else if (opts.scope === EXTERNALS_GROUP_ID && !ix.has(opts.scope)) base = [];
  else {
    ix.require(opts.scope);
    base = ix.issuesUnder(opts.scope);
  }
  if (q) {
    base = base.filter(
      (i) =>
        i.message.toLowerCase().includes(q) ||
        i.file.toLowerCase().includes(q) ||
        i.target.toLowerCase().includes(q) ||
        i.kind.includes(q) ||
        i.scope.toLowerCase().includes(q),
    );
  }

  const counts = zeroCounts();
  const kindCount = new Map<IssueKind, number>();
  const matched: Issue[] = [];
  for (const i of base) {
    const sevOk = !sev || sev.has(i.severity);
    const kindOk = !kinds || kinds.has(i.kind);
    if (kindOk) bumpCounts(counts, i.severity);
    if (sevOk) kindCount.set(i.kind, (kindCount.get(i.kind) ?? 0) + 1);
    if (sevOk && kindOk) matched.push(i);
  }
  const m = ix.model;
  const res: IssuesResponse = {
    total: matched.length,
    counts,
    byKind: kindCounts(ISSUE_KINDS, kindCount) as IssuesResponse['byKind'],
    issues: matched.slice(offset, offset + limit).map((i) => issueView(ix, i)),
    typecheck: typecheckOf(m),
    dependenciesInstalled: m.dependenciesInstalled ?? true,
  };
  const errs = ix.rulesErrors();
  if (errs.length) res.rulesErrors = errs;
  return res;
}
