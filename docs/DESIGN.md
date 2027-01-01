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
| GET `/api/meta` | `MetaResponse`; never waits for the parts of the system (`parts` says how far they are, when they were read, and why they could not be read again; `own` names the Node and the `lay` that run it, for the lines the page offers to copy) |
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
| GET `/api/diff` | `ModelDiff`, or 404 without one (`?none=1`: `null`) |
| GET `/api/system`, GET `/api/system/node?id=` | the system model, or one node; 404 without one. `/api/system?wait=0` gives the last model at once, also the one saved last time |
| GET `/api/events` | SSE stream: event `model`, data `ModelEvent`, after a new scan of the code; event `parts`, data `PartsEvent`, after a scan of the parts ended; event `security`, data `{ revision }`, when what Security shows has changed; a comment ping every 25 s. `?page` counts the listener as an open page: only then lay looks at the lockfiles and makes the daily check |
| GET `/api/security` | `SecurityAnswer`: the `Report` that `lay security` prints, with what the buttons may do. It asks no service. `security.revision` of `/api/meta` grows with every change of it |
| POST `/api/security/check` | body `{ yes: mark }` answers the question with that mark, `{}` asks again under an earlier yes. Answers at once with `busy` |
| POST `/api/security/snooze`, `/api/security/unsnooze` | body `{ row, mark, until, reason }`, or `{ row }` |
| POST `/api/security/settings` | body `{ online?: false, daily?: boolean }`. Asking online goes on only through the question |
| POST `/api/open` | `OpenRequest`: asks the editor that started lay to open a file; 404 when none did, 403 for a file outside the root or a page that is not lay's own |
| `/api/live/*`, `/v1/*` | live traffic (see [LIVE.md](LIVE.md)) |
| GET `/*` | static files of the workbench. An unknown path gets `index.html`, but a file that is not there (`/assets/*`, or a name with an ending) gets 404 |

With `expanded` and `root`, the `total` of `/api/edge` matches the weight of the edge on the map.

The live routes do their own `Host` check, so that other senders that you allow can reach them.

Errors are `{ "error": string }` with status 400, 403, 404, 405, 413 or 500.

## CLI (`lay`)

`lay help` lists every command and option. The main ones:

```
lay scan [dir]     [--out <dir>] [--tsconfig <path>] [--exclude <x>]... [--typecheck auto|on|off] [--json]
lay check [dir]    [--since <git-ref>] [--severity error|warn|info] [--format text|md|json] [--json]
                   [--fail-on error|warn|info|none] [--typecheck auto|on|off] [--out <dir>]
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
lay projects <dir>... [--json]     what the last saved scan of each folder says
lay help | lay --version
```

- `serve` loads the saved scan. It scans first when there is none, when the saved one was made with other
  `include`, `exclude` or `tsconfig` settings, or with `--rescan`.
- In queries, `<x>` is an exact entity id or a name. For a name, lay takes the best search hit and says which
  one it chose.
- Text output is dense and aligned, one fact per line, with `file:line` on evidence lines.
- An error prints one line.
- The exit code is 0 when it is done, 1 when something was found (`lay check` with an issue at or above `--fail-on` or a
  rule it could not check, `lay test` with a failure or nothing to test), and 2 when lay could not do it: a mistake in the
  command, a folder it refuses, Node too old. `src/args.ts` reads the options of every command and says what is wrong
  with one.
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
6. `history.ts` compares two checks: what is new and why, what is gone and why, and which snoozes still hold. Only a check
   changes it. Something is gone only when nothing is unknown about it: a service that is silent or a lockfile that cannot be read
   keeps it, and so does a project that lost its lockfile or is not in the one above it any more (`members`, `unheld`). A
   snooze holds for the findings it was made for, each with its severity, so anything new brings the row back. It is made
   for one version and hides others with the same findings; one that is shown again is put on its list `not`.
7. `report.ts` makes finished sentences. The terminal, JSON, Markdown, the AI tool and the page all show the same `Report`:
   none of them sorts, counts or words anything itself.

`service.ts` is the same thing for a page that stays open: it reads the lockfiles again when one changes, answers the four
buttons, and makes the daily check. A button carries the `mark` of what the person saw (the question, or the row), and is
refused with 409 when that is not true any more. All buttons are refused with 403 while lay listens on the network, and
for a page that is not lay's own, as `/api/open` is.

