# How lay is built

lay reads a TypeScript codebase and builds a model of it. The model is typed, deterministic and backed by
evidence: every relation points at the file and line that prove it. lay shows that one model in several ways,
such as a map, a table, a call flow, a summary and a diff. It is not an AI and it does not guess.

This page says how lay is built and why. To use it, start with the [README](../README.md).

## Principles

- **Evidence-backed.** You can check every claim. Each relation carries `file:line`, and the workbench opens
  that source.
- **Repeatable.** The same input gives the same output. Two runs can be compared, and a script can rely on the
  result.
- **One model, many views.** Maps, tables, flows and summaries all read the model in `src/model/types.ts`. No
  view parses code again, so views cannot disagree.
- **Explore by parts.** A large codebase is read as parts that open into smaller parts, with totals on the
  links between them. Every link opens to its evidence.
- **Stays current.** `lay serve --watch` analyzes changed files again and pushes the update to the browser.
- **Read only.** lay does not change the projects it reads.

## Stack

- Node 22.12 or newer. ESM. TypeScript, compiled with `tsc` to `dist/`.
- The analyzer uses the TypeScript compiler API. The `typescript` package is pinned to 6.0.3, because
  TypeScript 7 is the native port and only ships an unstable API.
- The workbench is Preact, built with Vite (`ui/` to `dist/ui/`). Graph layout is `elkjs`. Drawing is SVG.
- Tests use Vitest. `npx vitest run` in the root runs `test/**` and `ui/src/**`. Fixture projects are in
  `test/fixtures/`; `test/fixtures/sample-app` is the shared one.
- There is no database. The model is a file in an output folder outside the project (see "Read only").

## Layout

```
src/model/types.ts   types of the model; everything else is built on them
src/model/api.ts     shapes of query results, shared with the workbench
src/analyze/         finds files, builds TypeScript programs, extracts facts, updates them
src/query/           ModelIndex and the views over it; broken links found from the graph; rules
src/diff/            compares two models; reads the files of a git ref
src/store/           saves and loads the model; picks the output folder
src/server/          HTTP API, event stream, static files of the workbench
src/system/          how the code runs and connects: packs, kits, the user map
src/live/            real traffic laid over the system map
src/mcp/             the MCP server for AI tools
src/security/        lockfiles, the services that know about vulnerabilities, the report
src/cli.ts           the `lay` command: checks the Node version, then loads cli-main.ts
src/cli-main.ts      the commands
src/which.ts         finds programs on PATH
src/version.ts       the version lay reports and records in models
ui/                  the workbench
desktop/             the desktop app
packages/lay-map/    the package for a hand-written map and for reporting live traffic
skills/lay/          the skill for AI tools
examples/            an example system and example packs
test/                tests
```

`cli.ts` is separate from `cli-main.ts` because Node links all static imports before it runs any code. An old
Node could fail while loading, before lay could say why. So `cli.ts` imports only Node built-ins, checks the
version, and then loads the rest. On a Node that is too old it prints one line and exits 2.

## Module contracts

These are the exports that other modules rely on. The source has the full types.

### `src/analyze/index.ts`

```ts
export interface AnalyzeOptions {
  root: string;          // absolute path of the folder to analyze
  tsconfig?: string;     // a tsconfig to use (absolute, or relative to root)
  exclude?: string[];    // extra folder names or path prefixes to skip
  include?: string[];    // only these folders or globs; each is its own project
  source?: string;       // label of the model, default "working tree"
  typecheck?: 'auto' | 'on' | 'off';
  onProgress?: (message: string) => void;
}
export function analyze(options: AnalyzeOptions): Promise<Model>;

export class IncrementalAnalyzer {
  constructor(options: AnalyzeOptions);
  init(): Promise<Model>;                  // full analysis; keeps the facts of each file for later updates
  update(changedAbsPaths: string[]): Promise<{ model: Model; changedFiles: string[] }>;
  isRelevant(absPath: string): boolean;    // should a change to this path cause an update?
  dispose(): void;
}
```

`update` takes changed, added and deleted files, and ignores files that are not source files. `changedFiles`
holds the relative paths whose facts changed.

### `src/query/index.ts`

