# Importable language packs: lay parsers, a pack library, and a PHP pack

Status: approved by the owner on 2026-12-19. Not committed.

## Why

lay reads TypeScript and JavaScript only. In a Laravel app with a JavaScript front end it shows the front end and nothing behind it: no routes, no data, no jobs, no outside services, and no link from a page to what it calls.

lay cannot build in every language and system. People need to take packs from a library, import them, and write their own. So PHP is delivered as the first pack of that kind, and lay gains only what such packs cannot do without.

## What the owner sees

The desktop **Packs** page lists a library. **PHP and Laravel** is in it: Add, then Allow, because it is code. The same from the command line:

```
lay kit library
lay kit add php
lay kit trust php/php --sha256 <hex>
```

The next scan of a Laravel project shows, on the system map and the Schedule page:

```
screen Events/Show ──http──▶ POST /api/events/{event}/check-in ──writes──▶ tickets
        ▲                              │
        │ renders                      └──emits──▶ job SendReceipt ──http──▶ Resend
GET /events/{event} ──reads──▶ events

every 5 minutes ──triggers──▶ command orders:expire ──writes──▶ orders
```

Every line has a file and line behind it.

## Goals: lay

These work for any language, not only PHP.

1. **Parsers.** An imported pack can ask lay to parse a file. lay ships tree-sitter with grammars for PHP, Python, Ruby, Go, Java, C#, Rust and Kotlin, and a pack can bring a grammar for any other language inside itself. lay reads the file itself, so the rules for secret files and scan scope apply. A file it cannot read gives the pack nothing and one log line. A file with syntax errors gives the pack what could be read, with the broken places marked, and one log line.
2. **Settings read in other languages.** A pack can report the settings its code reads. The env pack counts them as it counts JavaScript ones. A read with a default value is not reported as undeclared. A project with no env example and no JavaScript still gets the env report when a pack reports reads.
3. **Outside services.** A pack can get the same service node, id and name that lay's HTTP pack uses.
4. **Dependency folders.** A `vendor/` folder beside a `composer.json` or `go.mod` is not scanned, by the code map, by any pack or by watch mode.
5. **Folders without `package.json`.** Code in a `composer.json` folder belongs to that folder's app.
6. **Watch mode** rescans when a file in a parsed language changes.
7. **Library.** lay ships a folder of ready packs. They can be listed and added from the command line and the desktop Packs page, which also show when the library copy differs from the installed one. No network.
8. **Versions.** A kit can say which lay it needs, and lay says so in words when it is too old. Releases up to 0.2.1 do not know this, so the PHP pack also checks for itself and reports why it did not run.
9. **Docs** explain how to write a pack that uses a parser.

## Goals: the PHP pack

1. **Apps.** One app node per `composer.json` outside `vendor/`. It is the same node as the `package.json` app in that folder when there is one.
2. **Routes.** Every HTTP route, with method, full path, name and middleware: groups (prefix, name, middleware, controller, nesting), `resource` and `apiResource` with `only` and `except`, `match`, `any`, `view`, `redirect`, `Route::inertia`, the route files and api prefix set in `bootstrap/app.php` (including route files loaded in a `glob` loop or by `require`), and the older `RouteServiceProvider` style.
3. **Pages.** Inertia pages (`Inertia::render`, `inertia()`, `Route::inertia`) become screens anchored on their JavaScript file, so the calls made in that file belong to the screen. `view('x')` becomes a screen on the Blade file.
4. **Front end to back end.** `route('name')` in JavaScript and TypeScript (Ziggy) links the code to the named route. `axios` and `fetch` calls with paths are matched by lay's existing HTTP pack.
5. **Data.** Eloquent models become data objects named by their table. Reads and writes come from model calls, relations and `DB::table()`. Calls into the project's own classes (services, actions) are followed, so a route shows what its whole handler touches, up to 4 calls deep. This works for controller methods and for handlers written inline in a route file. A model type-hinted in a handler counts as a read.
6. **Background work.** Jobs, listeners, mail, notifications and console commands become functions. Dispatching one is a link. Scheduled ones get a scheduler node with a cron pattern, so they appear on the Schedule page.
7. **Outside services.** From known Composer packages (for example Cashier means Stripe), and from `Http::`, Guzzle and curl calls whose address is a literal, a setting, or a `config()` value that leads to one.
8. **Settings.** It reports `env()`, `getenv()` and `$_ENV` reads.
9. **Broken links.** `php/unknown-route` (a route name nothing defines), `php/missing-handler` (a route pointing at a method that is not there), `php/unknown-page` (a page with no file). Only when the name is written out in full.

A PHP project without Laravel gets goals 1, 7 and 8.