`saved.ts` keeps three files in the output folder: the last check, the history and the settings. One rule stands above all of
it: **a name that ever stayed here goes out only after a yes that named it, or after `--online off`.** So:

- The yes in the settings has the names that stayed (`kept`), also those of the person's own packages in folders (`own`). Every
  reader adds to them: the command, the page, also on the network, and the AI tool. Before the first request `state.ts` writes
  them down or does not ask. What the page saw and could not write yet counts from its memory (`Seen`, `withSeen`): for its
  question, its buttons and a check that is running. `openIn` is the only place that says what a new yes is needed for.
- `afterYes` is the only place that releases a name. It takes the question that was shown, not what is true by then, and
  refuses (`Outdated`) when the yes in the file is another one. A name that was released is kept again only by a look with the
  same `--config` and `--exclude` as the one that released it (`view`, whatever way they are written); otherwise two of them
  would ask in turns.
- Settings that cannot be read, and a yes without `kept` (lay 0.6), are `unsure`: never "nothing agreed", and no script can
  say yes to them. The same goes for settings that are gone although a check asked somebody. The yes is saved as `yes`, a "no" as
  `online`: lay 0.6 looks only at `online`, and would send the names in a yes that it does not know about.
- Settings and history of other projects in the same `--out` folder stay in the file, under `others`.

Each file is changed under a lock that holds the number of its owner, from what is in it then, and the owner looks again right
before the new file takes its place. `FileBusy` (another program holds it) is not `'damaged'`: the first is tried again for two
seconds, never in a way that stops the server, and left alone; only the second goes to the end of `.bad` with the next write.
`test/security-consent.test.ts` plays random sequences against the rule, with its own list of names.

Text from an advisory is cleaned when the report is built. Links are made from the number of an advisory, never
copied from an answer. `test/helpers/security-services.ts` plays the services, and `e2e/lib/made-up-services.mjs` does it
for the page: no test contacts a server.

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
- Without a root tsconfig, an inferred Program over the `.ts .tsx .mts .cts .js .jsx .mjs .cjs` files that
  none of those Programs lists, with `allowJs`, `jsx: preserve`, `moduleResolution: bundler` and
  `module: esnext`. It also gets those projects' declaration files, so what an app declares is known to
  the loose files. A folder below the root that has its own `.git` (a folder, or the file of a worktree or a
  submodule) gets an inferred Program of its own, with its own declaration files only: a global type of one
  repository does not answer for the same name in another. In such a folder these Programs read Node's types,
  the repository's own copy or, when it is not installed, the one of another.
- A pack asks `ctx.repositoryFor(file)` for the same border. A call whose server nobody names is not linked to
  a route of another repository that only fits it by chance: a catch-all (`/api/[...slug]`), which would fit any
  call, or a route that would take a word of the path for a value (`/api/orders/latest` for `/api/orders/[id]`).
  A variable is one address. A call through it reaches another repository only when that one serves more than
  half of what the caller's repository asks through the variable; a path that ends in a value known only at run
  time counts for a repository that serves it and against none. When only one path without such an end is asked
  through it and the caller's repository serves that path as well as another does, the calls for that path are
  drawn into neither. A variable that `packOptions.http.apiEnv` names is held to none of this. So one address in
  front of several repositories, none of which serves most of the paths, needs to be named there.
- A variable is not linked to a declaration in another repository, except to one at the top of the folder.
- With `include` in `lay.config.json`, each listed folder is its own project, with its own tsconfig,
  references and workspaces. Nothing outside becomes part of the model.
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
- An import that ends in a question for the bundler (`./styles.css?url`, `./work?worker`) means the file in
  front of the question mark.

### Incremental

- Facts are kept per origin file: the file entity, its symbols, and every relation whose evidence is in that
  file. The model is the structure (computed again) plus all of these parts. Syntax issues belong to the part
  of their origin file.
- `update()` rebuilds the Programs and reuses the old ones, analyzes the changed files and their importers
  again (further out while the public facts of a file change), drops the parts of deleted files, computes the
  structure and sorts. The caller delays and groups changes; `--watch` waits 250 ms.

## Workbench UI (ui/)

The page works and looks like VS Code: a title row with menus and search, a bar of icons for the places, a side bar,
tabs with the path under them, a panel and a status bar. The colours are the values of VS Code's own default themes, in
`ui/theme/tokens.json`. The page, the desktop app and the tests of contrast all read that one file.