```ts
export class ModelIndex {
  constructor(model: Model, opts?: { rules?: RulesConfig });
  readonly model: Model;
  get(id): Entity | undefined;
  summary(id): EntitySummary;          // throws on an unknown id
  children(id): Entity[];              // packages and chunks first, then files, then symbols by line
  ancestors(id): Entity[];             // nearest first
  out(id, kinds?): Relation[];
  in(id, kinds?): Relation[];
  relation(id): Relation | undefined;
  descendantsOf(id): EntityId[];       // everything under id, not id itself
}
export function meta(ix, extra: { revision; watching; hasDiff }): MetaResponse;
export function tree(ix, parentId?): TreeNode[];
export function search(ix, q, opts?: { kinds?; limit? }): SearchHit[];
export function entityDetail(ix, id): EntityDetail;
export function relationDetail(ix, id): RelationDetail;
export function aggregate(ix, req: AggregateRequest): AggregateGraph;
export function edgeDetail(ix, from, to, req): EdgeDetail;
export function flow(ix, opts: { id; direction: 'out' | 'in'; kinds?; depth? }): FlowNode;
export function findPaths(ix, from, to, opts?: { kinds?; max? }): PathResult;
export function summarize(ix, id): Summary;
export function table(ix, opts: { kind?; parent?; sort?; dir?; limit?; offset?; q? }): TableResult;
export function cycles(ix): Cycle[];
export function issues(ix, opts?): IssuesResponse;
```

Every list is sorted, with a tie-break on the id, so the order of a `Map` or `Set` never shows in a result.
An unknown id throws `NotFoundError`, which the server turns into 404.

### `src/diff/index.ts`

```ts
export function diffModels(base: Model, head: Model, opts?: DiffOptions): ModelDiff;
export function analyzeGitRef(root: string, ref: string, options?: GitAnalyzeOptions): Promise<Model>;
```

`diffModels` matches by id. An entity counts as changed when its signature, export state, kind or hash
differs. Issues are matched by id too, so `ModelDiff.issues.added` lists the newly broken links. That is the
question after an edit: what did it break?

`analyzeGitRef` writes the files of the ref into a temporary folder outside the project, using `ls-tree` and
`cat-file`. There is no worktree, no checkout and no link. It analyzes the folder with source `git:<ref>`,
removes it, and returns the model with the real root. The folder sees the project's `node_modules` in memory
only.

### `src/store/index.ts`

```ts
export function defaultOutDir(root: string): string;     // <LAY_HOME or ~/.lay>/projects/<name>-<hash>
export function saveModel(outDir: string, model: Model): Promise<string>;    // returns the path
export function loadModel(outDir: string): Promise<Model | undefined>;
export function loadRules(root: string): Promise<RulesConfig | undefined>;
```

`saveModel` writes `model.ndjson` atomically (see "Scale" for the format). A folder that it creates gets a
`.gitignore` that contains `*`.

### `src/server/index.ts`

```ts
export interface ServerOptions {
  port?: number;                 // default 4777; if it is taken, the next 10 ports are tried
  host?: string;                 // default 127.0.0.1
  root: string;                  // /api/source reads only inside this folder
  uiDir: string;                 // the built workbench
  getIndex: () => ModelIndex;    // called per request, so watch mode can swap the index
  getDiff?: () => ModelDiff | undefined;
  getSystem?: () => SystemModel | undefined | Promise<SystemModel | undefined>;
  live?: LiveHandler;            // the live traffic routes
  watching?: boolean;
}
export interface RunningServer { url: string; port: number; notify(event: ModelEvent): void; close(): Promise<void> }
export function startServer(options: ServerOptions): Promise<RunningServer>;
```

The API serves source code, so the server is careful:

- It binds 127.0.0.1 by default. On a loopback address it refuses requests whose `Host` header is not a
  loopback name. This stops DNS rebinding.
- On any other address there is no password, and `lay serve` prints a warning.
- `/api/source` reads only regular files inside the root, checked by their real path. It never serves a file
  that is named like a secrets file.

## HTTP API

The API speaks JSON. Ids are always URL-encoded query parameters, never path segments. Booleans are `true` or
`false`. Lists are joined with commas (`kinds=imports,calls`). The response types are in `src/model/api.ts`.

