# lay for VS Code Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A VS Code extension that opens lay's map, lists what touches the current file, and connects Claude Code.

**Architecture:** `vscode/` holds a thin extension that starts the bundled `lay serve --watch` on VS Code's own Node and talks to it over HTTP. The "touches" logic moves out of the MCP tool into a shared module behind a new `GET /api/touches`. All extension logic sits in modules that do not import `vscode`; only `extension.ts` does.

**Tech Stack:** TypeScript ESM (NodeNext), vitest, `@types/vscode` 1.101, `@vscode/vsce` for packaging.

**Spec:** `docs/superpowers/specs/2026-12-23-vscode-extension-design.md`

## Global Constraints

- `engines.vscode` `^1.101.0`; extension version equals lay's `VERSION`; publisher `shadowskeep`, name `lay`.
- `extensionKind: ["workspace"]`; off in untrusted and virtual workspaces.
- Server: `process.execPath <ext>/lay/dist/cli.js serve <folder> --watch`; env `ELECTRON_RUN_AS_NODE=1`, `LAY_EXIT_WITH_PARENT=1`, `LAY_NO_RESPAWN=1`; cwd the extension's global storage; stdin a pipe; no shell; no `--port`; never `--local-packs`.
- No scan unless the lay view is visible or a lay command was run. Connect Claude never starts a scan.
- Nothing is written into the project; no program is looked up or run in it.
- The MCP `touches` output does not change; `test/mcp.test.ts` is not edited.
- Public repository: synthetic fixtures only; no Claude attribution anywhere.
- **Commit only if the user has said to for this work.** Otherwise skip the commit steps.
- Tests use the temporary `LAY_HOME` that `test/setup/isolate-home.ts` sets.

## Review Focus

1. A project path with spaces or non-ASCII letters, or a drive letter in another case: the file is still found (Tasks 3, 5).
2. lay exits or runs out of memory: the view says why and offers a restart; nothing hangs (Task 3).
3. File names with spaces, `#`, `&`, `,` or `[ ]`: the sidebar query and "Show on map" still point at them (Tasks 2, 4).
4. VS Code closes during a long first scan: the process stops (Task 3).
5. Connect Claude offline, or with a Claude whose `plugin list --json` differs: a message naming the failed command, no false "connected" (Task 6).

---

### Task 0: Set up, and prove the map can open

The design leans on an unpublished command, so this comes before anything is built. The spike is throwaway: it lives in a temp folder, not in the repository.

- [ ] **Step 1:** `npm ci`, `npm run build`, `npm test`. Expected: PASS (the baseline).
- [ ] **Step 2:** In a temp folder, write a plain JavaScript extension with one command and a small server on 127.0.0.1 whose page posts its `location.hash` back to the server, which logs it. The command opens `<url>/#tab=map&sel=file:a%20%231.ts&x=dir:a` with `workbench.action.browser.open`, then opens it again, logging the number of tabs in `vscode.window.tabGroups` after each; then does the same with `vscode.env.openExternal`, passing the URL as a string. Add a `vscode://file/...` link to the page.
- [ ] **Step 3:** Run it with `code --user-data-dir <temp> --extensionDevelopmentPath=<temp>`. The person clicks the trust prompt, the command and the link.
- [ ] **Step 4:** Expected: the command exists and opens a tab, the second call does not pile up tabs, both browsers report the hash unchanged, and the link opens the file. **If the command or the hash fails, stop and go back to the person before Task 1.** A link or tab-reuse failure is reported, not a blocker.

### Task 1: Shared "touches" module

**Files:**
- Create: `src/system/touches.ts`
- Modify: `src/mcp/tools.ts` (the `touches` function)
- Test: `test/touches.test.ts`

**Interfaces — Produces:**