- **Commands**: everything the page can do is in one list (`ui/src/commands.ts`), with a name, a key and when it
  applies. The menus, the icons and the command list (Ctrl+Shift+P) are made from it.
- **Places**: System, Code, Problems, Changes and Packs, with Connect AI and the wheel for Settings below them. A place
  opens the page of it that was used last, and a second click hides the side bar. For System the side bar has the
  parts as a tree and what the map shows; for Code the pages, the files and what the Code map shows; for Problems what
  is in the list; for Changes its sections; for Packs the packs.
- **Panel** (Ctrl+J): Problems by file, the details of what is picked, and live calls.
- **Lists**: Problems, Changes, Calls and Import cycles are lists with one line per thing (`ui/src/frame/Rows.tsx`): only
  the rows in view are drawn, a click or an arrow key shows the code under the list, a double click or Enter goes to the
  Code map, and a right click has the rest. Ctrl+F goes to the filter of Problems, All code and Import cycles.
- **Settings** (Ctrl+,): one list (`ui/src/settings.ts`), kept in the browser and saved at once. What was changed is
  marked and can be reset.
- **Tabs**: one page each. A page opens in the preview tab, with its title in italics, and the next one takes that
  tab over. A double click, or Enter in the search, keeps it. Tabs are kept while the browser tab is open. After the last
  tab comes Welcome (`ui/src/frame/ProjectWelcome.tsx`), with the folder still open; after Welcome the window is empty and
  shows the main keys. Back opens what was closed.
- **Addresses**: the page, what is picked and what is open are in the part after `#`, so a view can be shared. The
  addresses of 0.5.1 still open the same pages (`ui/src/hash.ts`).
- **Less room**: from 1,100 px wide the details of code are beside the page, below that under it, and below 720 px the
  side bar lies over the page.
- **In the desktop app** on Windows the title row is the window's title bar. The page asks for a window action by going
  to `lay:<action>`, from a fixed list (`ui/src/desktop.ts`, `ACTIONS` in `desktop/src-tauri/src/main.rs`).
- **Without a folder** the desktop app shows the same frame with a Welcome page of the same look (`ui/src/start/`). It is
  a page of its own, bundled with the app (`vite build --mode start`, into `desktop/out/start`), because only that page may call the
  app's commands. lay's page is served by lay, has another origin and may not. Settings, sizes and the last commands
  would be lost between the two, so the app keeps them in `page.json` and gives them to each page in its address
  (`lay:keep`, `?kept=`; read in `ui/public/theme.js`). Only the names in `KEPT` are taken, and never more than fits.
- **In VS Code** the page is opened with `?host=vscode&theme=dark`. It then has one row at the top and leaves out
  what VS Code draws itself.
- **Files**: loaded as you open it (`/api/tree`). Arrow keys move, open and close; Enter selects.
- **Code map** (`/api/aggregate`): an ELK layered layout, where an expanded node is a container. Edge width grows
  with the logarithm of the weight, and mutual edges are marked. Click selects, double-click expands or
  collapses, and a click on an edge shows its links with their code. The side bar has the kinds of links, externals and
  tests, and the map has pan, zoom and fit. The expanded set is kept in the URL hash, so a view can be shared and opened
  again. External packages sit in one synthetic group, `group:externals`.
- **Problems**: the problems in the code and between the parts in one list, by file or by kind. The side bar has the
  filters: text, severity, kind and only inside what is picked, each with its count. Notes are hidden at first, and the
  page says how many there are.
- **All code**: a table that sorts by name, kind, file, lines, used by and uses, with a filter for text and kind and
  500 rows at a time. In a narrow page it leaves out kind, exported and tags.
- **Calls**: what the picked symbol calls, or what calls it, with kinds of links and the number of steps. The tree
  folds, and what is already above in its branch is marked as a loop.
- **About** a thing: what is in the picked thing, what others use of it, and what it needs.
- **Changes**: when there is a base to compare with: newly broken and fixed problems, links between folders, files,
  functions and types, and links in the code, marked A, M and D as in Git. The map can lay the changes over itself
  (added edges green, removed ones red).
- **Import cycles**: files that import each other in a circle, with the import that leads to the next one.
- **System**: the map of how the code runs and connects. A click picks a part or a link and shows its evidence in the
  panel; a double click opens it. Ctrl+F finds a part on the map. With live traffic when the server has it. Functions and routes, Fields, Timers and Your map are pages of their own.