| Method and path | Response |
|---|---|
| GET `/api/meta` | `MetaResponse` |
| GET `/api/tree?id=` | `TreeNode[]` (no id: the children of the root) |
| GET `/api/entity?id=` | `EntityDetail` |
| GET `/api/relation?id=` | `RelationDetail` |
| GET `/api/search?q=&kinds=&limit=` | `SearchHit[]` |
| POST `/api/aggregate`, body `AggregateRequest` | `AggregateGraph` |
| GET `/api/edge?from=&to=&kinds=&externals=&hideTests=&expanded=&root=` | `EdgeDetail` |
| GET `/api/flow?id=&direction=&kinds=&depth=` | `FlowNode` |
| GET `/api/path?from=&to=&kinds=` | `PathResult` |
| GET `/api/summary?id=` | `Summary` |
| GET `/api/table?kind=&parent=&sort=&dir=&limit=&offset=&q=` | `TableResult` |
| GET `/api/cycles` | `Cycle[]` |
| GET `/api/issues?severity=&kind=&scope=&q=&limit=&offset=` | `IssuesResponse` (scope is an entity id; its subtree) |
| GET `/api/source?file=&line=&context=` | `SourceExcerpt` (403 outside the root or for a secrets file) |
| GET `/api/diff` | `ModelDiff`, or 404 without one |
| GET `/api/system`, GET `/api/system/node?id=` | the system model, or one node; 404 without one |
| GET `/api/events` | SSE stream: event `model`, data `ModelEvent`; a comment ping every 25 s |
| `/api/live/*`, `/v1/*` | live traffic (see [LIVE.md](LIVE.md)) |
| GET `/*` | static files of the workbench; unknown paths outside `/api` get `index.html` |

With `expanded` and `root`, the `total` of `/api/edge` matches the weight of the edge on the map.

The live routes do their own `Host` check, so that other senders that you allow can reach them.

Errors are `{ "error": string }` with status 400, 403, 404, 405, 413 or 500.

## CLI (`lay`)

`lay help` lists every command and option. The main ones:

```
lay scan [dir]     [--out <dir>] [--tsconfig <path>] [--exclude <x>]... [--typecheck auto|on|off] [--json]
lay check [dir]    [--since <git-ref>] [--severity error|warn|info] [--format text|md|json]
                   [--fail-on error|warn|none] [--typecheck auto|on|off] [--out <dir>]
lay serve [dir]    [--port N] [--host H] [--watch] [--open] [--out <dir>] [--diff <git-ref>] [--rescan]
                   [--typecheck auto|on|off]
lay watch [dir]    the same as serve --watch
lay diff <git-ref> [dir]    [--format text|md|json] [--out <dir>] [--typecheck auto|on|off]
lay query <cmd> [dir]       [--json] [--out <dir>]
    search <q>   show <x>   deps <x>   callers <x>   summary <x>   cycles
    flow <x> [--in] [--depth N]   path <a> <b>
    table [--kind K] [--sort S] [--dir asc|desc] [--limit N] [--offset N] [--parent <x>] [--filter text]
    broken [--severity error|warn|info] [--kind k,..] [--scope <x>] [--filter text] [--limit N] [--offset N]
lay system | packs | test | kit    how the code runs (see PACKS.md and USER-MAP.md)
lay live | ingest                  live traffic (see LIVE.md)
lay security [dir] [--format text|md|json] [--online on|off] [--fail-on malware|exploited|critical|high]
                   [--accept-unchecked <package or file>]... [--out <dir>]
lay mcp                            MCP server for AI tools (see AI.md)
lay projects [--json] <dir>...     what the last saved scan of each folder says
lay help | lay --version
```

- `serve` loads the saved scan. It scans first when there is none, when the saved one was made with other
  `include`, `exclude` or `tsconfig` settings, or with `--rescan`.
- In queries, `<x>` is an exact entity id or a name. For a name, lay takes the best search hit and says which
  one it chose.
- Text output is dense and aligned, one fact per line, with `file:line` on evidence lines.
- An error prints one line.
- The exit code is 1 for an error, and for `lay check` when an issue at or above `--fail-on` exists. It is 2
  when lay refuses a folder or a kit, when a test cannot run, or when Node is too old.
