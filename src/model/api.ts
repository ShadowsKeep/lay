/**
 * Projection result shapes. Produced by src/query and src/diff, served as JSON by
 * src/server, consumed by the workbench UI (ui/) and `lay query --json`.
 * Pure types only: the UI imports this file with `import type`.
 */
import type {
  Diagnostic,
  Entity,
  EntityId,
  EntityKind,
  Evidence,
  Issue,
  IssueKind,
  IssueSeverity,
  Relation,
  RelationKind,
  TypecheckInfo,
} from './types.js';

/** Per-severity issue counts. Rolled up over a subtree where noted. */
export interface IssueCounts {
  error: number;
  warn: number;
  info: number;
}

/** Synthetic aggregate node that holds ext:* nodes when AggregateRequest.externals is true. Not an entity. */
export const EXTERNALS_GROUP_ID = 'group:externals';

/** GET /api/meta */
export interface MetaResponse {
  rootName: string;
  root: string;
  generatedAt: string;
  source?: string;
  toolVersion: string;
  /** Increments every time the served model is replaced (watch mode). */
  revision: number;
  watching: boolean;
  hasDiff: boolean;
  /** True while the files are being read again behind a scan that was saved earlier (shown at once, replaced when done). */
  refreshing: boolean;
  /** Why the files could not be read again (the scan saved earlier is still what is shown). Absent when they could. */
  refreshFailed?: string;
  counts: Partial<Record<EntityKind, number>> & { relations: number };
  relationCounts: Partial<Record<RelationKind, number>>;
  diagnostics: Diagnostic[];
  /** All issues (analyzer + structure + rules). */
  issueCounts: IssueCounts;
  typecheck: TypecheckInfo;
  dependenciesInstalled: boolean;
  /** True when a lay.rules.json was found and loaded. */
  hasRules: boolean;
  /** The programs that run this server: Node, and the command line of lay. */
  own?: { node: string; cli: string };
  /**
   * The System model, without waiting for a scan of it. Without counts: none was read yet. Absent: this server has none.
   * `generatedAt`: when these parts were read. `failed`: why they could not be read again (the older ones stay).
   */
  parts?: { state: SystemState; parts?: number; links?: number; packs?: string[]; generatedAt?: string; failed?: string };
  /** The security check. `revision` grows with everything that GET /api/security shows; `checked`: a check is saved. Absent: this server has none. */
  security?: { revision: number; checked: boolean };
}

/** GET /api/tree?id=<parent id, omit for root> — children for the tree pane. */
export interface TreeNode {
  id: EntityId;
  kind: EntityKind;
  name: string;
  /** Number of files underneath (structure) or 0. */
  files: number;
  /** Number of symbols underneath / inside. */
  symbols: number;
  loc: number;
  hasChildren: boolean;
  exported?: boolean;
  tags?: string[];
  /** Error + warn issues located inside this node (rolled up). Info issues are not counted here. */
  issues?: IssueCounts;
}

/** Relations of one kind grouped for an entity, in one direction. */
export interface RelationGroup {
  kind: RelationKind;
  direction: 'out' | 'in';
  /** Total relation count in this group (items may be truncated). */
  total: number;
  items: Array<{
    relationId: string;
    /** The entity on the other end. */
    other: EntitySummary;
    evidenceCount: number;
    /** First few evidence sites (max 5); fetch the full list via /api/relation. */
    evidence: Evidence[];
    attrs?: Relation['attrs'];
  }>;
}

/** Compact entity reference used inside other payloads. */
export interface EntitySummary {
  id: EntityId;
  kind: EntityKind;
  name: string;
  file?: string;
  line?: number;
  exported?: boolean;
}

