# Changelog

## Unreleased

- Fixed: in a project whose packages are not installed yet, many imports between its own packages were reported as
  "Cannot find module" although the file was there. An import of a declaration file (`.d.ts`) in another package is
  found now, and a `tsconfig.json` `paths` entry that points at nothing no longer hides the package of that name.

## 0.9.1 (2026-12-28)

- Fixed: in a folder with several repositories, a call could be drawn to the wrong app, because only its path was
  compared. Now a call through a variable reaches another repository only when that one serves more than half of
  what is asked through the variable, and a route of another repository no longer takes a word of the path for a
  value (`/api/orders/latest` is not `/api/orders/[id]`). Where a line that was right is gone, name the variable in
  `packOptions.http.apiEnv`.

## 0.9.0 (2026-12-28)

- **Six more packs in the library**: `supabase`, `react-router`, `shopify`, `hono`, `prisma` and `mastra`. Add one like
  `php` or `expo`; its code is off until you allow it. Together they show the tables, server routes, pages and agents of
  a web project, and follow calls from one app into another.

## 0.8.0 (2026-12-27)

- **A folder with very many apps opens.** lay held the TypeScript programs of all of them in memory at the same time, and
  stopped when that was too much. Now it reads them one at a time when they do not fit together, or when the computer has
  little memory left, and says so. The map is the same, it only takes longer.
- **Large folders are read sooner**, most of all on Windows. Its virus scanner looks at every file that is opened for the
  first time in a while, and lay waited for one file after the other. Now many are opened at once, ahead of the reading. The
  packs also read and parsed the same files several times over in a folder with thousands of them.
- **The diagram on the page of a function or route**
  - One click on a box lights up everything that leads to it and everything it leads to; the rest goes dim. A **double
    click** opens the function, the route or the fields of the record. Before, one click on a function went to its page.
  - Its lines can be followed like rails: a line goes on where it bends, and two that cross are not joined. What does the
    same to a box goes into it as one line with one arrow and one label, and no label lies on another, on a box or on a
    line it does not belong to.
  - It can be made larger and smaller (`Ctrl` and the wheel, `=`, `-`, two fingers, or its buttons), dragged, and fitted
    to its frame with `F`. The wheel moves a high diagram first and then the page.
  - The arrow keys go from box to box, `Enter` opens, and what is picked is said to a screen reader.
- Fixed: in a folder with more than 1,500 source files, a request made through a helper in another file could be missing on
  the map, or be drawn at the helper in place of the code that asks for it.
- Fixed: on Windows, lay took a file that somebody had only read for one that was saved. It heard of its own reading too, and
  read the project a second time right after it was opened.
- Fixed: `lay watch`, and the app, did not end after an error at the start, such as a folder with too many files. The app went on
  opening it and never showed why.
- Fixed: a very large map that was opened again was never renewed: "Invalid string length" at the end of the reading.
- Fixed: a file saved while `lay serve --watch` or the app read a folder for the first time stayed as it was on the map until
  it was saved once more.
- Fixed: the key at the bottom of a map let the boxes behind it show through its words.
- A scan that an AI tool asks for may take an hour now; it was stopped after 15 minutes.
- Packs can say which files they read next with `ctx.readSoon(files)`, see [PACKS.md](docs/PACKS.md).
- Fixed: a map that was clicked got a white frame.
- Fixed: after a file was made or deleted while lay was watching, a link to it from another package could stay missing, or a
  broken one unsaid, until the next scan.

## 0.7.1 (2026-12-26)

- Fixed: on a Mac `Shift+F10` opened no menu, because browsers there have no right click for it. `Option` with an arrow went
  back a page while you typed, in place of a word back. `Cmd+Option+B` did nothing, and `Option` alone went to the menus.
- Fixed: `Shift+F10` opened the menu of the box on the other map, in a corner, when something was picked on both.
  In the search, on Windows and Linux, it opened nothing: the menu of the browser comes there now, with **Paste**.
- Fixed: the code beside a problem closed each time the project was scanned again. It stays now, and is that of the file
  after the change.
- Fixed: on a busy computer the first key was lost when the window, the search on the map, the settings or the form of
  **Snooze** had just opened, and a quick click on **Next Place** too. The Code map was drawn at the wrong place and size
  for a moment, and the keyboard's row in the list of files jumped back when the details came late.
- Fixed: **Functions and routes** and the page of a function took the focus when they had been read, also from the menu, the
  search or the list where you were by then. The menu closed, and what you typed in the search went into the page.

## 0.7.0 (2026-12-26)

- Closing the last tab goes to **Welcome**, with the project still open. Before, the same page opened again, so the x
  looked broken and there was no way back to the start. Welcome is also under Help, and in a browser.