- `lay security` exits 2 when there is no answer. With `--fail-on` it exits 1 for a finding, and 2 for an old answer, a
  service that failed, or anything not checked and not accepted by name.

## Read only

lay never creates, changes or deletes anything in a project it reads, `.git` included, and runs none of its
code unless asked.

- **Output** (`src/store/outdir.ts`, one helper for every command): by default
  `<LAY_HOME or ~/.lay>/projects/<basename>-<12 hex of sha256 of the root's real path, lower-cased on
  Windows>`. Every output folder is judged by its real path (junctions, symlinks, 8.3 names). lay exits 2 with
  one sentence when the folder is the root or inside it, inside the repository around the root or its git
  directories, or inside any other git repository. `LAY_HOME` must be absolute, without `~`, and so must
  `HOME` / `USERPROFILE` when `LAY_HOME` is not set. `--out` is also refused when it is a non-empty folder that
  is not a lay output folder. A repository whose work-tree top is exactly the home folder is let through except
  for `--out`; a git directory never is. On Windows `LAY_HOME` and `--out` may not hold a name that ends in a
  dot or a space, or that has a `:`. A folder that is replaced by a link while lay runs gets no more writes.
- A lay output folder has the `.lay-output` marker, or holds only lay's file names with at least one file that
  lay wrote. A `.gitignore` is written only into a folder that lay created.
- A file that lay would replace or append to must start the way lay writes it (or be empty), marker or not.
- Nothing is written through a link or into a file with a second hard link. Retention deletes only lay's day
  files, in a marked folder, after a write (reading never deletes).
- **Project code** (`lay-packs/*.mjs|js`, code packs named by a config, module paths in `live.sources` or
  `--source`) runs only with `--local-packs`. What was skipped is named in one line.
- **Secrets**: a project's own `lay.config.json` can only name certain environment variables for lay to read.
  [SAFETY.md](SAFETY.md) lists which.
- **Programs** (`src/which.ts`): a bare name is looked up in the absolute entries of `PATH`, never in the
  current folder. `live run` takes a program of the project by bare name only with `--local-packs`. The
  preload of `live run` and `live env` is lay's own unless `--local-packs` is given.
- **Git** (`src/diff/git.ts`): `rev-parse`, `ls-tree` and `cat-file` only. git gets an allowlist of
  environment variables, so it does not see the caller's `GIT_*` variables apart from
  `GIT_CEILING_DIRECTORIES`. trace2 is off. For filtered files, `src/diff/attributes.ts` reads the
  gitattributes files; no filter runs, and both sides get the bytes of the working copy.

`test/no-write.test.ts` runs the commands and endpoints against a fixture repository and compares every file
before and after. [SAFETY.md](SAFETY.md) is the user's version of these rules.

## Security check

`src/security/` reads lockfiles and nothing else of the project's code. The steps, in order:

1. `installed/` turns each lockfile into packages with a line, their origin and who installed them. A reader never
   guesses: what it cannot read is an entry in `notChecked`, and so is a package the manifest asks for and the
   lockfile does not have. "None known" is only true for what was in the question.
2. `gate.ts` is the last check before a name may leave: a public registry's own rules for names and versions.
3. `services.ts` asks through `net.ts`: fixed addresses, no redirects, a size limit, one retry, 8 requests at a time.
4. `check.ts` puts the answers together. A service that fails keeps its earlier answer, marked as such. A list that is
   empty, or that has entries lay cannot read, counts as a failure. Versions that may
   fix something are asked about too, in at most three rounds, so that a fix is never a guess.
5. `match.ts` joins advisories that describe one vulnerability, and finds the lowest version that has none of them.
6. `report.ts` makes finished sentences. The terminal, JSON, Markdown and the AI tool all print the same `Report`.

Text from an advisory is cleaned when the report is built. Links are made from the number of an advisory, never
copied from an answer. `test/helpers/security-services.ts` plays the services: no test contacts a server.

## Analyzer rules

### What gets analyzed

