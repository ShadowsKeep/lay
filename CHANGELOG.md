# Changelog

## Unreleased

- `lay security`: installed npm and PHP packages with known vulnerabilities, malware first, with the lowest checked
  version that fixes each. It reads the lockfiles of npm, pnpm, yarn, bun and Composer, and asks OSV, Packagist and CISA.
  It says what is sent to whom and asks you first. `--fail-on` is for CI.
- A `security` tool on the MCP server reads the last check. It never goes online.
- `"security": {"neverSend": [...]}` in `lay.config.json` keeps package names on your computer.

## 0.5.1 (2026-12-24)

- Fixed: `changedSinceScan` named 20 files at most without saying so. When there are more, `changedSinceScanTotal` now says how many.
- Fixed: a name that one package re-exports from another (`export { x } from`), taken out of a module object (`await import('pkg')`, or `const { x } = ns` after `import * as ns`), is linked to the package you imported, as with a static import. This works for packages marked `"type": "module"`; for others it may still be linked as before. Scan again to update a saved scan.

## 0.5.0 (2026-12-23)

- The MCP tools `search`, `connections` and `touches` answer in one-line rows instead of objects. Anything that
  read them by field name has to change.
- Those rows give a symbol's first and last line, and `changedSinceScan` names files edited since the scan.
- `search` answers an exact name with that match alone and counts the others (`similar: true` lists them).
  What that saves is measured in `docs/TOKENS.md`.
- Fixed: a name taken out by destructuring is now linked to what it was taken from, so calls made through `const { x } = await import(...)` (and `Promise.all`, `.then(({ x }) => ...)` and `const { x } = module`) are no longer missed.
- After updating, scan again (`lay scan`, the `scan` tool or `lay serve --rescan`): a scan saved by an earlier version
  does not have the newly linked calls.
- A VS Code extension (build it from `vscode/`): the map in a tab, what touches the current file, and Connect Claude.
- `GET /api/touches?file=` lists what a file uses and what uses it.

## 0.4.1 (2026-12-23)

- elkjs, the library that lays out the maps, is now installed as a dependency of the package instead of being copied into it. The maps are drawn as before.

## 0.4.0 (2026-12-23)

- A function's page draws what it touches as a diagram: what starts it, what it reads and changes, what it sets off and sends, and who else uses those records. Routes have pages too, and are searchable by path.
- lay is a package: `npm install -g @shadowskeep/lay`. A version tag publishes it from GitHub Actions.
- A Claude Code plugin with the MCP server and the skill: `claude plugin marketplace add ShadowsKeep/lay`, then `claude plugin install lay@shadowskeep-lay`.

## 0.3.0 (2026-12-19)

- PHP and Laravel, as a pack you add (`lay kit add php`, or the desktop **Packs** page): routes, pages, Ziggy `route()` links, Eloquent reads and writes followed through your own classes, jobs, listeners, mail, commands, the schedule, outside services and settings.
- Expo, as a pack you add (`lay kit add expo`): app settings and build profiles, the push service, web pages and sign-in the app opens, and links from your back end into the app.
- The `php` pack knows the Composer packages that send Expo push messages.
- Requests made through your own helper are drawn at the screens and hooks that call it, instead of at the helper when every use of it could be followed, and `tsconfig` path aliases and workspace package imports are followed.
- Fixed: redirects and settings written in `app.config.ts`; paths with empty or built parts; a phone app's base address (from `eas.json`, `app.config` `extra` or a written default) counts as part of the path, and a phone app's relative request is no longer matched to another package's route on its own.
- A library of ready packs: `lay kit library` and `lay kit add <name>`. Added code is off until you allow it.
- Pack authors: `ctx.parse()` with grammars for PHP, Python, Ruby, Go, Java, C#, Rust and Kotlin (or your own), `ctx.service()`, `emit.envRead()`, `detectLate` and `requires` (see `docs/PACKS.md`).
- A `vendor/` folder beside a `composer.json` or `go.mod` is no longer scanned, and code in a `composer.json` folder belongs to that folder's app.
- Faster scans: a large file is no longer read again for every HTTP call in it.
- The env report now also runs on a project with no JavaScript when a pack reports settings.

## 0.2.1 (2026-12-15)

- Desktop app: after a project is opened the window waits on the start page, which now says "Opening the map" and shows a loader, until lay's page answers. Before, it went to the page at once; on a large project lay can stay busy for a minute after it is ready, the old screen looked idle, and opening the project again meanwhile ended on the browser's "refused to connect" page. If lay's page has not answered after 5 minutes, lay is stopped and the start page says so.
- Opening a large project: after lay says it is ready, its page now answers in under a second. The System scan used to run in the same thread as the page and held it back for tens of seconds on a project of thousands of files; it now runs on a thread of its own, and the System part of the page fills in when it is done.

## 0.2.0 (2026-12-15)

- Functions page in the System view: search for a function, app, object or field and see what it changes field by field, which other functions that wakes or reads, what it sends out and what it relies on. Where the code does not say, the page says so instead of guessing.
- Object field table: for each field of an object, which functions write it, read it, select on it and are woken by it.
- Crons page: every scheduled function with its schedule in plain words and the pattern as written.
- Twenty functions now include what the helpers they call read and write, marked as inferred, and name the calls that could not be followed.
- Pack authors: `reads` and `writes` links carry per-site detail (see `docs/PACKS.md`).

## 0.1.1 (2026-12-15)

- A project you opened before shows its saved map at once while the files are read again; the page says "updating" until that is done.
- Project menu: "Open in browser" shows the map at `http://lay.localhost:<port>/`.
- Guards against overloading the computer: a memory ceiling (`LAY_MAX_MEMORY_MB`), a lower priority while reading the code (`LAY_PRIORITY=normal` turns it off), a limit on source files per scan (`maxFiles`), and a limit on parts drawn in the map, with "show more".
- `ignorePackages` in `lay.config.json`: packages that are never marked as broken, npm or your own workspace packages.

## 0.1.0 (2026-12-14)

- Code map with evidence for every relation, broken links, and table, flow, summary, diff and cycle views.
- System map: how apps, services, datastores and outside services connect. Framework support comes from packs.
- `lay.ts` user maps that work like an end-to-end test.
- Live traffic from your own apps and logs.
- Kits: export and import packs. Imported code stays off until you trust it by its hash.
- AI access: `lay mcp` (an MCP server that never changes your code) and a skill.
- Desktop app for Windows, Linux and macOS, with a project list, packs and AI setup.