/** GET /api/entity?id= */
export interface EntityDetail {
  entity: Entity;
  /** Nearest first, up to the project. */
  ancestors: EntitySummary[];
  /** Direct children (structure: chunks/files; file: top-level symbols; class: methods). */
  children: EntitySummary[];
  /** Grouped by kind & direction, groups sorted by RELATION_KINDS order then 'out' before 'in'; items sorted by evidenceCount desc then id. */
  relations: RelationGroup[];
  /** Fan-in / fan-out over every kind but exports, counting distinct other entities; for a folder the files outside it. */
  fanIn: number;
  fanOut: number;
  /** Issues located inside this entity (file/symbol: all of them; structure: first 200 by severity then position). */
  issues: IssueView[];
  /** Rolled-up counts of issues inside this entity (all severities). */
  issueCounts: IssueCounts;
  /** It is part of the tests: hidden where tests are hidden. */
  test?: boolean;
}

/** GET /api/relation?id= — one relation with full evidence. */
export interface RelationDetail {
  relation: Relation;
  from: EntitySummary;
  to: EntitySummary;
}

/** GET /api/search?q=&kinds=&limit= */
export interface SearchHit {
  entity: EntitySummary;
  /** Higher is better. Exact name > prefix > camel-hump/subsequence > path match. */
  score: number;
  /** Ancestor path label like "src/api/users.ts" for disambiguation. */
  context: string;
}

/**
 * POST /api/aggregate — the Map projection.
 * The visible frontier = children of every expanded node, starting from `root` (default project:.).
 * An expanded node is drawn as a container holding its visible children (nested expansion).
 * Every underlying relation (including those between symbols deep inside) is lifted to the
 * nearest visible ancestor on each side; lifted relations between distinct visible nodes
 * are summed into AggregateEdges. Relations whose lifted ends coincide are dropped.
 */
export interface AggregateRequest {
  root?: EntityId;
  expanded: EntityId[];
  /** Which relation kinds to lift. Default: imports, calls, renders, references, extends, implements (not exports). */
  kinds?: RelationKind[];
  /** Include ext:* nodes (as a synthetic top-level group). Default false. */
  externals?: boolean;
  /** Hide test files (tag 'test'). Default false. */
  hideTests?: boolean;
  /**
   * The most parts of the project drawn at once (0 or unset = all). The parts nearest the top come first, and
   * within one container the ones with broken links come before the rest. What is left out is counted in
   * `AggregateGraph.hidden`; links to it are left out too. Packages (externals) are kept to the most used ones,
   * at least 20.
   */
  maxNodes?: number;
}

export interface AggregateNode {
  id: EntityId;
  kind: EntityKind;
  name: string;
  /** Visible container this node is drawn inside, if its parent is expanded. */
  container?: EntityId;
  expanded: boolean;
  expandable: boolean;
  files: number;
  symbols: number;
  loc: number;
  /** Distinct visible nodes with edges in/out of this node. */
  degreeIn: number;
  degreeOut: number;
  /** Error + warn issues inside this node (rolled up). The Map paints nodes with errors red. */
  issues?: IssueCounts;
  /** True for synthetic grouping nodes (EXTERNALS_GROUP_ID) that are not entities: not selectable as entities, not expandable. */
  synthetic?: true;
  /** How many of its children are not drawn because of `AggregateRequest.maxNodes`. Absent when none. */
  hiddenChildren?: number;
}

export interface AggregateEdge {
  /** `${from}->${to}` */
  id: string;
  from: EntityId;
  to: EntityId;
  /** Number of underlying relations lifted onto this edge, per kind. */
  kinds: Partial<Record<RelationKind, number>>;
  /** Sum of underlying relation counts. */
  weight: number;
  /** Sum of evidence sites across underlying relations. */
  evidenceCount: number;
  /** True if an edge to->from also exists (mutual dependency). */
  mutual: boolean;
}

export interface AggregateGraph {
  root: EntityId;
  nodes: AggregateNode[];
  edges: AggregateEdge[];
  /** How many parts are not drawn because of `AggregateRequest.maxNodes`. Absent when all are drawn. */
  hidden?: number;
}