- A root `tsconfig.json`, if there is one: its `files`, `include`, `exclude`, compiler options and project
  `references`. Each referenced tsconfig is its own Program, and a file belongs to the first Program that
  includes it. References are not passed to the compiler, so imports between projects resolve to sources.
- Every `tsconfig.json` of a workspace package (`package.json` `workspaces`, or `pnpm-workspace.yaml`) that
  is not already used.
- Without a root tsconfig, every other `tsconfig.json` below the root (skipped folders aside) is its own
  project, with its references, so apps side by side keep their own `paths`. A file that several of them load
  belongs to the one that lists it, its own folder's first. These projects give links their settings; `auto`
  does not typecheck them (as before they were found), so list a folder in `include` to have it checked.
  Apps installed on their own each carry a copy of the global types (`@types/node`), so unless the mode is
  `on` they use the first copy found of each version. Two installs of a version are taken to be identical,
  which a patched copy would not be.
  Imports between these folders by package name are linked only for workspace packages and `include`.
- Without a root tsconfig, one inferred Program over every `.ts .tsx .mts .cts .js .jsx .mjs .cjs` file that
  none of those Programs lists, with `allowJs`, `jsx: preserve`, `moduleResolution: bundler` and
  `module: esnext`. It also gets those projects' declaration files, so what an app declares is known to
  the loose files.
- With `include` in `lay.config.json`, each listed folder is its own project, with its own tsconfig,
  references and workspaces. Nothing outside becomes part of the model. Several repositories in one folder can
  be read this way without sharing resolution settings.
- Always forced: `noEmit`, `ignoreDeprecations: "6.0"`, `skipLibCheck` and `allowJs`.
- Never analyzed as model files: anything under `node_modules`, `.git`, `.lay`, `dist`, `build`, `out`,
  `coverage`, `.next`, `.expo`, `.turbo`, `.vercel`, `.twenty`, `.worktrees`, `worktrees`, `.claude`, `tmp`,
  `.cache`, `storybook-static`, `.docusaurus`, `ios/Pods` or `android/build`; anything in `--exclude`; and
  `.d.ts` files of libraries. The project's own `.d.ts` files are included, with tag `declaration`.
- Files named `*.test.*` or `*.spec.*`, or under `__tests__/`, `test/`, `tests/` or `e2e/`, get tag `test`.
  Files whose first lines say they are generated get tag `generated`.

### Entities

- One `file:` entity per analyzed source file (`loc` is the line count, `hash` is the first 12 hex digits of
  the sha1 of the contents).
- Symbols: top-level declarations (function, class, interface, type alias, enum, variables, including
  destructured names), class methods, getters, setters and constructors as `method` (a constructor is named
  `constructor`), and the default export. Locals inside functions are not symbols. Members of a namespace or
  module declaration are named `Ns.member` and have the kind of the member.
- A function, or a const set to an arrow or function expression, is a `component` if it is wrapped in
  `memo(...)` or `forwardRef(...)`, or if the file is `.tsx` or `.jsx`, the name is PascalCase (or it is the
  default export) and the body holds JSX. Otherwise it is a `hook` if the name matches `/^use[A-Z0-9]/`, else
  a `function`. A const with any other value is a `variable`.
- `exported` is true when the module exports the symbol in any form.
- `signature` is the declaration header from the source, up to the body, with whitespace collapsed, at most
  300 characters. For variables it is `const name: <type>`, with the type text cut to 200.
- `doc` is the first sentence of the JSDoc, at most 200 characters.
- `hash` is the first 12 hex digits of the sha1 of the declaration text, with whitespace runs collapsed.
- Routes: files in the `app/` folder of an Expo Router or Next app (the nearest `package.json` depends on
  `expo-router` or `next`), and in the `pages/` folder of a Next app, get tag `route` and a URL path. The
  extension and `(group)` segments are dropped and `index` means the parent. `_layout` files (and `layout` in
  Next) get `<path> (layout)`. Expo `*+api.ts` files get `<path> (api)`. `+not-found` is a route. `+html` and
  `+native-intent` are entries, not routes.
- Entries (tag `entry`): targets of `package.json` `main`, `module`, `bin` and `exports`, mapped back to
  source when they point at build output; `index.ts(x)` at a package root; `App.tsx` of an Expo or React
  Native package; and the Expo files `+html` and `+native-intent`.
