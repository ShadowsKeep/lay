# lay — design and module contracts

`lay` keeps a developer's mental model aligned with a fast-changing
TypeScript codebase. It builds a **typed, deterministic, evidence-backed model** of the
code (the substrate) and offers several **projections** of it: Map, Table, Flow, Summary,
Inspector, Diff. It is not an AI and never guesses: every relation points at the source
location that justifies it.

Principles:

- **Evidence-backed** — show where a claim came from. Every relation has `file:line` evidence;
  the UI can always open the exact source.
- **Operator-first** — dense, precise, keyboard-driven, repeatable answers. Same input, same output.
- **Projection-aware** — maps, tables, flows and summaries are lenses over one typed substrate
  (`src/model/types.ts`). Projections never re-parse code.
- **Summary-based exploration** — meaningful project chunks, nested expansion, aggregate
  relationships, inspectable evidence.
- **Continuously updated** — `lay serve --watch` re-analyzes changed files and pushes updates.

## Stack

- Node ≥ 22.12 (developed on 24), ESM, TypeScript source compiled with `tsc` to `dist/`.
- Analyzer engine: the TypeScript **6.0.3** compiler API (`typescript` package pinned to 6.0.3).
  TypeScript 7 is the native port and only ships an unstable API, so do not use it.
- Workbench UI: Preact + Vite (`ui/`, built to `dist/ui/`), graph layout with `elkjs`, SVG rendering.
- Tests: Vitest (`test/`), fixtures under `test/fixtures/`.
- No database: the model is JSON (`model.ndjson` in an output folder outside the project; see "Read only"
  below).
- lay is read only towards the projects it reads (see "Read only" below).

## Layout and ownership

```
src/model/types.ts      substrate types (FROZEN contract — do not change without updating all users)
src/model/api.ts        projection result types (FROZEN contract)
src/analyze/            analyzer: Program building, fact extraction, chunks, incremental    [analyzer]
src/query/              ModelIndex + projections (search, detail, aggregate, flow, path,
                        summary, table, cycles, tree)                                         [query]
src/diff/               diffModels + git ref materialization                                 [query]
src/store/              load/save model JSON                                                  [server]
src/server/             HTTP API + SSE + static UI                                            [server]
src/cli.ts              `lay` command                                                         [server]
src/version.ts          export const VERSION = '0.1.0'                                        [server]
ui/                     workbench SPA                                                          [ui]
test/                   vitest tests; test/fixtures/sample-app is the shared fixture project  [analyzer owns fixture]
```

## Module contracts (exact exports other modules rely on)

### `src/analyze/index.ts`

```ts
export interface AnalyzeOptions {
  root: string;              // absolute path of the repo/folder to analyze
  tsconfig?: string;         // explicit tsconfig path (absolute or relative to root)
  exclude?: string[];        // extra glob-ish dir names / path prefixes to skip
  source?: string;           // Model.source label, default "working tree"
  onProgress?: (message: string) => void;
}
export function analyze(options: AnalyzeOptions): Promise<Model>;

export class IncrementalAnalyzer {
  constructor(options: AnalyzeOptions);
  /** Full analysis; keeps Program + per-file fact partitions for later updates. */
  init(): Promise<Model>;
  /** Absolute paths of changed/added/deleted files (any extension; non-source files are ignored).
   *  Re-extracts the changed files plus the files that import them, rebuilds structure, returns the new model.
   *  changedFiles = POSIX relative paths whose facts changed. */
  update(changedAbsPaths: string[]): Promise<{ model: Model; changedFiles: string[] }>;
  /** True if a path should trigger an update (source extension, not ignored). */
  isRelevant(absPath: string): boolean;
  dispose(): void;
}
```

### `src/query/index.ts`

