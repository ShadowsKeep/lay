/**
 * The System layer: how a codebase RUNS and CONNECTS (services, apps, functions, routes, screens,
 * data objects, external services, triggers), as opposed to the code model's static structure.
 *
 * It is produced by PACKS. A pack is a "model" of one framework, library, platform or UI kit
 * (Twenty apps, Expo Router, Next.js, Astro, Docker Compose, outbound HTTP/SDKs, Supabase, a design
 * system...). Packs read the code substrate (src/model/types.ts Model) plus raw files/ASTs and emit
 * SystemNodes and SystemLinks, each link backed by file:line evidence, exactly like code relations.
 *
 * Packs come from four places:
 *  - builtin:     src/system/packs/<name>/index.ts
 *  - installed:   the kits in <LAY_HOME or ~/.lay>/packs ("lay kit"); their code runs only after "lay kit trust"
 *  - local:       <root>/lay-packs/*.mjs|*.js (default export = LayPack), or paths listed in lay.config.json "packs";
 *                 code, so it runs only with --local-packs
 *  - declarative: JSON pattern packs (DeclarativePack) in <root>/lay-packs/*.json or lay.config.json "declarativePacks"
 * (lay's output folder is not a place for user-authored files: nothing is loaded from it as a pack.)
 *
 * Shared attr keys every pack must use (the live layer matches on them):
 *  endpoint nodes: method, path (declared path), servedPath (URL path pattern it is actually served at, when known)
 *  external nodes: host (string, or string[] after merging)
 *  function nodes: universalIdentifier (when the framework has one)
 *  user-map links (pack "map"): intended true, status "confirmed"|"missing", note?, live? boolean, liveWithin? "15m"|"1h"|"24h"|"7d", liveMinCount? number
 * Anyone can write a pack for their framework without touching lay's core.
 *
 * Determinism rules match the code model: stable ids, sorted output, evidence sorted & deduped,
 * POSIX relative paths, 1-based lines/cols, no absolute paths in ids.
 */
import type { EntityId, Evidence, IssueSeverity, Model } from '../model/types.js';
export type { EntityId, Evidence, IssueSeverity } from '../model/types.js';

export const SYSTEM_VERSION = 1 as const;

/**
 * Node kinds are open strings so packs can add their own. Well-known kinds (with default styling in
 * the UI) — packs should reuse these where they fit:
 *  system     a runtime boundary that groups others ("Twenty runtime", "Expo app", "docker host")
 *  service    a long-running process / container (twenty-server, twenty-worker, an API server)
 *  datastore  database / cache / bucket (postgres, redis, s3)
 *  app        an installable app/plugin/package running inside a system (a Twenty app, a workspace package)
 *  function   a serverless / logic function, job, worker handler
 *  endpoint   an HTTP route / webhook endpoint (method + path)
 *  screen     a UI route / screen / page (Expo Router screen, Next page, Astro page)
 *  layout     a layout wrapping screens
 *  component  a UI component of interest (e.g. from a UI kit)
 *  object     a data object / entity / collection / table owned by a platform (Twenty object, CMS collection)
 *  external   a third-party service reached over the network (Stripe, Resend, Slack, api.example.com)
 *  scheduler  a cron / timer source
 *  queue      a queue / topic / event bus
 *  config     configuration source (env file, settings)
 *  library    a library / UI kit treated as a unit
 */
export type SystemNodeKind = string;