- Externals: one `ext:<package>` per package name. A scoped name has two segments. The `node:` prefix is kept,
  and bare built-ins such as `fs` become `node:fs`. When the chain of aliases of a call, reference or render
  starts at a bare import, the target is the package of that import (`@tanstack/react-query`, not
  `@tanstack/query-core`). Only for globals that need no import (`jest`, `process`, `JSX`) does the package
  come from the declaration: the name after the last `node_modules/` segment, with `@types/x` mapped back to
  `x` and `@types/scope__pkg` to `@scope/pkg`.

### Windows, paths and speed

- Root paths may hold spaces, and Windows drive letters come in either case. Relative paths are computed
  without regard to case on Windows and keep the casing of the file on disk. Ids never hold backslashes, drive
  letters or absolute paths, and two ids never differ only by case.
- `analyze()` writes nothing inside the root.
- The type checker is asked mostly for the symbol behind a name. Asking for types is slow, so it is done only
  where the text of a type is needed.

### Relations

The evidence of a relation is always in the file of its `from` end.

- `imports`: from a file to the project file it resolves to, or to `ext:`. Resolution follows tsconfig
  `paths` and `baseUrl`, index files and extensions. It covers `import`, `import type` (`attrs.typeOnly` when
  every site is type-only), `export ... from` (`attrs.reexport`), and `require` and `import()` with string
  literals (`attrs.dynamic`). A relative, path-alias or workspace import that does not resolve is an
  `unresolved-import` issue, not a relation. A third-party import that does not resolve still maps to
  `ext:<package>` by name.
- `exports`: from a file to each symbol it exposes. Re-exports point at the original declaration, and
  `export *` is expanded to what the target module exports.
- `calls`: calls, `new` and tagged templates whose callee resolves to a declaration in a project file (that
  symbol) or in `node_modules` (that package). Callees from the TypeScript library, and callees that cannot
  be resolved, are ignored. `from` is the innermost model symbol around the call, or the file for top-level
  code. A call to a method points at `sym:file#Class.method`.
- `renders`: a JSX element whose tag resolves like a call. Lowercase HTML elements are ignored.
- `references`: any other name, in value or type position, that resolves to a different symbol or to an
  external. Declaration names, import and export specifiers, and sites already counted as calls or renders
  are left out. `attrs.typeOnly` is set when every site is in a type position.
- `extends` and `implements`: heritage clauses, resolved like references.
- A relation from an entity to itself is dropped.

### Chunks

- Every directory that holds an analyzed file, at any depth, is a candidate. The root is `project:.`. A
  workspace package root is `package:<dir>`, named after its `package.json`.
- Chains are collapsed: a directory with no files of its own and exactly one child directory is merged into
  that child, and the label joins the names (`src/app`, `app/(tabs)`). A package root is never merged away.
  The chunk id uses the deepest path.
- The `parent` of a chunk or file is the nearest ancestor that has an entity.
- The `loc` of a chunk, package or project is the sum of its files. Its `file` is its directory (empty for
  the project).
- A file entity counts as `files: 1` in the tree and on the map.

### Determinism and diagnostics

- Entities and relations are sorted by id, and evidence by file, line and column. Apart from `generatedAt`,
  the same source gives byte-identical entities, relations and diagnostics.
- Evidence `text` is the trimmed source line, at most 200 characters.
- Diagnostics: an `info` line per tsconfig or inferred program, and a `warn` for a tsconfig problem, for an
  `include` entry that matches nothing, and for a file that could not be analyzed (the scan goes on). They are
  sorted by file, line and message.

### Incremental

- Facts are kept per origin file: the file entity, its symbols, and every relation whose evidence is in that
  file. The model is the structure (computed again) plus all of these parts. Syntax issues belong to the part
  of their origin file.
- `update()` rebuilds the Programs and reuses the old ones, analyzes the changed files and their importers
  again (further out while the public facts of a file change), drops the parts of deleted files, computes the
  structure and sorts. The caller delays and groups changes; `--watch` waits 250 ms.

## Workbench UI (ui/)