```ts
export class ModelIndex {
  constructor(model: Model);
  readonly model: Model;
  get(id: EntityId): Entity | undefined;
  summary(id: EntityId): EntitySummary;              // throws on unknown id
  children(id: EntityId): Entity[];                  // structure first (packages, chunks), then files, then symbols by line
  ancestors(id: EntityId): Entity[];                 // nearest first
  out(id: EntityId, kinds?: RelationKind[]): Relation[];
  in(id: EntityId, kinds?: RelationKind[]): Relation[];
  relation(id: string): Relation | undefined;
  descendantsOf(id: EntityId): EntityId[];          // all entities under id (not including id)
}
export function meta(ix: ModelIndex, extra: { revision: number; watching: boolean; hasDiff: boolean }): MetaResponse;
export function tree(ix: ModelIndex, parentId?: EntityId): TreeNode[];
export function search(ix: ModelIndex, q: string, opts?: { kinds?: EntityKind[]; limit?: number }): SearchHit[];
export function entityDetail(ix: ModelIndex, id: EntityId): EntityDetail;
export function relationDetail(ix: ModelIndex, id: string): RelationDetail;
export function aggregate(ix: ModelIndex, req: AggregateRequest): AggregateGraph;
export function edgeDetail(ix: ModelIndex, from: EntityId, to: EntityId, req: Omit<AggregateRequest, 'expanded' | 'root'>): EdgeDetail;
export function flow(ix: ModelIndex, opts: { id: EntityId; direction: 'out' | 'in'; kinds?: RelationKind[]; depth?: number }): FlowNode;
export function findPaths(ix: ModelIndex, from: EntityId, to: EntityId, opts?: { kinds?: RelationKind[]; max?: number }): PathResult;
export function summarize(ix: ModelIndex, id: EntityId): Summary;
export function table(ix: ModelIndex, opts: { kind?: EntityKind | 'symbol' | 'structure'; parent?: EntityId; sort?: TableSortKey; dir?: 'asc' | 'desc'; limit?: number; offset?: number; q?: string }): TableResult;
export function cycles(ix: ModelIndex): Cycle[];
```

Unknown ids throw `new NotFoundError(id)` (exported from `src/query/index.ts`); the server maps it to 404.

### `src/diff/index.ts`

```ts
export function diffModels(base: Model, head: Model): ModelDiff;
/** Write the files of `ref` into a temporary folder outside the project (from ls-tree + cat-file: no
 *  worktree, no checkout, no link), analyze it with source "git:<ref>", remove the folder, return the model.
 *  The ref's folder sees the project's node_modules in memory only. */
export function analyzeGitRef(root: string, ref: string, options?: Partial<AnalyzeOptions>): Promise<Model>;
```

### `src/store/index.ts`

```ts
export function defaultOutDir(root: string): string;        // src/store/outdir.ts: <LAY_HOME or ~/.lay>/projects/<name>-<hash>
export function saveModel(outDir: string, model: Model): Promise<string>; // writes model.ndjson atomically; a folder it creates gets a .gitignore containing "*"; returns path
export function loadModel(outDir: string): Promise<Model | undefined>;
```

### `src/server/index.ts`

```ts
export interface ServerOptions {
  port?: number;            // default 4777; if taken, try the next 10 ports
  host?: string;            // default 127.0.0.1 (never 0.0.0.0 by default)
  root: string;             // absolute repo root, used by /api/source (must stay inside root)
  uiDir: string;            // built UI directory (dist/ui)
  getIndex: () => ModelIndex;
  getDiff?: () => ModelDiff | undefined;
  watching?: boolean;
}
export interface RunningServer { url: string; port: number; notify(event: ModelEvent): void; close(): Promise<void> }
export function startServer(options: ServerOptions): Promise<RunningServer>;
```

## HTTP API (JSON; ids always passed as URL-encoded query params, never path segments)