- **Details**: kind, place, lines, signature, doc, what is inside, problems and links. Every line of code under a
  link opens the code around it and has an "Open in Editor" button
  (`vscode://file/<absPath>:<line>:<col>`). VS Code's own browser does not follow that link, so there the page asks
  the server (`/api/open`), which prints a line that the extension reads (`openAsked` in `vscode/src/server.ts`).
- **Search**: `/` or Ctrl+P searches the parts of the system and the code (`/api/search`) at once, parts first.
- **Live updates**: the page listens on `/api/events`, fetches what it shows again and flashes the changed files.
  The parts are read after the code, so they have an event of their own (`parts`). The status bar says how old the
  scan is and whether the page follows the files. A browser allows six connections to one address for all its tabs
  together, so a tab that is not in view closes its own (`ui/src/view.ts`) and asks what is new when it is back.
- **Old parts**: when they cannot be read again, the last ones stay, and each page about them says how old they are
  and why.
- **Badges**: nodes in the map and the tree with errors get a red count, and with warnings only an amber one.
- Keys: those of VS Code for what VS Code also does, also in two steps (Ctrl+K Ctrl+S lists them all), and single keys:
  `/` search, `1` System, `2` Code, `3` Problems, `5` Changes, `Esc` close or clear, `[` and `]` back and forward, `f`
  fits the map. Inside VS Code the keys with Ctrl are VS Code's, and the page neither uses nor names them.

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
- The pages Problems and Changes, the badges and the details of the workbench. The status bar shows the number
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
  `dist/`) back to `src/`, and falls back to `src/<subpath>` and `src/index`. Where no source file answers,
  the same places are searched for a declaration file (`.d.ts`). A tsconfig `paths` entry that points at
  nothing does not hide the package: it is looked up the same way. The result is a file-to-file `imports`
  relation across packages, not an external.
- **Several projects** in one folder are listed with `include` (see "What gets analyzed").
- **Memory**: the CLI starts itself again with `--max-old-space-size` set to 60% of the memory, at most
  16 GB. It does not when you set that flag yourself or set `LAY_NO_RESPAWN=1`. All Programs of a scan share
  one cache of source files, so a file that several of them include is parsed once when their settings agree.
  They are held together, which makes an update quick, until they take three tenths of what lay may use or the computer has
  less than 1 GB left. From then on only the Program that is read is held: first each is built to see which files it has,
  then built again to read those that are its own. The model is the same in both ways (`src/analyze/program.ts`, `Programs`).
  A file that is saved between the two is read again with the next update, and so is all that names it. An update begins
  with holding them again. What is saved while a folder is read for the first time is heard, and read again after it.
- **Watching** (`watchModel` in `src/cli-main.ts`, `watchPackInputs` in `src/system/session.ts`): Windows can say that a file
  changed when it was only read, and lay reads all of them. So it notes the times and the size of each file when it begins,
  without opening it, and an event counts when they are not the same any more (`src/written.ts`). Whether a time is later
  than another says nothing: a copy has the times of the file it was made of, which can be older.
- Files are opened ahead where that is slow (`src/analyze/ahead.ts`). A virus scanner looks at every file that is opened for
  the first time in a while, on Windows about 15 ms, and TypeScript asks for one file after the other. A second thread opens
  the files that will be asked for, many at once, and throws away what it reads. Nothing depends on it. It is told the next
  thousand files at most, because Windows forgets the first ones when there are more. The packs use it for the source files,
  each `package.json` and what they name with `readSoon`; what they only look for with `glob` is not opened. A secrets file is
  never opened, by its name or through a link.
- **What the packs share** (`src/system/runtime/context.ts`): texts are kept for the next pack up to a sixteenth of what lay
  may use, and the trees of the last 1,500 files. A file asked for again after that gets another tree with other nodes, so a
  pack that compares nodes keeps its trees itself (`Sources` of the `http` pack).

## Beyond the code model

- **System** (`src/system/`): the code model says what refers to what. The system model says how it runs:
  services, apps, functions, routes, screens, data objects, external services and triggers. Packs produce it,
  one per framework or platform, and every link has `file:line` evidence. See [PACKS.md](PACKS.md) and
  [USER-MAP.md](USER-MAP.md).
- **Live** (`src/live/`): real traffic laid over the system map. It never changes the static evidence, and it
  can say that it could not have seen a connection. See [LIVE.md](LIVE.md).
- **MCP** (`src/mcp/`): lets AI tools ask about the model. It reads saved results, except for the scan tool.
  See [AI.md](AI.md).