```ts
export interface TouchedCode { direction: 'out' | 'in'; other: EntityId; entity?: Entity; kinds: RelationKind[]; site?: { file: string; line: number }; level: number }
export interface TouchedLink { link: SystemLink; side: 'uses' | 'usedBy' | 'inside' } // by endpoint: `to` here and `from` not is usedBy; both here is inside
export interface Touched { code: TouchedCode[]; nodes: SystemNode[]; links: TouchedLink[]; issues: Issue[] /* errors first */ }
export function collectTouches(ix: ModelIndex, system: SystemModel | undefined, target: { entity?: Entity; node?: SystemNode }, options: { direction: 'in' | 'out' | 'both'; depth: number }): Touched
```

- [ ] **Step 1: Write the failing test.** In a temp folder write `a.ts` (`import { save } from './b.js'; export function run() { save(); }`) and `b.ts` (`export function save() {}`), analyze it, and assert:

```ts
const of = (file: string) => collectTouches(ix, undefined, { entity: ix.require(`file:${file}`) }, { direction: 'both', depth: 1 });
expect(of('a.ts').code.filter((c) => c.direction === 'out').map((c) => c.entity?.file)).toContain('b.ts');
expect(of('a.ts').code.flatMap((c) => c.kinds)).toEqual(expect.arrayContaining(['imports', 'calls']));
expect(of('b.ts').code.every((c) => c.direction === 'in' && c.entity?.file === 'a.ts')).toBe(true);
expect(of('a.ts').links).toEqual([]);
```

And with a hand-built two-node System model: a link whose `to` is in the file and `from` is not has `side: 'usedBy'`, even when one of its evidence lines is in the file.

- [ ] **Step 2: Run** `npx vitest run test/touches.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Move the logic.** Move the "code", "system" and "issues" blocks of `touches` in `src/mcp/tools.ts` into `collectTouches` without changing behaviour. Move `detected` and `isUnit` there too, exported, and import them back into `tools.ts` (the server must not import from `src/mcp`). Which links are included for a `direction` stays as today; `side` is new. Target resolution, limits and result shaping stay in `tools.ts`; it maps `TouchedCode` and `TouchedLink.link` to today's fields.
- [ ] **Step 4: Run** `npx vitest run test/touches.test.ts test/mcp.test.ts` and `npm run typecheck`. Expected: all PASS.
- [ ] **Step 5: Commit** `move the touches logic into src/system/touches.ts`.

### Task 2: `GET /api/touches`

**Files:**
- Modify: `src/model/api.ts`, `src/system/touches.ts`, `src/system/session.ts`, `src/server/index.ts`, `src/cli-main.ts` (`runServe`)
- Test: `test/touches.test.ts`, `test/server.test.ts`

**Interfaces — Consumes:** `collectTouches`. **Produces:**

```ts
// src/model/api.ts
export type SystemState = 'ready' | 'pending' | 'failed';
export interface TouchSite { file: string; line: number }
export interface TouchRow { name: string; relation: string; at?: TouchSite }
export interface TouchGroup { key: string; name: string; kind: string; relation: string; at?: TouchSite; items: TouchRow[] }
export interface TouchesResponse {
  file: string; system: SystemState;
  uses: TouchGroup[]; usesTotal: number; usedBy: TouchGroup[]; usedByTotal: number;
  issues: { severity: IssueSeverity; kind: string; message: string; line: number }[]; issueTotal: number;
  ancestors: EntityId[];
}
// src/system/touches.ts
export const TOUCH_GROUP_LIMIT = 100;
export function fileTouches(ix: ModelIndex, system: SystemModel | undefined, state: SystemState, file: string): TouchesResponse | undefined; // undefined: no `file:<file>` entity
// src/system/session.ts
SystemSession.peek(): { model?: SystemModel; state: SystemState }; // never waits
// src/server/index.ts
ServerOptions.peekSystem?: () => { model?: SystemModel; state: SystemState }; // absent: { state: 'failed' }
```

Grouping rules: one group per other file (`key` `file:<path>`, `name` the path), external or package (its id), or System node (node id, node name). One level out. `relation` is the distinct kinds joined by `,`. `at` is the first evidence site. A link with `side: 'uses'` has `to` as its other end, `usedBy` has `from`; `inside` is left out, as is anything within the file itself. Groups sorted by name, cut at `TOUCH_GROUP_LIMIT`; the totals count before the cut. `peek` always returns the last model if there is one. Its state is `pending` while a scan is queued or running (add a `running` flag: `queued` clears when the scan starts) and before the first one, else `failed` if the last scan failed, else `ready`. This matters after an edit: `swap()` notifies before the System rescan ends, so `pending` is what makes the sidebar ask again.

- [ ] **Step 1: Write the failing tests.** In `test/touches.test.ts`, on a copy of `examples/system-demo` scanned with `main(['scan', dir])` (as `test/mcp.test.ts` sets up):

```ts
const r = fileTouches(ix, system, 'ready', 'website/src/checkout.ts')!;
expect(r.uses.some((g) => /stripe/i.test(g.name))).toBe(true);
expect(r.usesTotal).toBe(r.uses.length);
expect(r.issueTotal).toBeGreaterThan(0);
// parity with Claude's answer: each link's other end is a group on the right side
const found = collectTouches(ix, system, { entity: ix.require('file:website/src/checkout.ts') }, { direction: 'both', depth: 1 });
for (const { link, side } of found.links.filter((l) => l.side !== 'inside')) {
  const groups = side === 'uses' ? r.uses : r.usedBy;
  expect(groups.map((g) => g.key)).toContain(side === 'uses' ? link.to : link.from);
}
expect(fileTouches(ix, undefined, 'pending', 'website/src/checkout.ts')!.system).toBe('pending');
expect(fileTouches(ix, system, 'ready', 'no/such.ts')).toBeUndefined();
```

Also: a `SystemSession` that has a model and a rescan running (a scanner that does not resolve yet) peeks `pending` with the old model. 101 importers of one synthetic file give `usedBy.length === 100` and `usedByTotal === 101`. In `test/server.test.ts`: `GET /api/touches?file=<a sample-model file>` is 200 with `system: 'failed'`; an unknown file is 404 with `not in the scan`; a missing `file` is 400; a file added to the model as `app/[id]/a #1&b,.ts` is found through `encodeURIComponent`.