Three panes: tree, view and inspector. Dense monospace, dark and light themes, keyboard first. The System view
takes the whole width, with its own filters and detail panel.

- **Tree**: loaded as you open it (`/api/tree`), with counts of files, symbols and lines. Arrow keys move,
  open and close; Enter selects.
- **Map** (`/api/aggregate`): an ELK layered layout, where an expanded node is a container. Edge width grows
  with the logarithm of the weight, and mutual edges are marked. Click selects, double-click expands or
  collapses, and a click on an edge shows its evidence. There are toggles for relation kinds, externals and
  tests, and pan, zoom and fit. The expanded set is kept in the URL hash, so a view can be shared and opened
  again. External packages sit in one synthetic group, `group:externals`.
- **Broken**: issues grouped by kind or by file, with a severity filter and counts. Each row has `file:line`,
  the message and the evidence line, and can show the source and select the scope.
- **Table**: sortable columns (name, kind, file, loc, fan-in, fan-out), with kind and text filters.
- **Flow**: callees or callers of the selected symbol, with kinds and depth. The tree folds, every edge shows
  its evidence, and cycles are marked.
- **Summary**: a summary of the selected node.
- **Diff**: when there is a base to compare with: added, removed and changed entities, relation and structure
  changes, and newly broken and fixed issues. The map can lay the diff over itself (added edges green,
  removed ones red).
- **Cycles**: the import cycles.
- **System**: how the code runs and connects, with evidence, issues, connection checks, packs and, when the
  server has it, live traffic.
- **Inspector**: kind, id, location, signature, doc, tags, ancestors, children, relations and issues. Every
  evidence line opens a source excerpt and has an "open in editor" link
  (`vscode://file/<absPath>:<line>:<col>`).
- **Search**: `/` or Ctrl+K opens a palette over `/api/search`. The selection is shared by all panes.
- **Live updates**: the workbench listens on `/api/events`, fetches the current view again and flashes the
  changed files. The header shows the revision and the live status.
- **Badges**: nodes in the map and the tree with errors get a red count, and with warnings only an amber one.
- Keys: `/` search, `1` to `8` tabs, `Esc` close or clear, `[` and `]` back and forward through selections,
  `f` fits the map.

## Broken links

lay can also show broken links: code that points at something that is not there, or at something it should
not. This helps after a refactor or after an AI agent has changed many files. It is one feature of a general
model of the codebase. The types are `Issue` in `src/model/types.ts`.

| kind | severity | source | found by |
|---|---|---|---|
| unresolved-import | error | syntax | analyzer |
| missing-export | error | syntax (import and export names are resolved; no typecheck needed) | analyzer |
| unresolved-name | error | typecheck (TS2304, TS2552) | analyzer |
| missing-member | error | typecheck (TS2339, TS2551) | analyzer |
| call-mismatch | error (TS2554, TS2555, TS2556, TS2349), warn (TS2345) | typecheck | analyzer |
| undeclared-dependency | warn | syntax | analyzer |
| rule-violation | set by the rule (default error) | rules | query |
| import-cycle | warn | structure | query |
| orphan-file | info | structure | query |
| unused-export | info | structure | query |

Precision comes before recall. After one noisy run, people stop trusting the red marks.

- Typecheck issues come only from the semantic diagnostics of project files, filtered to the codes above.
  Each gets the innermost model entity as `scope`. `target` is the missing name, the `expr.member` text or the
  callee. `related` is the type or module that lacks the member or export, when it can be resolved.
- **Typecheck mode** (`--typecheck auto|on|off`): `auto` checks only when dependencies are installed and there
  are at most 2500 files, and only files of tsconfig programs. Otherwise the model records why it is off.
  Without `node_modules` most type information is missing and the results are noise. `on` forces the check.
  JavaScript files are checked only when the project asks for it.
- `undeclared-dependency`: a bare import whose package is not in the dependencies of the nearest
  `package.json` (of any of the four kinds), is not a Node built-in, not a workspace package and not a
  tsconfig path alias. There is one issue per file and package, at the first import.
- `unresolved-import` is raised only for relative, path-alias and workspace specifiers. A third-party package
  that does not resolve is never an issue.