- **Security has a page**, in the browser, the desktop app and VS Code (key `4`): the packages with known vulnerabilities,
  the worst first, with the version that fixes each, a page for every package, and what could not be checked.
  - It asks before it goes online, as `lay security` does. After your yes, an open page asks again once a day; the
    question says so, and you can switch it off there or with `lay security --daily off`.
  - What was not there at the last check is marked **NEW**, and what is not found any more is under **Gone** with the reason.
  - **Snooze** puts a package aside until a day you choose. It comes back when something new is known about it.
  - It follows your lockfiles: update a package, and the page changes.
- **lay remembers which package names stayed on your computer** when you agreed to ask online. If one of them would be sent
  later, for example because it was taken off `neverSend`, lay names it and asks again. `--online on` in a script does not
  agree to that: it exits 2 and says what to do.
- **After this update lay asks once more** before it goes online: lay 0.6 did not write those names down. A script with
  `--online on` that ran with 0.6 in the same output folder exits 2 until you answer in a terminal, or run `lay security
  --online off` and then `--online on`. In CI, where the folder is new each time, nothing changes.
- Two projects that share one `--out` folder keep their own answer to the question. Before, each took away the other's.
- Fixed: files made to be slow could hold lay up for minutes: a `neverSend` or `exclude` entry with many stars, an `.npmrc` or
  `yarn.lock` with very long runs of spaces. Stars in `include`, `packInclude` and `exclude` cost nothing now, however many
  there are. An entry longer than 1,000 characters, or one that is more than 1,000 patterns or 20,000 characters with its
  braces written out, is left out, and lay says so; as an `--exclude` it is an error.
- Fixed: text in a project's `lay.config.json` could change what the terminal shows, just before the question of `lay security`.
- Fixed: when a virus scanner or a backup held one of lay's files for a moment, lay called the file damaged or told you to
  delete it. Now it waits up to two seconds, and says what is going on.
- Fixed: two links to lay's guides did nothing in the desktop app.
- Fixed: Details could not be scrolled.
- A new icon, in one style with the other tools of Shadows Keep, also in the browser tab and in the VS Code extension.
- The installer for the Mac is built apart from a release and added to it when it is ready.
- Every function of the pages, the start page and the commands is now on a list, some 1,700 lines, that is tried in a real
  browser and a real terminal before a release (`npm run test:page`). Writing it found over 300 faults, large and small.
  These were repaired:

**The window**

- Small and low windows work: menus, side bars, the panel and the page no longer lie over each other or outside the
  window, down to 400 x 270.
- A right click has a menu everywhere, with **Open in Editor** and **Copy Path** in the lists of files. `Shift+F10` opens
  the same menu.
- All lists work with the keyboard: arrows, Page Up and Page Down, Home and End, and typing the first letters of a name.
  Lists and trees tell a screen reader where you are.
- Escape empties a search field. A search, a filter and what is folded stay when you look at another place, and the panel
  comes back on the tab you left it at.
- `Ctrl+P` finds a name by several words, and Enter always opens what is shown for the words you see.
- In All code the headings no longer run into each other. A narrow table shows two of the three numbers, so that the name
  of the file can be read: "Uses" is left out, or "Lines" when the table is sorted by "Uses". Headings, numbers up to
  999,999 and the Copy button have their room in every font, also in those of Linux.
- Right after the desktop app was ended by force, its folder can still be in use. Now the app
  waits and tries again, and says why if no window can be opened.

**The maps**

- A double click opens every part: a service, a store, a timer, a file with settings.
- The Code map has a menu on each box, works with the keyboard, and keeps your zoom and place when a box is opened.
- The wheel no longer moves a map out of sight, and Find counts only what can be seen.
- On Timers, the app of a timer and what it reads and writes are links too.

**Code, Problems and Changes**

- A page that could not be read has a button to try again. When only the problems in the code or only those between the
  parts could be read, the page says so. Before, it showed the half as if it were all.
- Files with a byte-order mark and files in UTF-16 are read right.
- A click on what is gone is answered in Changes, and its name and path can be copied.

**A folder that holds several repositories**

- A call to an address lay does not know is no longer linked to the catch-all route (`/api/[...slug]`) of another
  repository, which fits every call. A route written out is still found there. When the catch-all is meant, name the
  variable with the address in `packOptions.http.apiEnv`.
- A variable is no longer linked to the `.env.example` of another repository.
- Code that no `tsconfig.json` lists no longer takes its global types from another repository, only those of Node.
- When two repositories have a package of the same name, a call through it follows the caller's own.
- The line that says what lay is building is short now, and with 20 programs or more lay says how far it is.

**What lay finds**