- [ ] **Step 2: Run** `npx vitest run test/touches.test.ts test/server.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the signatures above. The route only looks the id up; it reads no file. `runServe` passes `peekSystem: () => system.peek()`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `serve what touches a file at /api/touches`.

### Task 3: Extension package and the server's lifecycle

**Files:**
- Create: `vscode/package.json`, `vscode/tsconfig.json`, `vscode/src/server.ts`
- Modify: `package.json` (devDependency `@types/vscode` `1.101.0`; `typecheck` also runs `tsc -p vscode/tsconfig.json --noEmit`), `package-lock.json`, `.gitignore` (`vscode/out/`, `vscode/lay/`, `vscode/*.vsix`)
- Test: `test/vscode-server.test.ts`, `test/vscode-manifest.test.ts`

`vscode/package.json` has `"type": "module"`, `main` `./out/vscode/src/extension.js`, the manifest values from Global Constraints and `capabilities.untrustedWorkspaces.supported` / `virtualWorkspaces.supported` `false`. `vscode/tsconfig.json` extends the root one with `rootDir` `..` (the types come from `src/model/api.ts`) and `outDir` `out`.

**Interfaces — Produces:**

```ts
export interface ServeChild { stdin: { end(): void }; stdout: Readable; stderr: Readable; kill(): void; on(event: 'exit', cb: (code: number | null) => void): unknown; on(event: 'error', cb: (error: Error) => void): unknown }
export type Spawn = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdio: 'pipe'; windowsHide: boolean }) => ServeChild;
export function servingUrl(line: string): string | undefined;
export class LayServers {
  constructor(options: { execPath: string; cli: string; cwd: string; env: NodeJS.ProcessEnv; spawn: Spawn; onLine(folder: string, line: string): void; onStop(folder: string, reason: string): void });
  url(folder: string): Promise<string>;   // starts once per folder; rejects with the reason if lay stops first
  restart(folder: string): Promise<string>;
  dispose(): Promise<void>;               // ends stdin, kills what is left after 5 s
}
```

`LayServers` creates `cwd` before the first spawn: VS Code does not create global storage, and a missing `cwd` fails as a misleading `ENOENT`.

A stop reason is the last lines of stderr. When they say `heap out of memory` or `reached heap limit`, it adds: `This project is too big for VS Code's Node. Run it with: npm install -g @shadowskeep/lay`.

- [ ] **Step 1: Write the failing tests**, with a fake `spawn` whose child is made of `PassThrough` streams:

```ts
expect(call).toMatchObject({ command: execPath, args: [cli, 'serve', folder, '--watch'] });
expect(call.options.env).toMatchObject({ ELECTRON_RUN_AS_NODE: '1', LAY_EXIT_WITH_PARENT: '1', LAY_NO_RESPAWN: '1' });
expect(call.options.cwd).toBe(storage); // `storage` did not exist before the call, and does now
expect(call.options).not.toHaveProperty('shell');
expect(servingUrl('lay 0.3.0 · serving shop at home at http://127.0.0.1:4778 · watching for changes')).toBe('http://127.0.0.1:4778');
```

Plus, each its own test: the URL line split over two chunks resolves; two `url(folder)` calls spawn once; an exit before the URL rejects with the stderr text and the next call spawns again; the heap text gives the message above; `dispose` during a start ends stdin and, with fake timers, kills after 5000 ms only if there was no exit. One `it.skipIf(!BUILT)` test uses the real `spawn`, `dist/cli.js` and a temp folder named `lay vs ünï`, gets `/api/meta` from the URL, disposes, and asserts the child exited.

`test/vscode-manifest.test.ts` asserts `version === VERSION`, `engines.vscode === '^1.101.0'`, `extensionKind` `['workspace']` and both capabilities `false`.

- [ ] **Step 2: Run** `npx vitest run test/vscode-server.test.ts test/vscode-manifest.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the files.
- [ ] **Step 4: Run** `npm run build`, the two tests, `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `add the VS Code extension package and its server lifecycle`.

### Task 4: Opening the map

**Files:** Create `vscode/src/map.ts`; test `test/vscode-map.test.ts`.

**Interfaces — Produces:**

```ts
export const BROWSER_COMMAND = 'workbench.action.browser.open';
export function mapHash(file?: string, folders?: string[]): string; // '' without a file
export function openMap(localUrl: string, hash: string, host: {
  external(url: string): Promise<string>;   // asExternalUri of the base URL
  commands(): Promise<string[]>;
  browser(url: string): Promise<void>;      // runs BROWSER_COMMAND
  system(url: string): Promise<void>;       // the normal browser
}): Promise<void>;
```

- [ ] **Step 1: Write the failing tests:**

```ts
const file = 'app/[id]/a #1&b,c.ts';
const read = decodeHash(mapHash(file, ['dir:app', 'dir:app/[id]'])); // ui/src/hash.ts, so the two cannot drift
expect(read).toMatchObject({ tab: 'map', selection: { type: 'entity', id: `file:${file}` }, expanded: ['dir:app', 'dir:app/[id]'] });
```

`openMap` with `BROWSER_COMMAND` listed calls `browser` with `<external>/#tab=map…` (one slash) and not `system`; without it, the reverse; `external` receives the URL with no `#`.

- [ ] **Step 2: Run** `npx vitest run test/vscode-map.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Encode each id as `encodePart` in `ui/src/hash.ts` does.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `open the map from the VS Code extension`.

### Task 5: Sidebar logic

**Files:** Create `vscode/src/view.ts`; test `test/vscode-view.test.ts`.

**Interfaces — Consumes:** `TouchesResponse`. **Produces:**

```ts
export interface Row { label: string; detail?: string; at?: TouchSite; children?: Row[] }
export function touchRows(response: TouchesResponse): Row[];
export function relativeFile(folder: string, fsPath: string, paths?: typeof path): string | undefined; // '/'-separated; undefined outside the folder
export function nextFile(previous: string | undefined, editor: { scheme: string; fsPath: string } | undefined): string | undefined; // keeps previous unless scheme is 'file'
export function modelEvents(buffer: string): { changed: boolean; rest: string }; // /api/events text
```

Rows: `Uses (n)`, `Used by (n)`, and `Issues (n)` only when there are some. A group row has `label` the name and `detail` `<relation>  <file name>:<line>`, with children only when it has more than one item. Past the cut: `… and N more`. When `system` is not `ready`: `Database and service links: still scanning` or `Database and service links: the scan failed`.

- [ ] **Step 1: Write the failing tests** for every rule above, and:

```ts
expect(relativeFile('c:\\Work\\shop', 'C:\\work\\shop\\src\\a b.ts', path.win32)).toBe('src/a b.ts');
expect(relativeFile('/w/shop', '/w/other/a.ts', path.posix)).toBeUndefined();
expect(nextFile('/w/a.ts', undefined)).toBe('/w/a.ts');
expect(nextFile('/w/a.ts', { scheme: 'output', fsPath: 'x' })).toBe('/w/a.ts');
expect(modelEvents('event: model\ndata: {}\n\n: pi')).toEqual({ changed: true, rest: ': pi' });
```

- [ ] **Step 2: Run** `npx vitest run test/vscode-view.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `build the sidebar rows`.

### Task 6: Connect Claude

**Files:** Create `vscode/src/claude.ts`; test `test/vscode-claude.test.ts`.

**Interfaces — Produces:**

```ts
export const PLUGIN = 'lay@shadowskeep-lay';
export interface ConnectDeps {
  find(name: 'claude' | 'node' | 'npx' | 'git'): string | undefined; // full path, PATH only
  bundled(): string | undefined;                                     // inside the Claude Code extension
  run(program: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>; // in global storage, created first
  confirm(commands: string[]): Promise<boolean>;
}
export type ConnectResult =
  | { kind: 'noClaude'; commands: string[] }
  | { kind: 'missing'; what: string[] }
  | { kind: 'already' | 'enabled' | 'installed' | 'cancelled' }
  | { kind: 'failed'; command: string; output: string };
export function connectClaude(deps: ConnectDeps): Promise<ConnectResult>;
export function runnable(program: string, args: string[], platform: NodeJS.Platform, env: NodeJS.ProcessEnv): { file: string; args: string[]; windowsVerbatimArguments?: boolean };
```

Order: claude (`find` then `bundled`) → `node` present and at least 22.12, `npx`, `git` → `plugin list --json` (entry whose `id` is `PLUGIN`; `enabled: true` → `already`; `false` → confirm, `plugin enable`; unreadable output or no entry → not installed) → confirm → `plugin marketplace add ShadowsKeep/lay`, `plugin install lay@shadowskeep-lay`. `runnable` sends a `.cmd` or `.bat` on Windows through `%SystemRoot%\System32\cmd.exe /d /s /c` with the program path quoted and `windowsVerbatimArguments`; anything else runs as it is.

- [ ] **Step 1: Write the failing tests**, one for each `ConnectResult` kind, asserting the exact calls made. Also: nothing is run before `confirm` except `--version` and `plugin list --json`; declining runs nothing more; `install` is not run when `marketplace add` fails; non-JSON list output leads to the install question; `runnable('C:\\a b\\claude.cmd', ['plugin','list'], 'win32', env)` quotes the path.
- [ ] **Step 2: Run** `npx vitest run test/vscode-claude.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `connect Claude Code from the extension`.

### Task 7: Wire it up, package it, try it

**Files:**
- Create: `vscode/src/extension.ts`, `vscode/media/lay.svg`, `vscode/scripts/package.mjs`, `vscode/.vscodeignore`, `vscode/README.md`, `vscode/LICENSE`
- Modify: `vscode/package.json` (contributions, devDependency `@vscode/vsce`, script `package`), `README.md`, `CHANGELOG.md`
- Test: `test/vscode-manifest.test.ts`

**Interfaces — Consumes:** everything above, and `findProgram` and `isProjectProgram` from the bundled `lay/dist/which.js`. Import it as `pathToFileURL(context.asAbsolutePath('lay/dist/which.js')).href`, typed `typeof import('../../src/which.js')`: `vscode/lay` is gitignored, so a literal path would not typecheck in CI. `find` returns nothing for a program where `isProjectProgram(found, folder)` is true for any workspace folder.

Contributions: activity-bar container `lay` (icon `media/lay.svg`), view `lay.touches` named `This file`, commands `lay.openMap`, `lay.showOnMap`, `lay.connectClaude`, `lay.restart`, `lay.showLog`, the first three as view title buttons. `extension.ts`: the server starts from the tree's `getChildren` or a command, never from `activate`; progress lines go to an output channel `lay` and the view's message; `/api/events` refetches; a `pending` system is asked again every 2 s; clicking a row opens `at` in the folder; the states "no folder", "outside the folder", "not in the scan" (the 404) and "stopped" each say so; `deactivate` awaits `servers.dispose()`. "Show on map" for a file not in the scan opens the plain map. The `system` browser gets the URL as a string (cast to `Uri`) when it has a `#`, so the fragment is not re-encoded.

`package.mjs`: remove `dist` and `vscode/lay`; `npm run build`; copy `dist`, `packages/lay-map/runtime`, `grammars`, `library`, `package.json`, `package-lock.json`, `LICENSE` into `vscode/lay`; there `npm ci --omit=dev --ignore-scripts`; compile with `tsc -p vscode/tsconfig.json`; `vsce package --no-dependencies`.

- [ ] **Step 1: Write the failing test:** every `contributes.commands[].command` appears in `extension.ts`, the view id is `lay.touches`, and `activationEvents` is absent or empty.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** the files, then the guide lines (what it does, how to build the `.vsix`, what Connect Claude needs).
- [ ] **Step 4: Run** `npm test`, `npm run typecheck`, `node vscode/scripts/package.mjs`. Expected: PASS and `vscode/lay-0.3.0.vsix`.
- [ ] **Step 5: Check the package.** `npx vsce ls --no-dependencies` in `vscode/` lists `lay/dist/cli.js`, `lay/grammars/`, `lay/node_modules/typescript/package.json` and `out/vscode/src/extension.js`, and no tests or `.env`.
- [ ] **Step 6: Try it** (the person clicks: trust the folder, then the buttons) with `code --user-data-dir <temp> --extensionDevelopmentPath=<absolute path of vscode/> <a copy of examples/system-demo>` (nothing gets installed), started from a shell with `LAY_HOME` and `CLAUDE_CONFIG_DIR` set to temp folders, so neither real setup is touched. Record each result:
  1. Opening the lay view scans; nothing ran before that.
  2. "Open map" opens in a tab; running it again reuses or updates the tab.
  3. "Show on map" leaves the file visible and selected on the map (the page may set its own expanded folders on load), in the built-in browser and in the normal one (turn the command off by editing `BROWSER_COMMAND` for that run).
  4. A `vscode://file` link on the page opens the file.
  5. Closing the window leaves no `lay/dist/cli.js` process.
  6. Connect Claude installs, then says already connected.
  7. With `git` off PATH, `claude plugin marketplace add ShadowsKeep/lay` fails; if it works, drop the `git` check.
- [ ] **Step 7: Commit** `wire up and package the VS Code extension`.