## Non-goals

- A remote registry, downloading packs, or automatic updates.
- A command that writes a new pack for you.
- Packs for other languages. lay gets the parsers; their packs come later, from anyone.
- A Swift grammar in lay. There is no official ready-built one; a pack can bring one.
- PHP in the code map, symbol search or diff. This is the system map only.
- Reading inside Blade templates.
- Running PHP, `artisan` or Composer.
- Live traffic matching and `lay.ts` expectations for PHP.
- Symfony and WordPress.
- The Expo pack. It has its own design after this one.

## Anti-goals

- A link lay is not sure of shown as fact. A name built at run time gets no link and no warning; a guess is marked `inferred`.
- One bad file stopping a scan.

## Constraints

- lay reads code and never runs it.
- An imported pack is one `.mjs` file of at most 2 MiB that imports only Node's own modules, and its code is off until the person allows it. This holds for library packs too.
- A library pack is built from several TypeScript files into one unminified file, so a person can read it before allowing it. The built file is committed, and a test rebuilds it and compares.
- The desktop app must ship the parsers and the library, with licences. The parsers add about 15 MB.
- Grammar files are copied into lay from their official npm packages, with each licence and checksum, not installed as dependencies.
- Secret files stay unread; setting values are never stored.
- Files over 1 MB are not parsed, and are logged.
- Same input, same output: stable ids, sorted results, 1-based lines.
- One screen change: the library list on the desktop Packs page. No new node or link kinds.
- Test fixtures are made up. Nothing from the owner's projects goes into the repository.

## Approaches

### How PHP reaches a person

1. **lay ships parsers, packs are imported (chosen by the owner).** Packs stay small. lay has to provide each parser.
2. **Each pack carries its own parser.** Any language without a lay release, but every author needs a build step that packs the parser in, and there is much more code to read before allowing.
3. **Build PHP into lay.** The least work. Rejected: nobody could add or change a language themselves.

### Which parser

1. **tree-sitter (chosen after a test).** One engine with a small grammar file per language, and a pack can carry its own grammar, so a new language does not need a lay release. Replaces `php-parser`.
2. **`php-parser`.** A detailed PHP tree, but PHP only: every other language would wait for a lay release and bring its own tree shape.

The test, on a large real Laravel project: both read the same function calls, method calls, classes and methods in every file, at about the same speed. tree-sitter read through newer PHP syntax and very deep nesting that made `php-parser` fail. Reading its tree in place used less memory than `php-parser`; copying it into plain objects used about twice as much, so lay must not copy it. A PHP grammar packed inside a pack file came to under 100 KB and lay's kit check accepted it. Not yet tested: the oldest Node lay supports, and the grammars other than PHP.

## How it is put together

In lay:

| Part | Change |
|------|--------|
| Pack API (`types.ts`, `runtime/`) | `parse()`, `envRead()`, `envReads`, `service()`, and a second chance to apply for a pack that depends on what others reported |
| env pack | Counts reported reads |
| Ignore rules (analyzer, pack file walk, watchers) | The dependency folder rule |
| Owner resolution | `composer.json` folders |
| `kit/` | `lay kit library`, `lay kit add`, the `requires` field |
| Desktop app | Library list on the Packs page; ships parsers and library |
| Build | `library-src/<name>/` is bundled to `library/<name>.mjs` with rolldown, pinned as a development dependency |

The PHP pack lives in `library-src/php/`, one job per file: parsing helpers, class index, routes, models, following calls, background work, services, front end, and the pack itself.

## Done means

- Tests on made-up fixtures (one Laravel app with a JavaScript front end, one plain PHP project) run the built library file and check nodes, links, issues and the cases that must produce nothing.
- In an empty lay home, `lay kit add php` installs it, and after allowing, a scan shows the PHP nodes.
- Every grammar lay ships loads and parses a small file in a test, also on the oldest Node lay supports.
- A pack that brings its own grammar is covered by a test.
- A PHP project with no TypeScript, JavaScript or env example scans without an error and reports its settings.
- The existing tests still pass.
- A scan of a real Laravel project on the owner's computer, with the pack allowed by the owner, is compared by hand against its route files.

## Calls made while writing, for the owner to check

- Library packs still need the Allow step. It is lay's existing safety rule.
- The library ships inside lay; nothing is downloaded.
- The library list is added to the desktop Packs page.
- Packs walk tree-sitter's own tree. lay keeps the trees for the scan and frees them afterwards.
- A grammar that fails to load in the test is left out and named to the owner.

## Left to the builder

Exact node ids, how calls are resolved to classes, the list of known Composer packages, and the parser API's exact shape.