- `orphan-file`: a file that no other file reaches by any relation. It leaves out files tagged test, route,
  entry, declaration or generated; `*.config.*`, `*rc.*`, `*.setup.*`, `setup*.ts`, `*.stories.*` and
  `*.story.*`; files under `scripts/`, `bin/`, `migrations/`, `seeds/`, `__mocks__/`, `e2e/` or `fixtures/`;
  files at the root of a package; and `src/main` or `src/index` of a package. There is one issue per file, at
  line 1.
- `unused-export`: an exported symbol that nothing else calls, references, renders, extends or implements,
  neither the symbol nor one of its members. Symbols in route, entry, test, declaration and generated files
  are left out, as are symbols that a route or entry file exports again.
- When typecheck is on, an update also checks all direct and indirect importers of the changed files, because
  a removed member shows up in files that reach it through barrel files.
- Issue ids never hold line numbers, so an edit that only moves lines keeps every id. A diff matches issues by
  id.

### Rules file

`<root>/lay.rules.json` is optional.

```json
{ "rules": [
  { "name": "web must not import server", "from": "packages/web/**", "to": "packages/server/**",
    "kinds": ["imports"], "severity": "error" }
] }
```

Rules can only forbid. `from` and `to` are globs over file paths with forward slashes (`*` stays within one
segment, `**` crosses segments). `kinds` defaults to all relation kinds except `exports`. There is one
`rule-violation` issue per violating relation and evidence site; its `target` is the rule name and `related`
is the `to` entity. A rule with a mistake is skipped and reported in `IssuesResponse.rulesErrors`, so one typo
does not mark everything red.

### Where issues show

- `GET /api/issues`, and counts on `MetaResponse`, `TreeNode`, `AggregateNode`, `EntityDetail` and
  `ModelDiff` (see `src/model/api.ts`).
- `lay check` scans fresh and prints issues grouped by file. It is made for agent loops and CI. With
  `--since <git-ref>` it reports only the issues added since that ref.
- `lay query broken` reads the saved model.
- The Broken tab, the badges, the inspector and the Diff view of the workbench. The header shows the number
  of errors, and why typecheck is off when it is.

## Scale

lay is made to work on monorepos of more than ten thousand files, also when dependencies are not installed.

- **Store format**: `<out>/model.ndjson`. Line 1 is a header: every `Model` field except entities, relations
  and issues, plus `"format":"lay-ndjson-1"`. Then one JSON object per line, tagged `{"t":"e",...}` for an
  entity, `{"t":"r",...}` for a relation and `{"t":"i",...}` for an issue, in model order. It is written as a
  stream and read line by line, so no single giant string is built: a large model is hundreds of megabytes,
  close to the longest string V8 can hold. Writes are atomic (temporary file, then rename). An older
  `model.json` is still read when there is no `model.ndjson`.
- **Workspace packages without `node_modules`**: an import of a workspace package resolves to its source.
  lay follows the `exports`, `main` or `types` of its `package.json`, maps build output paths (such as
  `dist/`) back to `src/`, and falls back to `src/<subpath>` and `src/index`. The result is a file-to-file
  `imports` relation across packages, not an external.
- **Several projects** in one folder are listed with `include` (see "What gets analyzed").
- **Memory**: the CLI starts itself again with `--max-old-space-size` set to 60% of the memory, at most
  16 GB. It does not when you set that flag yourself or set `LAY_NO_RESPAWN=1`. All Programs of a scan share
  one cache of source files, so a file that several of them include is parsed once when their settings agree.

## Beyond the code model

- **System** (`src/system/`): the code model says what refers to what. The system model says how it runs:
  services, apps, functions, routes, screens, data objects, external services and triggers. Packs produce it,
  one per framework or platform, and every link has `file:line` evidence. See [PACKS.md](PACKS.md) and
  [USER-MAP.md](USER-MAP.md).
- **Live** (`src/live/`): real traffic laid over the system map. It never changes the static evidence, and it
  can say that it could not have seen a connection. See [LIVE.md](LIVE.md).
- **MCP** (`src/mcp/`): lets AI tools ask about the model. It reads saved results, except for the scan tool.
  See [AI.md](AI.md).