/** GET /api/edge?from=&to=&kinds=&externals=&hideTests= — the underlying relations of one aggregate edge (max 500, sorted by evidenceCount desc). */
export interface EdgeDetail {
  from: EntitySummary;
  to: EntitySummary;
  total: number;
  relations: Array<{ relation: Relation; from: EntitySummary; to: EntitySummary }>;
}

/** GET /api/flow?id=&direction=out|in&kinds=calls,renders&depth=3 — the Flow projection (call/render tree). */
export interface FlowNode {
  entity: EntitySummary;
  /** Relation that led here from the parent node (absent on the root). */
  via?: { relationId: string; kind: RelationKind; evidence: Evidence[]; /** How many places there are, when they are more than came with it. */ total?: number };
  /** True if this entity already appears higher in this branch (cycle) — not expanded further. */
  cycle?: boolean;
  /** True if depth limit reached and there are more children. */
  truncated?: boolean;
  children: FlowNode[];
}

/** GET /api/path?from=&to=&kinds= — shortest dependency paths between two entities (directed, BFS, max 5 paths). */
export interface PathResult {
  from: EntitySummary;
  to: EntitySummary;
  paths: Array<Array<{ entity: EntitySummary; via?: { relationId: string; kind: RelationKind; evidence: Evidence[] } }>>;
}

/** GET /api/summary?id= — the Summary projection for a structure node or file (also works for symbols). */
export interface Summary {
  entity: EntitySummary;
  /** Counts of symbol kinds contained (transitively). */
  contents: Partial<Record<EntityKind, number>>;
  files: number;
  loc: number;
  /** Exported symbols inside that are used from outside this node, by number of distinct outside users desc (max 25). */
  publicSurface: Array<{ entity: EntitySummary; outsideUsers: number }>;
  /** Exported symbols inside never used from anywhere (max 50). */
  unusedExports: EntitySummary[];
  /** Outgoing dependencies lifted to sibling-level nodes and externals (max 25, by weight). */
  dependsOn: Array<{ entity: EntitySummary; weight: number; kinds: Partial<Record<RelationKind, number>> }>;
  /** Incoming dependents lifted to sibling-level nodes (max 25, by weight). */
  dependedOnBy: Array<{ entity: EntitySummary; weight: number; kinds: Partial<Record<RelationKind, number>> }>;
  /** Symbols inside with the most distinct incoming users (max 10). */
  hotspots: Array<{ entity: EntitySummary; fanIn: number }>;
  /** Files inside tagged route/entry. */
  entryPoints: EntitySummary[];
  /** File-level import cycles that include at least one file inside this node. */
  cycles: Cycle[];
  externals: Array<{ entity: EntitySummary; weight: number }>;
}

/** GET /api/table?kind=&parent=&sort=&dir=&limit=&offset= — the Table projection. */
export type TableSortKey = 'name' | 'kind' | 'file' | 'loc' | 'fanIn' | 'fanOut' | 'exported';
export interface TableRow {
  entity: EntitySummary;
  loc: number;
  fanIn: number;
  fanOut: number;
  /** Parent label (file path for symbols, dir for files). */
  context: string;
  tags?: string[];
}
export interface TableResult {
  total: number;
  rows: TableRow[];
}

/** GET /api/cycles — file-level import cycles (strongly connected components of size > 1, plus self-imports). */
export interface Cycle {
  /** Files in the cycle, sorted, as summaries. */
  files: EntitySummary[];
  /** The way round through all files and back to the first, as relation ids. Of a very big one: the shortest way round. */
  loop: string[];
}

/** GET /api/source?file=&line=&context=6 — source excerpt for evidence preview. */
export interface SourceExcerpt {
  file: string;
  /** Absolute path, used to build vscode://file links. */
  absPath: string;
  startLine: number;
  lines: string[];
  highlight: number;
}