- `import './styles.css?url'` and other imports with a question mark for the bundler are found.
- `# REGION=eu-1   # a remark` in an `.env.example` counts as an optional variable.
- Problems names the framework when two have the same kind: "Unknown route (Next.js)", "Unknown route (Astro)".

**The terminal**

- One rule for exit codes: 0 done, 1 something was found, 2 lay could not do it. Before, some commands gave 1 for a
  mistake in the command. **Look at your scripts if they tell the two apart.**
- `lay check` fails when a rule in `lay.rules.json` could not be read. Before, it said "ok".
- A `--tsconfig` that does not exist, a misspelled key in `lay.config.json`, an unknown pack or a wrong number is said.
  Before, lay went on without a word.
- `lay projects` prints a table, and JSON with `--json`. `lay security`, `lay diff` and `lay check` take `--json` too, and
  `--help` works for every command.
- `lay test` says which line of code made a connection pass.
- Importing an access log with the wrong `--format` no longer keeps the file from being imported right afterwards.
- The desktop app has what `lay live run` and `lay live env` need. Before, it was missing there.

## 0.6.1 (2026-12-25)

- Fixed: lay stopped with "Maximum call stack size exceeded" on a project where some 1,500 files or more import each
  other in one long line. It reads them now (tried with 10,500), and finds the way from one end to the other.
- Fixed: a damaged file of saved parts could break the page. lay now reads the parts again.
- `lay security` names folders it could not look into: those it may not read, and links to a folder outside the project
  that has packages. With `--fail-on` they count as not checked: check that folder, or name it with `--accept-unchecked`.
- `lay security` shows what an advisory is about when it has no title, as those of Drupal modules. Before, you saw only
  its number. A first check with many findings says how far it is.
- Fixed on the page: one Back is enough after you click a step in the path of a part; Escape no longer drops the picked
  code on pages that do not show it; the path says when a picked file is no longer in the scan; the check mark at
  "Toggle Primary Side Bar Visibility" is right in a narrow window.

## 0.6.0 (2026-12-24)

- A new page that looks and works like VS Code: menus, a bar of icons, a side bar, tabs, a panel and a status bar. The
  eight tabs are now five places: System, Code, Problems, Changes and Packs. Old links still work.
- The map: one click picks a part and shows its links in the panel, a double click opens it, a right click has the rest.
  All parts are in a tree beside it, what it shows is chosen with check boxes, and Ctrl+F finds a part.
- Problems, Changes, All code, Calls, About this and Import cycles are lists as in VS Code: the code of the picked row
  opens under the list, and the filters are in the side bar. Problems has those in the code and those between the parts
  in one list. It hides notes at first, and says how many.
- Ctrl+Shift+P lists everything lay can do. The keys are those of VS Code: Ctrl+P searches, Ctrl+B and Ctrl+J hide the
  side bar and the panel, Ctrl+K Ctrl+S lists them all. Keys `1` to `8` changed: `1` System, `2` Code, `3` Problems,
  `5` Changes.
- Settings, with a search, saved at once: colours, tabs, what the maps start with and live traffic. The page follows the
  dark or light setting of your computer until you choose.
- The desktop app on Windows has one row at the top in place of three, with Open Folder, Open Recent and Scan Again in
  the File menu.
- The desktop app starts as VS Code does without a folder: the same window, with a Welcome page, Open Folder in the side
  bar and your last folders. A folder opens at once with the settings file it had, also when you drop it on a map. Kits
  are in the side bar at Packs. What lay says while it scans is in the Output tab.
- The desktop app keeps your settings and the sizes of the side bar and the panel for the next start.
- The page opens on the map of your system. When you open a saved scan again, that map is there at once while lay
  reads your files again.
- Inside VS Code the page is dark or light as the editor is, and leaves out what VS Code already shows. The "open in
  editor" arrows work there: they did nothing, because VS Code's own browser does not follow them.
- When the parts of your system cannot be read again, the page keeps the last ones, says how old they are and why.
- A browser tab that is not in view holds no connection to lay, so any number of them can be open.
- `/api/meta` says whether the parts of the system are read (`parts`), `/api/events` says when they are (`parts`), and
  `/api/system?wait=0` gives the last ones at once.
- `lay security`: installed npm and PHP packages with known vulnerabilities, malware first, with the lowest checked
  version that fixes each. It reads the lockfiles of npm, pnpm, yarn, bun and Composer, and asks OSV, Packagist and CISA.
  It says what is sent to whom and asks you first. `--fail-on` is for CI.
- A `security` tool on the MCP server reads the last check. It never goes online.
- `"security": {"neverSend": [...]}` in `lay.config.json` keeps package names on your computer.
- The wiki has a guide for each place you can use lay (desktop, browser, npm and VS Code) and one for the security check.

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