export const WELL_KNOWN_NODE_KINDS = [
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

/**
 * Link kinds are open strings too. Well-known kinds:
 *  depends-on  start-order / hard runtime dependency (compose depends_on)
 *  connects    network connection to a service/datastore (DB URL, REDIS_URL)
 *  http        outbound HTTP/API call (fetch/axios/SDK) to an endpoint or external service
 *  webhook     inbound HTTP that triggers a node (external service -> endpoint/function)
 *  triggers    non-HTTP trigger (cron -> function, db event -> function, queue -> handler)
 *  reads       reads data from an object/datastore
 *  writes      creates/updates/deletes data in an object/datastore
 *  emits       publishes an event/message
 *  subscribes  consumes an event/message
 *  navigates   UI navigation (screen -> screen)
 *  renders     UI composition (screen/layout -> component)
 *  uses        generic usage (app -> library, function -> config)
 *  defines     a node declares another (app -> object it defines, app -> function)
 *  extends     a node extends another (object extension -> standard object)
 *  contains    explicit containment when parent is not enough
 */
export type SystemLinkKind = string;

export const WELL_KNOWN_LINK_KINDS = [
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

export type AttrValue = string | number | boolean | string[];

export interface SystemNode {
  /**
   * Stable id: `${pack}:${kind}:${key}` where key is pack-chosen and stable across scans
   * (e.g. "twenty:function:acme-processes/intake-shippo", "compose:service:twenty-server",
   * "http:external:api.stripe.com", "expo-router:screen:/settings/[id]").
   * Packs may emit a node with an id owned by another pack to attach to it (merge), see PackEmitter.node.
   */
  id: string;
  kind: SystemNodeKind;
  name: string;
  /** Pack that first emitted the node. */
  pack: string;
  /** Grouping parent (another SystemNode id). Must not form cycles. */
  parent?: string;
  /** Where it is declared (POSIX relative), if anywhere. */
  file?: string;
  line?: number;
  /**
   * Code anchor: the code-model entity this node corresponds to (a file, symbol, chunk or package).
   * Used for (a) jumping from the System view to the code Map/Inspector and (b) OWNER RESOLUTION:
   * a code site inside the anchored entity belongs to this node (see PackEmitter.linkFromSite).
   */
  entity?: EntityId;
  /** Free-form facts: method, path, schedule, image, host, eventName, route, port, ... (sorted keys on output). */
  attrs?: Record<string, AttrValue>;
  tags?: string[];
}

export interface SystemLink {
  /** `${kind}|${from}|${to}` */
  id: string;
  kind: SystemLinkKind;
  from: string;
  to: string;
  /** Pack that first emitted the link. */
  pack: string;
  /** Non-empty, sorted by (file, line, col), deduped. */
  evidence: Evidence[];
  /**
   * declared: stated explicitly (trigger config, compose depends_on, literal URL / object name argument).
   * inferred: matched by a naming convention or heuristic (route path "/intake/shippo" assumed to be called by Shippo).
   * When merged, declared wins.
   */
  confidence: 'declared' | 'inferred';
  attrs?: Record<string, AttrValue>;
}

/** A broken or suspicious system-level link, e.g. a function writing to an object nobody defines,
 *  navigation to a route that does not exist, an env var read but never declared, a duplicate webhook path. */
export interface SystemIssue {
  /** Stable, no line numbers: `${kind}|${file}|${target}|${n}`, with `${pack}/` prefixed when the kind has no "/". */
  id: string;
  /** Pack-scoped kind, e.g. "twenty/unknown-object", "expo-router/unknown-route", "env/undeclared", "http/unknown-endpoint". */
  kind: string;
  pack: string;
  severity: IssueSeverity;
  message: string;
  file: string;
  line: number;
  col: number;
  text: string;
  /** System node the issue belongs to (owner of the site), if resolvable. */
  node?: string;
  /** What is missing/wrong (object name, route, env var, path). */
  target: string;
  /** Code entity containing the site. */
  scope?: EntityId;
}

/** A file parsed by ctx.parse(): tree-sitter's own tree and nodes (web-tree-sitter). */
export type { Node as ParsedNode, Tree as ParsedTree } from 'web-tree-sitter';

/** A grammar a pack brings itself: the bytes of a tree-sitter .wasm file. */
export interface PackGrammar {
  name: string;
  wasm: Uint8Array;
}

/** Display hints a pack declares for its kinds. Colors are CSS colors; the UI adapts them to the theme. */
export interface KindStyle {
  label: string;
  /** Short monospace tag shown on nodes, max 4 chars (fn, svc, db, ext, scr, obj, ep, cron). */
  glyph?: string;
  color?: string;
  description?: string;
}

export interface PackRunInfo {
  name: string;
  version?: string;
  description?: string;
  source: 'builtin' | 'installed' | 'local' | 'declarative';
  /** Where it was loaded from (relative path for local/declarative, "<kit>/<pack>" for installed). */
  origin?: string;
  applied: boolean;
  /** Why it did or did not apply ("twenty-sdk in packages/twenty-apps/...", "no expo-router dependency"). */
  reason?: string;
  /** Wall time of the pack. Like generatedAt it differs between scans; everything else is deterministic. */
  ms?: number;
  nodes: number;
  links: number;
  issues: number;
  /** Error message if the pack threw; the scan continues without it. */
  error?: string;
}

export interface SystemModel {
  version: typeof SYSTEM_VERSION;
  generatedAt: string;
  /** Absolute root (informational). */
  root: string;
  rootName: string;
  packs: PackRunInfo[];
  /** Sorted by id. */
  nodes: SystemNode[];
  /** Sorted by id. */
  links: SystemLink[];
  /** Sorted by (file, line, col, id). */
  issues: SystemIssue[];
  /** Merged display hints from all packs (builtin defaults for well-known kinds, overridden by packs). */
  styles: { nodes: Record<string, KindStyle>; links: Record<string, KindStyle> };
}

// ---------------------------------------------------------------------------------------------
// Pack API
// ---------------------------------------------------------------------------------------------

export interface PackageInfo {
  /** POSIX relative dir of the package ("" for root). */
  dir: string;
  name?: string;
  /** Parsed package.json. */
  json: Record<string, unknown>;
  /** dependencies + devDependencies + peerDependencies + optionalDependencies names. */
  deps: string[];
}

export interface PackContext {
  /** Absolute root of the scan. */
  readonly root: string;
  readonly rootName: string;
  /** The code substrate (entities, relations, analyzer issues). Packs must not mutate it. */
  readonly model: Model;
  /** The TypeScript 6.0.3 module (parser + factory). Packs must not build Programs: use ast(). */
  readonly ts: typeof import('typescript');
  /** POSIX relative paths of files in the code model (TS/JS sources). */
  readonly sourceFiles: readonly string[];
  /** All packages (package.json dirs) under root, excluding ignored dirs, sorted by dir. */
  readonly packages: readonly PackageInfo[];
  /** Repo files (any type) matching POSIX glob(s) (`*`, `**`, `?`, `{a,b}`), default ignores applied, sorted. */
  glob(patterns: string | readonly string[]): string[];
  /**
   * These files will be read next, in this order. Where a virus scanner makes opening files slow, lay opens them
   * ahead. It changes nothing else, and it is worth it for some hundred files that are not in `sourceFiles`.
   */
  readSoon(files: readonly string[]): void;
  readText(rel: string): string | undefined;
  readJson<T = unknown>(rel: string): T | undefined;
  /** YAML (docker-compose etc). Returns undefined on parse error (and logs it). */
  readYaml<T = unknown>(rel: string): T | undefined;
  /** Parser-only AST of a TS/JS/TSX file (also works for files outside the code model), cached per file. */
  ast(rel: string): import('typescript').SourceFile | undefined;
  /**
   * The tree of a file in another language: one lay ships ("php", "python", "ruby", "go", "java", "csharp",
   * "rust", "kotlin") or one the pack brings. undefined when the file cannot be read, is too large, or the
   * grammar cannot be loaded. A file with syntax errors gives a tree with ERROR nodes where it is broken.
   * Positions are 0-based rows and UTF-16 columns. The tree is shared and lives until the scan ends: a pack
   * must not delete or edit it.
   */
  parse(rel: string, grammar: string | PackGrammar): import('web-tree-sitter').Tree | undefined;
  /** Evidence for a node in a parsed file (line/col of node start, trimmed line text). */
  evidenceAt(sf: import('typescript').SourceFile, node: import('typescript').Node): Evidence;
  /** Evidence for a 1-based line/col in any text file. */
  evidenceAtLine(rel: string, line: number, col?: number): Evidence;
  /** Innermost code-model entity containing the site (symbol > file), if the file is in the model. */
  entityAt(rel: string, line: number): EntityId | undefined;
  /** Nearest package.json at or above the file. */
  packageFor(rel: string): PackageInfo | undefined;
  /**
   * The folder of the repository the file is in: the nearest one above it with a ".git", "" when that is the
   * scanned folder or none. A folder of several repositories is no monorepo: they share nothing by themselves.
   */
  repositoryFor(rel: string): string;
  /** True if any package (or the given package dir) declares the dependency. */
  hasDependency(name: string | RegExp, packageDir?: string): boolean;
  /**
   * Static string value of an expression when knowable: string literal, no-substitution template,
   * same-file const initialized with a literal, `+` concatenation of those; template literals with
   * substitutions return their text with each substitution replaced by `${NAME}` when it is an env var
   * read or same-file const, else `*`. undefined if not static at all.
   */
  staticString(sf: import('typescript').SourceFile, expr: import('typescript').Expression): string | undefined;
  /**
   * The node of an outside service, by host ("api.stripe.com"), package or name ("stripe"), under the id
   * every pack uses for it: emit it with emit.node() and link to its id.
   */
  service(hostOrPackage: string): { id: string; kind: 'external'; name: string; attrs?: { host: string } };
  /** Env var name when expr reads one: process.env.X, process.env['X'], import.meta.env.X, Deno.env.get('X'), Bun.env.X. */
  envVarName(expr: import('typescript').Expression): string | undefined;
  /** Name text of a call's callee: "fetch", "axios.get", "client.people.findMany", "router.push". */
  calleeText(call: import('typescript').CallExpression | import('typescript').NewExpression): string;
  /** Visit every node of a parsed file (depth-first, source order). */
  walk(sf: import('typescript').SourceFile, visit: (node: import('typescript').Node) => void): void;
  /** Options for this pack from lay.config.json "packOptions": { "<pack>": {...} }. */
  options<T = Record<string, unknown>>(): T;
  log(message: string): void;
}

export interface PackEmitter {
  /**
   * Emit (or merge into) a node; returns its id. If a node with the same id exists, attrs are merged
   * (existing keys win), tags unioned, missing fields filled; `pack` stays the first emitter's.
   * `id` defaults to `${pack}:${kind}:${key}`.
   */
  node(node: Omit<SystemNode, 'id' | 'pack'> & { id?: string; key?: string }): string;
  /** Emit (or merge) a link between known node ids (may reference nodes emitted later; unresolved ends are dropped with a log line at the end). */
  link(link: Omit<SystemLink, 'id' | 'pack' | 'confidence'> & { confidence?: SystemLink['confidence'] }): void;
  /**
   * Emit a link whose FROM end is the owner of a code site: resolved after all packs ran to the
   * innermost node whose `entity` anchor contains the site (symbol > file > chunk/package), falling
   * back to an auto-created `code:app:<package dir>` node (kind 'app') for the site's package.
   * Nodes of kind external, datastore, object, queue, scheduler, library and config never own code sites.
   * The site is always part of the link's evidence; `evidence` adds further sites.
   */
  linkFromSite(link: Omit<SystemLink, 'id' | 'pack' | 'from' | 'confidence' | 'evidence'> & { site: Evidence; evidence?: Evidence[]; confidence?: SystemLink['confidence'] }): void;
  /** Same owner resolution for an issue's `node`. */
  issue(issue: Omit<SystemIssue, 'id' | 'pack' | 'node'> & { node?: string }): void;
  /** Bind an env var name to a node: code reading process.env.NAME as a URL/host connects to that node. */
  bindEnv(name: string, nodeId: string, evidence?: Evidence): void;
  /** Register an endpoint other packs' HTTP calls can be matched against (method '*' = any). */
  endpoint(ep: { nodeId: string; method: string; path: string; baseEnv?: string[]; host?: string }): void;
  /** Report a setting being read; the env pack counts it. Call it from extract(). */
  envRead(read: EnvReadInput): void;
  nodeStyle(kind: SystemNodeKind, style: KindStyle): void;
  linkStyle(kind: SystemLinkKind, style: KindStyle): void;
}

/** A setting a pack saw being read, in code the env pack does not read itself. */
export interface EnvReadInput {
  name: string;
  site: Evidence;
  /** The code gives a value for when it is not set, so nothing has to declare it. */
  hasDefault?: boolean;
}

/** Read-only view handed to finalize(): everything emitted by all packs so far (owner links resolved). */
export interface SystemSnapshot {
  readonly nodes: readonly SystemNode[];
  readonly links: readonly SystemLink[];
  readonly issues: readonly SystemIssue[];
  readonly envBindings: ReadonlyMap<string, { nodeId: string; evidence?: Evidence }>;
  /** What packs reported with envRead(), sorted by site. */
  readonly envReads: readonly EnvReadInput[];
  readonly endpoints: readonly { nodeId: string; method: string; path: string; baseEnv?: string[]; host?: string }[];
  node(id: string): SystemNode | undefined;
}

export interface LayPack {
  /** Unique, kebab-case: "twenty", "expo-router", "compose", "http", "env", "astro", "next". */
  name: string;
  version?: string;
  description?: string;
  /** Features of lay the pack cannot do without ("parsers"); lay refuses to import it when it lacks one. */
  requires?: string[];
  /** Packs that must run before this one (their nodes/bindings are visible in finalize). */
  after?: string[];
  /** Cheap check: does this pack apply to the repo? */
  detect(ctx: PackContext): boolean | { applies: boolean; reason?: string };
  /**
   * A second chance for a pack whose detect() said no: asked after every pack's extract(), with what they
   * emitted. A yes runs this pack's extract() and finalize().
   */
  detectLate?(ctx: PackContext, system: SystemSnapshot): boolean | { applies: boolean; reason?: string };
  /** Emit nodes/links/issues. Must be deterministic. */
  extract(ctx: PackContext, emit: PackEmitter): void | Promise<void>;
  /** Optional cross-pack pass after every pack's extract (e.g. match HTTP calls to endpoints, flag unknown objects). */
  finalize?(ctx: PackContext, emit: PackEmitter, system: SystemSnapshot): void | Promise<void>;
}

/** Identity helper for authoring packs with type checking. */
export function definePack(pack: LayPack): LayPack {
  return pack;
}

// ---------------------------------------------------------------------------------------------
// Declarative packs: simple pattern models anyone can write in JSON
// ---------------------------------------------------------------------------------------------

/**
 * Example (Supabase tables):
 * {
 *   "name": "supabase",
 *   "detect": { "dependency": "@supabase/supabase-js" },
 *   "nodeStyles": { "table": { "label": "table", "glyph": "tbl", "color": "#3ecf8e" } },
 *   "nodes": [ { "id": "supabase:system:db", "kind": "datastore", "name": "Supabase" } ],
 *   "rules": [
 *     { "call": "*.from", "arg": 0,
 *       "node": { "kind": "table", "key": "{arg0}", "name": "{arg0}", "parent": "supabase:system:db" },
 *       "link": { "kind": "reads" } },
 *     { "call": ["*.insert", "*.update", "*.upsert", "*.delete"], "chainArg": { "call": "*.from", "arg": 0 },
 *       "node": { "kind": "table", "key": "{arg0}" }, "link": { "kind": "writes" } }
 *   ]
 * }
 */
export interface DeclarativePack {
  name: string;
  version?: string;
  description?: string;
  /** Applies if ANY condition matches. Omit = always. */
  detect?: {
    dependency?: string | string[];
    file?: string | string[]; // glob(s) that must match at least one repo file
  };
  nodeStyles?: Record<string, KindStyle>;
  linkStyles?: Record<string, KindStyle>;
  /** Static nodes always emitted when the pack applies. */
  nodes?: Array<Omit<SystemNode, 'pack'>>;
  rules: DeclarativeRule[];
}

export interface DeclarativeRule {
  /** Callee pattern(s) matched against calleeText: exact ("fetchUsers"), "*.from" (any receiver), "client.*.findMany", regex "/^create\\w*Record$/". */
  call?: string | string[];
  /** JSX tag pattern(s) instead of a call: "Link", "Ui.*". */
  jsx?: string | string[];
  /** Import specifier pattern: the rule fires once per import site of a matching module ("stripe", "@aws-sdk/*"). */
  import?: string | string[];
  /** Which call argument (0-based) provides {arg0}; must be a static string or the rule does not fire. */
  arg?: number;
  /** JSX attribute providing {attr} (e.g. "href"). */
  attr?: string;
  /** For chained calls (db.from('x').insert()): take {arg0} from an earlier call in the chain matching this. */
  chainArg?: { call: string | string[]; arg: number };
  /** Only fire in files matching these globs. */
  files?: string | string[];
  /** Node to emit/merge (templated with {arg0}, {attr}, {import}, {file}, {package}). Optional for link-only rules with `to`. */
  node?: { kind: string; key: string; name?: string; parent?: string; attrs?: Record<string, AttrValue> };
  /** Link from the owner of the site to the rule's node (or to an explicit node id template). */
  link?: { kind: string; to?: string; confidence?: 'declared' | 'inferred'; attrs?: Record<string, AttrValue> };
  /** Instead of / in addition to a link: an issue when the templated target node does not exist after all packs ran. */
  issueIfMissing?: { kind: string; severity: IssueSeverity; message: string };
}

/** lay.config.json at the scan root (all optional). */
export interface LayConfig {
  /**
   * Code-model scope: root-relative directories (or globs). When set, the analyzer discovers programs inside EACH of
   * them independently (multi-repo: each is its own package with its own tsconfig/workspaces) and analyzes nothing else.
   * Unset = the whole root. A config file may live anywhere (CLI --config <path>): include, exclude and packInclude are
   * relative to the scan root; "packs" paths are relative to the config file's directory.
   */
  include?: string[];
  /**
   * Packages that are never marked as broken: npm package names or patterns ("react", "@scope/*", "*" for all),
   * which also cover the project's own workspace packages. Issues about them (undeclared dependency, workspace
   * package without such an entry, missing export) are left out of the scan.
   */
  ignorePackages?: string[];
  /**
   * The most source files one scan reads; a project with more is refused with a message that says how to narrow it.
   * Default 50,000; 0 = no limit.
   */
  maxFiles?: number;
  /** Extra root-relative dirs/globs packs may READ (ctx.glob/readText) beyond include, e.g. deploy/ or a server's source. */
  packInclude?: string[];
  /** Extra local pack modules or declarative pack JSON files. */
  packs?: string[];
  /** Inline declarative packs. */
  declarativePacks?: DeclarativePack[];
  /** Builtin or local pack names to disable. */
  disable?: string[];
  /** Per-pack options, available via ctx.options(). */
  packOptions?: Record<string, Record<string, unknown>>;
  /** Extra ignore globs for the analyzer and packs. */
  exclude?: string[];
  security?: {
    /** Packages whose names `lay security` never sends: names or patterns ("@acme/*", "acme/*"). */
    neverSend?: string[];
  };
}

// ---------------------------------------------------------------------------------------------
// Runtime entry point (implemented in src/system/index.ts)
// ---------------------------------------------------------------------------------------------

export interface RunSystemOptions {
  root: string;
  model: Model;
  /** Only run these packs (names). */
  only?: string[];
  /** Additional packs passed programmatically (tests, embedders). */
  extraPacks?: LayPack[];
  onProgress?: (message: string) => void;
  /** Use this config instead of reading <root>/lay.config.json. */
  config?: LayConfig;
  /** A config file anywhere (CLI --config); ignored when `config` is given. */
  configPath?: string;
  /** Load packs/<name> next to the runtime (default true). */
  builtins?: boolean;
  /** Load lay-packs/, "packs" and "declarativePacks" (default true). False loads none of them. */
  localPacks?: boolean;
  /**
   * Also import the local packs that are code (.mjs, .js, .cjs, .ts). Default false: importing one runs
   * whatever the project put in it, so only the person running lay may ask for that (--local-packs).
   */
  localCode?: boolean;
  /**
   * Also load the kits the person installed (<LAY_HOME>/packs). Default false, so that a scan depends on
   * the project alone unless the caller asks; the CLI asks (--no-installed-packs says no).
   */
  installedPacks?: boolean;
}

/** src/system/index.ts exports: runSystem(options): Promise<SystemModel>, definePack, builtinPacks(): Promise<LayPack[]>,
 *  loadConfig(root, configPath?): LayConfig, and re-exports these types. */
export type RunSystem = (options: RunSystemOptions) => Promise<SystemModel>;

// ---------------------------------------------------------------------------------------------
// HTTP API shapes for the System view (served by src/server, consumed by ui/src/system)
// ---------------------------------------------------------------------------------------------

/** GET /api/system -> SystemModel (whole graph; it is small compared to the code model). */

/** GET /api/system/node?id= */
export interface SystemNodeDetail {
  node: SystemNode;
  /** Ancestors nearest first. */
  ancestors: SystemNode[];
  children: SystemNode[];
  outgoing: Array<{ link: SystemLink; other: SystemNode }>;
  incoming: Array<{ link: SystemLink; other: SystemNode }>;
  /** Issues whose node is this node or a descendant. */
  issues: SystemIssue[];
}