/** GET /api/diff — present only when `lay diff` / `lay serve --diff <ref>` loaded a baseline. */
export interface ModelDiff {
  base: { source?: string; generatedAt: string };
  head: { source?: string; generatedAt: string };
  entities: {
    added: EntitySummary[];
    removed: EntitySummary[];
    /** Same id, different signature/exported/kind/hash. `fields` lists which. */
    changed: Array<{ entity: EntitySummary; fields: Array<'signature' | 'exported' | 'kind' | 'hash'>; before?: string; after?: string }>;
  };
  relations: {
    added: Array<{ relationId: string; kind: RelationKind; from: EntitySummary; to: EntitySummary; evidence: Evidence[] }>;
    removed: Array<{ relationId: string; kind: RelationKind; from: EntitySummary; to: EntitySummary; evidence: Evidence[] }>;
  };
  /** Chunk/package/project-level dependency changes: relations lifted to the nearest structure ancestor (non-file). */
  structureEdges: Array<{ from: EntitySummary; to: EntitySummary; before: number; after: number }>;
  /** Issues present in head but not base (added = newly broken) and vice versa (removed = fixed), matched by Issue.id. Includes structure/rules issues. */
  issues: { added: IssueView[]; removed: IssueView[] };
  stats: {
    entitiesAdded: number;
    entitiesRemoved: number;
    entitiesChanged: number;
    relationsAdded: number;
    relationsRemoved: number;
    filesTouched: number;
    issuesAdded: number;
    issuesRemoved: number;
  };
}

/** An issue plus resolved summaries of its scope / related entity, for display. */
export interface IssueView extends Issue {
  scopeSummary: EntitySummary;
  relatedSummary?: EntitySummary;
}

/** GET /api/issues?severity=error,warn&kind=a,b&scope=<subtree id>&q=&limit=&offset= — the Broken links projection. */
export interface IssuesResponse {
  /** Matching issues before limit/offset. */
  total: number;
  counts: IssueCounts;
  byKind: Partial<Record<IssueKind, number>>;
  /** Sorted by severity (error, warn, info), then file, line, col, id. */
  issues: IssueView[];
  typecheck: TypecheckInfo;
  dependenciesInstalled: boolean;
  /** Rules file problems (parse errors, unknown keys), if any. */
  rulesErrors?: string[];
}

export type { IssueSeverity };

/** Server-sent event payload on GET /api/events (event name "model"). */
export interface ModelEvent {
  revision: number;
  changedFiles: string[];
  generatedAt: string;
}

/** The event "parts": a scan of the System model has ended. `changed`: it found something else than the last one that was told. */
export interface PartsEvent {
  state: 'ready' | 'failed';
  changed: boolean;
}

/** The event "security": what GET /api/security answers has changed. */
export interface SecurityEvent {
  revision: number;
}

/** POST /api/open: a place in a file of the project, for the editor that started lay. Lines and columns count from 1. */
export interface OpenRequest {
  file: string;
  line?: number;
  col?: number;
}

/** Error body for any non-2xx API response. */
export interface ApiError {
  error: string;
}

/** What the System model is when /api/touches answers. */
export type SystemState = 'ready' | 'pending' | 'failed';

export interface TouchSite {
  file: string;
  line: number;
}

export interface TouchRow {
  name: string;
  /** The relation or link kinds, joined by ','. */
  relation: string;
  at?: TouchSite;
}

/** One other file, external, database, service or app, with what is in it on the other side. */
export interface TouchGroup {
  key: string;
  name: string;
  kind: string;
  relation: string;
  at?: TouchSite;
  items: TouchRow[];
}

/** GET /api/touches?file= */
export interface TouchesResponse {
  file: string;
  system: SystemState;
  /** An older saved scan is served while the files are read again. */
  refreshing?: boolean;
  /** Why reading the files again failed: the older scan is still what is served. */
  refreshFailed?: string;
  uses: TouchGroup[];
  usesTotal: number;
  usedBy: TouchGroup[];
  usedByTotal: number;
  issues: { severity: IssueSeverity; kind: string; message: string; line: number }[];
  issueTotal: number;
  /** The folders that hold the file, for opening them on the map. */
  ancestors: EntityId[];
}