| Method & path | Response type (src/model/api.ts) |
|---|---|
| GET `/api/meta` | `MetaResponse` |
| GET `/api/tree?id=` | `TreeNode[]` (omit id for root's children) |
| GET `/api/entity?id=` | `EntityDetail` |
| GET `/api/relation?id=` | `RelationDetail` |
| GET `/api/search?q=&kinds=a,b&limit=` | `SearchHit[]` |
| POST `/api/aggregate` body `AggregateRequest` | `AggregateGraph` |
| GET `/api/edge?from=&to=&kinds=&externals=&hideTests=` | `EdgeDetail` |
| GET `/api/flow?id=&direction=&kinds=&depth=` | `FlowNode` |
| GET `/api/path?from=&to=&kinds=` | `PathResult` |
| GET `/api/summary?id=` | `Summary` |
| GET `/api/table?kind=&parent=&sort=&dir=&limit=&offset=&q=` | `TableResult` |
| GET `/api/cycles` | `Cycle[]` |
| GET `/api/source?file=&line=&context=` | `SourceExcerpt` (403 if the path escapes root) |
| GET `/api/diff` | `ModelDiff` or 404 |
| GET `/api/events` | SSE stream, event `model`, data `ModelEvent`; comment ping every 25 s |
| GET `/*` | static files from uiDir; unknown non-/api paths fall back to index.html |

Errors: `{ "error": string }` with 400 (bad params), 404 (unknown id), 500.

## CLI (`lay`)

The core commands (`lay help` lists all of them):

```
lay scan [dir] [--out <dir>] [--tsconfig <path>] [--json]      analyze and write model.ndjson; print stats (or JSON stats)
lay serve [dir] [--port N] [--watch] [--open] [--out <dir>] [--diff <git-ref>] [--rescan]
                                                                 load model (scan if missing/--rescan), serve workbench;
                                                                 --watch: incremental re-analysis + live push
lay watch [dir] ...                                              = serve --watch
lay diff <git-ref> [dir] [--format text|md|json] [--out <dir>]   compare working tree with <git-ref>
lay query <cmd> [dir] [--json]                                   cmd: search <q> | show <id-or-name> | deps <id-or-name>
                                                                 | callers <id-or-name> | flow <id-or-name> [--in] [--depth N]
                                                                 | path <a> <b> | summary <id-or-name> | cycles | table [--kind K] [--sort S]
lay --version | lay help
```

Commands that load packs or live sources also take `--local-packs` (see "Read only").

`<id-or-name>`: an exact entity id, else the best search hit (print which one was chosen).
Text output is dense and aligned, one fact per line, with `file:line` on evidence lines.
Errors print one line. The exit code is 1, or 2 when lay refuses a folder or a kit, or a test cannot run.

## Read only

lay never creates, changes or deletes anything in a project it reads, `.git` included, and runs none of its
code unless asked.

- **Output** (`src/store/outdir.ts`, one helper for every command): by default
  `<LAY_HOME or ~/.lay>/projects/<basename>-<12 hex of sha256 of the root's real path, lower-cased on
  Windows>`. Every output folder is judged by its real path (junctions, symlinks, 8.3 names). Exit 2 with one
  sentence when it is the root or inside it, or inside the repository around the root or its git directories,
  or inside any other git repository. `LAY_HOME` must be absolute, without `~`, and so must `HOME` /
  `USERPROFILE` when `LAY_HOME` is not set. `--out` is also refused when it is a non-empty folder that is not a
  lay output folder. A repository whose work-tree top is exactly the home folder is let through except for
  `--out`; a git directory never is. On Windows `LAY_HOME` and `--out` may not hold a name ending in a dot or a
  space, or with a `:`. A folder replaced by a link while lay runs gets no more writes.
- A lay output folder has the `.lay-output` marker, or holds only lay's file names with at least one file lay
  wrote. A `.gitignore` is written only into a folder lay created.
- A file lay would replace or append to must start the way lay writes it (or be empty), marker or not.
- Nothing is written through a link or into a file with a second hard link. Retention deletes only lay's day
  files, in a marked folder, after a write (reading never deletes).
- **Project code** (`lay-packs/*.mjs|js`, code packs named by a config, module paths in `live.sources` or
  `--source`) runs only with `--local-packs`. What was skipped is named in one line.
- **Programs** (`src/which.ts`): a bare name is looked up in the absolute entries of `PATH`, never in the
  current folder; `live run` takes a program of the project by bare name only with `--local-packs`. The
  preload of `live run` and `live env` is lay's own unless `--local-packs`.
- **Git** (`src/diff/git.ts`): `rev-parse`, `ls-tree` and `cat-file` only, with an allowlist of environment
  variables (no `GIT_*` of the caller) and trace2 off. Filtered files (`src/diff/attributes.ts` reads the
  gitattributes files; no filter runs) get the working copy's bytes on both sides.

`test/no-write.test.ts` runs the commands and endpoints against a fixture repository and compares every file
before and after.

## Analyzer rules

### What gets analyzed
- Root `tsconfig.json` if present: honor its `files`/`include`/`exclude`, compiler options and
  project `references` (each referenced tsconfig becomes another Program; a file is owned by
  the first Program that includes it).
- Also any `tsconfig.json` in workspace package dirs (package.json `workspaces`, or
  `pnpm-workspace.yaml` globs) not already referenced.
- No tsconfig: infer one Program over every `.ts .tsx .mts .cts .js .jsx .mjs .cjs` file under root
  with `allowJs`, `jsx: preserve`, `moduleResolution: bundler`, `module: esnext`.
- Always force: `noEmit: true`, `ignoreDeprecations: "6.0"`, `skipLibCheck: true`; set `allowJs`
  so JS files referenced by the project are included.
- Never analyze (as model files): anything under `node_modules`, `.git`, `.lay`, `dist`, `build`,
  `out`, `coverage`, `.next`, `.expo`, `.turbo`, `.vercel`, `ios/Pods`, `android/build`, plus
  `--exclude`; `.d.ts` files inside node_modules or lib. Project `.d.ts` files are included with tag `declaration`.
- Tests: file paths matching `*.test.*`, `*.spec.*`, `__tests__/`, `test/`, `tests/`, `e2e/` get tag `test`.

### Entities
- One `file:` entity per analyzed source file (`loc` = line count, `hash` = sha1 of contents, first 12 hex).
- Symbols: top-level declarations (function, class, interface, type alias, enum, variable
  declarations incl. destructured names), class methods/getters/setters/constructors as `method`
  (constructor name "constructor"), and the default export. Not locals inside functions.
  Namespace/module declarations: their members are qualified "Ns.member" with kind of the member.
- Kind refinement: a function or const initialized with an arrow/function expression is
  `component` if the file is .tsx/.jsx, the name is PascalCase and its body contains JSX, or it is
  wrapped in `memo(...)`/`forwardRef(...)`; `hook` if the name matches `/^use[A-Z0-9]/`; else `function`.
  A const with any other initializer is `variable`.
- `exported`: true if exported by its module in any form (including `export default`, `export { x as y }`).
- `signature`: the declaration header printed from source (up to the body start), whitespace collapsed,
  max 300 chars; for variables `const name: <checker type>` (type text truncated to 200).
- `doc`: first sentence of the JSDoc, max 200 chars.
- `hash`: sha1 of the declaration text with whitespace runs collapsed, first 12 hex.
- `route`: files under an `app/` directory of an Expo Router or Next app (detected by `expo-router`
  or `next` in the nearest package.json dependencies) become tag `route` with the URL path:
  strip extension, drop `(group)` segments, `index` -> parent, `_layout`/`layout` files get tag `route`
  and route `<path> (layout)`. Next `pages/` dir likewise.
- `entry`: files that are package.json `main`/`module`/`bin`/`exports` targets (mapped back to source
  when they point at dist by matching basename under src), or `index.ts(x)` at a package root,
  or Expo `App.tsx`.
- Externals: one `ext:<pkg>` per distinct bare module specifier package name (scoped = first two
  segments; `node:` prefix kept; bare node builtins like `fs` normalized to `node:fs`).
  When a call/reference resolves to a declaration under `node_modules`, the package name is taken
  from the path after the LAST `node_modules/` segment, and `@types/` packages map back to the real
  package: `@types/react` -> `ext:react`, `@types/scope__pkg` -> `ext:@scope/pkg`, `@types/node` -> `ext:node`
  (only when no more specific `node:x` specifier applies).

### Windows / paths / performance
- Root paths may contain spaces and Windows drive casing (`C:/Users/Some One/...`). Derive every
  relative path by comparing against root case-insensitively on win32, keeping the on-disk casing of the
  file; ids never contain backslashes, drive letters or absolute paths; never emit two ids that differ only by case.
- `analyze()` never writes anything inside the analyzed root.
- Use `checker.getSymbolAtLocation` on identifiers/callees only; avoid `getTypeAtLocation` except for
  variable signatures. Target: a 355-file Expo app analyzes in under ~30 s warm (program build alone ~7 s).

### Relations (evidence sites always in the file of `from`)
- `imports`: file -> resolved project file, or -> ext. Resolution through tsconfig paths/baseUrl,
  index files, extensions. Unresolved relative imports produce a diagnostic (warn), no relation.
  Unresolved bare specifiers still map to `ext:<pkg>` by name. Includes `import`, `import type`
  (attrs.typeOnly when all sites are type-only), `export ... from` (attrs.reexport),
  `require('x')` and `import('x')` with string literals (attrs.dynamic).
- `exports`: file -> each symbol it exposes. Re-exports point at the original declaration
  (follow aliases); `export *` expands to the target module's exports at analysis time.
- `calls`: CallExpression / NewExpression / TaggedTemplate whose callee resolves (via
  `checker.getSymbolAtLocation` + `getAliasedSymbol`) to a declaration in a project file
  (-> that symbol entity) or in node_modules (-> `ext:<pkg>` of that file's package). Declarations in
  the TS lib (lib.*.d.ts) or unresolvable callees are ignored. `from` = innermost enclosing
  model symbol (method > function/const > file for top-level code). Calls to a method resolve to the
  `sym:file#Class.method` entity.
- `renders`: JSX opening/self-closing element whose tag resolves like a call (intrinsic lowercase
  elements ignored).
- `references`: any other identifier (value or type position) resolving to a different model symbol
  or external, excluding the declaration name itself, import/export specifier names, and sites already
  recorded as calls/renders at the same position. attrs.typeOnly when all sites are in type positions.
- `extends` / `implements`: heritage clauses resolved like references.
- Self relations (from === to) are dropped. Relations to symbols of the same file are kept.

### Chunks
- Every directory that (transitively) contains an analyzed file is a candidate. Root -> `project:.`.
  Workspace package roots -> `package:<dir>` (name = package.json name).
- **Collapse chains**: a candidate dir with no files of its own and exactly one child dir is merged
  into that child; the child's chunk name becomes the joined label ("src/app", "app/(tabs)").
  The merged-away dir gets no entity. Chunk id uses the deepest dir path.
- `parent` of a chunk/file = the nearest ancestor that has an entity (chunk/package/project).
- Structure entities: `loc` = sum of file loc; `file` = their dir path ("" for project).

### Determinism & diagnostics
- Sorting per `types.ts`. Evidence `text` = trimmed line, max 200 chars.
- Diagnostics: one `info` per tsconfig used / inferred program, `warn` per unresolved relative
  import, `warn` per file that failed to analyze (continue with the rest). Sorted by (file, line, message).

### Incremental
- Facts are partitioned by origin file: a file's partition = its file entity + its symbols + every
  relation whose evidence lives in that file. The model = structure (recomputed) + union of partitions.
- `update()`: rebuild the Program with `oldProgram` reuse, re-extract changed files + their
  importers (from the previous partition's imports), drop deleted files' partitions, recompute
  structure entities, re-sort. Debouncing is the caller's job.

## Workbench UI (ui/)

Three panes, dense monospace, dark and light themes, keyboard first.

```
┌ lay · <rootName> · 384 files · 2113 symbols · ● live r12 ──────────── [ / search ] ┐
│ TREE                │ Map │ Table │ Flow │ Summary │ Diff │ Cycles   [filters]│ INSPECTOR   │
│ ▾ project           │                                              │ fn fetchUser│
│   ▾ src        412  │        projection canvas                     │ src/api/u…:12│
│     ▸ api       38  │                                              │ signature   │
│     ▾ components 120│                                              │ calls (4)   │
│        Button.tsx   │                                              │ called by(9)│
│                     │                                              │ evidence…   │
└─────────────────────┴──────────────────────────────────────────────┴─────────────┘
```

- **Tree** (left): lazy `/api/tree`, counts (files/symbols/loc), expand with click or →/←, select with Enter.
- **Map**: `/api/aggregate`. ELK layered layout (`elk.algorithm: layered`, hierarchical so expanded
  nodes are containers). Edge width ∝ log(weight), mutual edges highlighted. Click node = select
  (Inspector), double-click = expand/collapse, click edge = show `EdgeDetail` with evidence in
  Inspector. Toggles: relation kinds, externals, hide tests. Pan/zoom (wheel + drag), fit button.
  Expanded set is kept in the URL hash so a view is shareable/repeatable.
- **Table**: `/api/table` sortable columns (name, kind, file, loc, fanIn, fanOut), kind filter,
  text filter, row click = select.
- **Flow**: `/api/flow` for the selected symbol, direction toggle (callees/callers), kinds, depth;
  collapsible tree; each edge shows its evidence line; cycles marked.
- **Summary**: `/api/summary` of the selected node rendered as dense sections.
- **Diff**: when `/api/meta.hasDiff`: added/removed/changed entities, relation changes,
  structure edge changes; Map can overlay diff (added edges green, removed red).
- **Cycles**: `/api/cycles` list.
- **Inspector** (right): `/api/entity` — kind, id, location (`file:line`, click = source preview),
  signature, doc, tags, ancestors breadcrumb, children, relation groups with evidence. Every evidence
  line opens an inline source excerpt (`/api/source`) and has an "open in editor" link
  `vscode://file/<absPath>:<line>:<col>`.
- **Search**: `/` or Ctrl+K opens a palette over `/api/search`; Enter selects; selection syncs all panes.
- **Live**: subscribe to `/api/events`; on `model` refetch current projection and briefly highlight
  entities in `changedFiles`. Header shows revision and live status.
- Keyboard: `/` search, `1`–`8` tabs, `Esc` close/clear, `[`/`]` back/forward through selection history.

---

# v0.2 additions: broken links, scale, contract clarifications

Purpose (from the user): see how code written by AI agents links together, and spot broken links
between pieces of code and against how the system needs to work. This is a **feature** of lay, not
its focus: lay stays a general codebase model + workbench. Main real-world target: a Twenty CRM
monorepo (~13k TS files, 17 workspace packages, often without node_modules) plus ~20 service repos.

## Broken links (Issue model, see `Issue` in src/model/types.ts)

| kind | severity | source | produced by |
|---|---|---|---|
| unresolved-import | error | syntax | analyzer (replaces the old "unresolved relative import" warn diagnostic) |
| missing-export | error | syntax (checker symbol resolution of import/export specifiers; no full typecheck needed) | analyzer |
| unresolved-name | error | typecheck (TS2304, TS2552) | analyzer |
| missing-member | error | typecheck (TS2339, TS2551) | analyzer |
| call-mismatch | error (TS2554/2555/2556/2349), warn (TS2345) | typecheck | analyzer |
| undeclared-dependency | warn | syntax | analyzer |
| rule-violation | rule severity (default error) | rules | query (from `lay.rules.json`) |
| import-cycle | warn | structure | query |
| orphan-file | info | structure | query |
| unused-export | info | structure | query |

Precision beats recall: one noisy run and the user stops trusting red marks.
- Typecheck issues come only from `program.getSemanticDiagnostics(sf)` for project files, filtered to the codes
  above, mapped to the innermost model entity as `scope`. `target`: the missing name / `expr.member` text /
  callee text. `related`: the entity of the type/module that lacks the member/export when resolvable.
- **Typecheck mode** `typecheck: 'auto' | 'on' | 'off'` (AnalyzeOptions, CLI `--typecheck`): `auto` = on only when
  dependencies are installed AND the analyzed file count is <= 2500; otherwise off with `Model.typecheck.reason`.
  `on` forces it. Without node_modules most type info is missing and the results are noise.
- `undeclared-dependency`: bare specifier whose package is not in the nearest package.json's
  dependencies/devDependencies/peerDependencies/optionalDependencies, not a node builtin, not a workspace
  package name, not a tsconfig paths alias. One issue per (file, package) at the first import site.
- `unresolved-import`: only for relative, tsconfig-paths and workspace-package specifiers. Unresolved bare
  third-party specifiers are never issues (they map to ext:<pkg>).
- `orphan-file` excludes: tags test/route/entry/declaration/generated, `*.config.*`, `*rc.*`, `*.setup.*`,
  `setup*.ts`, `*.stories.*`, `*.story.*`, files under `scripts/`, `bin/`, `migrations/`, `seeds/`, `__mocks__/`,
  `e2e/`, `fixtures/`, root-level files of a package, `main.ts`/`index.ts` at a package `src/` root, and files whose
  only incoming relations are non-import (e.g. referenced by a tsconfig include only). One issue per file at line 1.
- `unused-export`: exported symbol with no incoming calls/references/renders/extends/implements from any other
  entity, excluding symbols in route/entry/test/declaration files and default exports of route files.
- Incremental: when typecheck is on, `update()` recomputes semantic diagnostics for the changed files plus their
  **transitive** importers (reverse import closure), because a removed member surfaces in files that reach it
  through barrels. Syntax issues are part of the origin file's partition.
- Issue ids never contain line numbers (see Issue.id). A diff matches issues by id: `ModelDiff.issues.added`
  = newly broken links, the key answer for "what did the agent just break".

### Rules file (optional, cheap): `<root>/lay.rules.json`

```json
{ "rules": [
  { "name": "front must not import server", "from": "packages/twenty-front/**", "to": "packages/twenty-server/**",
    "kinds": ["imports"], "severity": "error" }
] }
```
Forbid-only. `from`/`to` are POSIX globs over file paths (`*` within a segment, `**` across segments); `kinds`
defaults to all relation kinds except exports. One `rule-violation` issue per violating relation per evidence
site (target = rule name, related = the `to` entity). Parse errors go to `IssuesResponse.rulesErrors`.

### API / CLI / UI
- `GET /api/issues?severity=&kind=&scope=&q=&limit=&offset=` -> `IssuesResponse` (scope = subtree entity id).
- `MetaResponse.issueCounts/typecheck/dependenciesInstalled/hasRules`, `TreeNode.issues`, `AggregateNode.issues`,
  `EntityDetail.issues/issueCounts`, `ModelDiff.issues` (see api.ts).
- `lay check [dir] [--since <git-ref>] [--severity error|warn|info] [--format text|md|json] [--fail-on error|warn|none]
  [--typecheck auto|on|off] [--out <dir>]`: scans fresh, prints issues grouped by file (`file:line:col  kind  message`),
  a summary line, exit 1 when any issue at/above `--fail-on` (default error) exists. `--since`: only issues added
  relative to the ref (via analyzeGitRef + diffModels). Designed for agent loops and CI.
- `lay query broken [dir]` = issues projection from the saved model.
- UI: new **Broken** tab (issues grouped by kind or file, severity filter, counts, each row = `file:line` + message +
  evidence line with inline source preview + select scope). Map nodes with error issues get a red badge with the
  count (warn = amber); Tree rows show the same badge. Inspector lists the entity's issues. Diff view shows
  "newly broken" and "fixed" issue lists. Header shows total error count and a note when typecheck is off and why.

## Scale (Twenty-size monorepos)

- **Store format**: `<out>/model.ndjson`: line 1 = header JSON (every Model field except entities/relations/issues,
  plus `"format":"lay-ndjson-1"`), then one JSON object per line, each tagged: `{"t":"e",...entity}`,
  `{"t":"r",...relation}`, `{"t":"i",...issue}` in model order. Written with a stream, read with readline: no
  single giant string (a 13k-file model is ~300 MB+ compact JSON, near V8's max string length). `loadModel`
  still reads a legacy `model.json` if no ndjson exists. Writes stay atomic (temp + rename).
- **Workspace package resolution without node_modules**: a bare specifier whose package name is a workspace package
  (package.json `workspaces` / pnpm-workspace) resolves to that package's SOURCE: use package.json `exports`
  (subpath -> types/import target) or `main`/`types`, then map `dist/...` (`.d.ts/.mjs/.cjs/.js`) back to `src/...`
  (`.ts/.tsx`, `index.ts(x)`), falling back to `src/<subpath>/index.ts(x)` and `src/index.ts(x)`. Such imports are
  file -> file `imports` relations (cross-package links), never ext:.
- **Multi-repo mode**: if the root has no tsconfig.json and no workspaces but immediate subdirectories contain
  package.json / tsconfig.json, each such subdirectory becomes a `package:<dir>` with its own Program(s).
- **Default excludes** add `.worktrees`, `worktrees`, `.claude`, `tmp`, `.cache`, `storybook-static`, `.docusaurus`.
- **Memory**: the CLI re-executes itself with `--max-old-space-size=<min(16384, 60% of total RAM)>` unless already
  raised or `LAY_NO_RESPAWN=1`. Programs for large repos are built and extracted one at a time, releasing each
  Program after extraction in one-shot scans.
- **Targets**: a large Twenty monorepo (10k+ files, no node_modules) scans without crashing, with
  cross-package links (twenty-front -> twenty-shared / twenty-ui) resolved to source. Report wall time and peak RSS.

## Contract clarifications (from the v0.1 build)
- Query params: booleans are `true`/`false`; arrays are comma-joined (`kinds=imports,calls`).
- `GET /api/edge` also accepts `expanded=<comma-joined ids>` and `root=<id>`; with them `total` matches the edge weight.
- `EXTERNALS_GROUP_ID = 'group:externals'` (exported from api.ts) is the synthetic container of ext:* nodes;
  `AggregateNode.synthetic: true` marks it.
- File entities report `files: 1` in TreeNode/AggregateNode.
- Externals naming: when the alias chain of a call/reference/render starts at a bare import specifier, the target is
  `ext:<package of that specifier>` (e.g. @tanstack/react-query, not @tanstack/query-core). The declaring-package
  rule applies only to ambient globals with no import (jest, process, JSX).
- Expo Router special files: `+html.tsx`, `+native-intent.ts` get tag `entry`, not `route`; `+not-found` is a route;
  `*+api.ts` files are routes with route `<path> (api)`.
- `src/version.ts` is the single tool version; the analyzer imports it.
- Root `npx vitest run` runs `test/**` and `ui/src/**` tests.
