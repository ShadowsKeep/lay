# Writing a pack

A **pack** is a model of one framework, library, platform or UI kit. It reads your repository and
says what runs there and how the parts connect: services, apps, functions, endpoints, screens, data
objects, external services and triggers. Every link carries the file and line that prove it.

The contract is `src/system/types.ts`. This page explains how to use it.

## Where packs come from

| Source | Location | Replaces |
| --- | --- | --- |
| builtin | `src/system/packs/<name>/index.ts` (found by folder, no registry) | |
| library | ready packs lay ships in `library/`; [add one](#the-library) and it is installed like any kit | |
| installed | the [kits](#kits) in `~/.lay/packs` (`LAY_HOME`). Rules are on; code runs only after `lay kit trust` | nothing: it may not take a builtin's name |
| local module | `<root>/lay-packs/*.mjs` or `*.js`, default export is a pack. Runs only with `--local-packs` | builtin or installed of the same name |
| declarative | `<root>/lay-packs/*.json` | builtin or installed of the same name |
| configured | `"packs"` (files or folders; code needs `--local-packs`) and `"declarativePacks"` (inline) in `lay.config.json` | all of the above |

lay's output folder (by default under `~/.lay`) is not a place for packs.

**Security:** a `.mjs` / `.js` pack is an ordinary Node module with full access to your machine, so lay runs
none of the code a project brings unless you ask: add `--local-packs` to `lay scan`, `serve`, `watch`,
`system`, `packs`, `test`, `live`, `live pull` or `ingest` (in code: `runSystem({ ..., localCode: true })`).
Read the pack first. Without the flag, one line names the files that were not run. JSON packs run no code and
are always on; `--no-local-packs` (`localPacks: false`) turns those off too. Installed code is a separate
permission: `--local-packs` never loads it, also when a project's `"packs"`, live `"sources"`, its
`lay-map` or a link point at the installed files, and `lay kit trust` never runs a project's code. A
project's code that you do run can do anything on your machine, that included.

**Slow regexes:** a pack is not sandboxed against time. A `/regex/` pattern in a JSON pack can backtrack
catastrophically on an ordinary name in your code and make a scan very slow, or seem to hang, without
running any code. The 200-character limit on a kit's regexes does not prevent this. If a scan stalls after
you add a pack or a kit, run it again with `--no-installed-packs` or `--no-local-packs` to find out which.

To see what your pack did: `lay packs [dir]` says which packs applied and why, `lay system [dir]` prints
the model (`--json` for all of it, `--only <pack>` to run one).

## Kits

A **kit** is one file, `<name>.laykit.json`, with 1 to 50 packs and optional settings. It is how you give
a pack to somebody else.

```sh
lay kit export --from path/to/project --name my-stack --settings --out my-stack.laykit.json
lay kit import my-stack.laykit.json --dry-run    # the rules and the code, without installing
lay kit import my-stack.laykit.json              # --replace overwrites a kit of the same name
lay kit list
lay kit show my-stack                            # read the code, copy its sha256
lay kit trust my-stack/node-cron --sha256 <hex>  # lay kit untrust my-stack/node-cron takes it back
lay kit remove my-stack
```

```json
{
  "format": "lay-kit-1",
  "name": "my-stack",
  "version": "1.0.0",
  "description": "Supabase and cron jobs",
  "packs": [
    { "name": "supabase", "type": "declarative", "definition": { "name": "supabase", "rules": [] } },
    { "name": "node-cron", "type": "code", "source": "export default { name: 'node-cron', detect: () => true, extract() {} };\n" }
  ],
  "settings": { "disable": ["compose"], "packOptions": { "http": { "includeTests": true } } }
}
```

**Export.** `--from <dir>` takes that project's packs (`lay-packs/`, `"packs"`, `"declarativePacks"`): all
of them, or the ones you name. `--settings` adds its `disable` and `packOptions`; read the file before you
share it, because options are copied as they are. Without `--from`, name installed kits or `<kit>/<pack>`.
`--name` is needed for more than one pack or with settings. Without `--out` the kit is printed (in Windows
PowerShell use `--out`: its `>` writes UTF-16, which import refuses). `--out` must be outside the project
and may only overwrite a kit file.

**Import** also takes a single pack file, such as `examples/packs/twenty-ui.json` or
`examples/packs/node-cron.mjs`, and installs it as a kit of one.

**What a kit may hold.** Kit and pack names are lower case letters, digits and `-`. A pack may not take a
builtin's name. A code pack is one `.mjs` or `.js` ES module that imports only Node's own modules and is
written as `export default { name: '...', ... }` with a literal name. Settings are `disable` (never `map`)
and `packOptions`. Limits: 2 MiB, 50 packs, 500 rules per pack, 200 characters per regex, 32 levels of
nesting in a definition or in settings. Unknown keys are refused.

**Needing a newer lay.** A code pack can say `requires: ['parsers']` in its default export, as a literal
list. A lay without one of the features refuses to import it and says why. Releases up to 0.2.1 do not know
`requires`, so also check in `detect` (`typeof ctx.parse !== 'function'`) and give that as the `reason`.

**What installing does.** Every installed kit applies to every scan until you remove it; `detect` keeps a
pack to the repositories it is about. Kits are read in name order, after the builtins and before the
project's own packs, which may replace an installed pack. A kit's `disable` adds to the project's, and the
project's `packOptions` for a pack replaces the kit's whole. `--no-installed-packs` leaves all kits out of
one run. In code, `runSystem` loads them only with `installedPacks: true`.

**Code in a kit** is stored but not run. `import`, `show`, `list`, `export` and `trust` only read it.
`lay kit trust` takes the sha256 of the code you read, and a scan hashes the file again and loads those very
bytes: if the file changed, or the kit was replaced with other code, it is off again. Allowed code has full
access to your machine; the import check above is about portability and is not a sandbox. Do not let a script
or an AI assistant run `lay kit trust` for you.

An installed pack is loaded from memory, so it has no file around it: `import.meta.url` is a `data:` URL, and
relative imports and `createRequire(import.meta.url)` do not work (use `import` or
`process.getBuiltinModule`). Its `ctx.options()` can come from any installed kit or from the project being
scanned, so treat them as input you do not control.

If `packs/trust.json` cannot be read, no installed code runs, and `trust`, `untrust`, `import` and `remove`
change nothing until you delete it.

With `--json`, every `lay kit` command prints one object: `{"ok": true, ...}` (exit 0), or
`{"ok": false, "error": {"code", "message"}}` (exit 2).

## The library

lay ships ready packs, one file each, so adding one needs no network:

```sh
lay kit library                  # what is there, and whether you have it
lay kit add php                  # --dry-run to read it first, --replace to take lay's newer copy
lay kit trust php/php --sha256 <hex>
```

The desktop app lists them in its side bar at **Packs**, when no folder is open. A library pack is a kit like any other: its code is off
until you allow it.

| Pack | Reads |
| --- | --- |
| `php` | PHP and Laravel: routes, Inertia and Blade pages, Ziggy `route()` calls, Eloquent reads and writes, jobs, listeners, mail, commands, the schedule, outside services and settings. A PHP project without Laravel gets its apps, services and settings. It does not read inside Blade templates, and it gives no link for a name the code builds at run time. |
| `expo` | Expo apps: name, scheme, bundle id and build profiles; the push service; web pages the app opens and third-party sign-in; links from the back end into the app (`scheme://` addresses and universal or app link files). Screens come from the built-in `expo-router` pack. It never runs `app.config.ts`, and it links through an address in a variable only when something says that variable is yours. |
| `supabase` | Supabase: tables, database functions, triggers and pg_cron jobs from the migrations; edge functions and the calls that reach them; storage buckets; what the code reads and writes with `from()` and `rpc()`. It reads the SQL with patterns, so a table made in the dashboard, or by SQL built at run time, is shown as not in the migrations. |
| `react-router` | React Router apps: pages, layouts and loader or action routes, from `app/routes.ts`, `flatRoutes()` file names, `<Route>` and `createBrowserRouter`; links between them, and a link that no route serves. |
| `shopify` | Shopify apps: the address the app is served at, webhooks and the routes that answer them, extensions, and what Admin GraphQL queries and mutations read and write. |
| `hono` | Hono servers: routes, `basePath()` and `route()` mounts, also inside Supabase edge functions. A path built at run time is left out. |
| `prisma` | Prisma: a table for each model of the schema, and what `prisma.<model>.<call>()` reads and writes. |
| `mastra` | Mastra: agents, tools, workflows and custom API routes, what each agent uses (also through a function that puts its tools together; one that is removed again at run time still shows), and the provider of its model. |

A library pack is built from `library-src/<name>/` with `npm run build:library`; the built file in
`library/` is committed.

## Concepts

**Node**: a thing that runs or is connected to. `kind` is an open string; reuse the well-known kinds
(`system service datastore app function endpoint screen layout component object external scheduler
queue config library`) so the UI can style them. `id` defaults to `<pack>:<kind>:<key>`. Choose a
`key` that survives edits: a name or path, never a line number.

**Link**: `kind` + `from` + `to` + evidence. Well-known kinds: `depends-on connects http webhook
triggers reads writes emits subscribes navigates renders uses defines extends contains`. Use
`confidence: 'inferred'` when a naming convention or heuristic made the link; `'declared'` (default)
when the code or config states it.

**Anchor** (`node.entity`): the code-model entity the node stands for, for example
`sym:src/jobs.ts#purgeSessions`, `file:src/server.ts` or `package:apps/api`. It lets the UI jump to
the code, and it drives **owner resolution**.

**Owner resolution**: `emit.linkFromSite({ to, site, ... })` names only the target and the place in
the code. After all packs ran, the `from` end becomes the innermost node whose anchor contains that
place: symbol, then file, then directory/package. If none does, a `code:app:<package dir>` node is
created. `emit.issue()` without `node` is assigned the same way. Nodes of kind `external datastore
object queue scheduler library config` never own code, even when anchored: they are targets.

**Merging**: emitting an id that exists merges into it. The first pack keeps the node; existing
values win; missing ones are filled; tags and `attrs.host` are unioned. Emit another pack's id to
attach to its node. Links merge on `kind|from|to`; evidence is deduplicated; `declared` wins.

**Cross-pack facts**: `emit.bindEnv('DATABASE_URL', nodeId)` says which node a variable points at;
`emit.endpoint({ nodeId, method, path })` registers a route. Other packs read both in `finalize`.
The first binding of a name wins.

**Phases**: `detect` (cheap), then `extract` for every pack, then `finalize` for every pack that has
one. `after: ['compose']` orders a pack behind others; names that are not loaded are ignored. A pack
that throws contributes nothing from that phase, its error is reported in `system.packs`, and the
scan continues.

### Shared attribute names

The live-traffic layer matches on these, so use them exactly:

| Node | Attributes |
| --- | --- |
| `endpoint` | `method`, `path` (as declared), `servedPath` (URL pattern it is served at, when known) |
| `external` | `host` (string, or string[] after merging) |
| `function` | `universalIdentifier` when the framework has one |

### Field detail on `reads` and `writes` links

A `reads` or `writes` link from a function to a data object can say what the code does at each site, so
the Functions page can show which fields a function changes, with what value and what for. Put it in the
link attribute `detail`: a list of JSON strings, one per code site. Build each string with
`encodeDetail()` from `src/system/access-detail.ts`; readers use `detailOf()`.

| Key | Meaning |
| --- | --- |
| `file`, `line` | the site (required) |
| `op` | `find`, `create`, `update`, `upsert` or `delete` |
| `fields` | fields selected (reads) or written (writes) |
| `where` | fields used in the filter |
| `set` | written field to the value the code states; leave a field out when its value depends on the run |
| `dynamic` | `true` when some fields are decided at run time (spread data, computed keys) |
| `why` | the nearest comment in the source; never write one yourself |
| `via` | the helpers the function went through to reach the site, outermost first |

Links that merge keep the union of their sites, sorted. A function that reaches a helper can be credited
with the helper's effects: emit the link from the function with `confidence: 'inferred'` and put the
helper names in `via`. For an outbound `http` link credited the same way, use the link attribute
`through` (the key `via` already holds the library name there). Calls a pack could not follow belong in
the function node's `notFollowed` attribute (a list of names), so the page says so instead of guessing.

## The context (`ctx`)

| Need | Use |
| --- | --- |
| TS/JS files in the code model | `ctx.sourceFiles` |
| Any file (YAML, `.astro`, `.env.example`) | `ctx.glob(patterns)`, `ctx.readText`, `ctx.readJson`, `ctx.readYaml` |
| Many files that are not in `sourceFiles` | `ctx.readSoon(files)` before you read them, in the order you will: where a virus scanner makes opening files slow, lay opens them ahead. A pack that also has to run on lay 0.7.1 asks for it with `ctx.readSoon?.(files)` |
| A syntax tree | `ctx.ast(rel)`, `ctx.walk(sf, visit)`, `ctx.ts` |
| A tree of another language | `ctx.parse(rel, grammar)` ([below](#other-languages)) |
| An outside service | `ctx.service(hostOrPackage)` gives the node every pack uses for it |
| Values | `ctx.staticString(sf, expr)`, `ctx.envVarName(expr)`, `ctx.calleeText(call)` |
| Packages | `ctx.packages`, `ctx.packageFor(rel)`, `ctx.hasDependency(name)` |
| Several repositories in one folder | `ctx.repositoryFor(rel)`: the folder of the file's own, `''` for the scanned folder |
| Evidence | `ctx.evidenceAt(sf, node)`, `ctx.evidenceAtLine(rel, line, col)` |
| Settings | `ctx.options()` reads `packOptions.<pack name>` |

`ctx.glob` skips `node_modules .git .lay dist build out coverage .next .expo .turbo .vercel .twenty
.worktrees worktrees .cache ios/Pods android/build` and the config's `exclude`. With `include` set,
`sourceFiles` holds only included files, while `glob` and `readText` also see `packInclude`, and the
`package.json` and map files above the included folders. A pack that must read code in `packInclude` has to
find it with `ctx.glob`.

`calleeText` gives `fetch`, `axios.get`, `client.people.findMany`, `db.from().insert`, `new Stripe()`.

## A JavaScript pack

This is `examples/packs/node-cron.mjs`. Copy it to `<root>/lay-packs/` and run lay with `--local-packs` to use
it.

```js
export default {
  name: 'node-cron',
  version: '1.0.0',
  description: 'Jobs scheduled with node-cron',

  // cheap: does this repo use it at all?
  detect: (ctx) => ({ applies: ctx.hasDependency('node-cron'), reason: 'node-cron dependency' }),

  extract(ctx, emit) {
    const { ts } = ctx; // use the parser lay gives you; never build a Program
    emit.nodeStyle('scheduler', { label: 'schedule', glyph: 'cron', color: '#b58900' });

    for (const file of ctx.sourceFiles) {
      const sf = ctx.ast(file);
      if (!sf) continue;
      let anonymous = 0; // ids must not contain line numbers, so count instead
      ctx.walk(sf, (node) => {
        if (!ts.isCallExpression(node) || ctx.calleeText(node) !== 'cron.schedule') return;
        const [when, handler] = node.arguments;
        // Only a literal or a const: a template with run-time parts would come back with "*" for them,
        // which looks like a real cron field. Say nothing rather than guess.
        if (!when || !handler || !(ts.isStringLiteralLike(when) || ts.isIdentifier(when))) return;
        const schedule = ctx.staticString(sf, when);
        if (!schedule) return;

        const evidence = ctx.evidenceAt(sf, node);
        const name = ts.isIdentifier(handler) ? handler.text : `inline-${++anonymous}`;

        // the job: anchored on its function so that everything the function does belongs to it
        const declared = sf.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
        const at = declared ? ctx.evidenceAt(sf, declared.name) : evidence;
        const job = emit.node({
          kind: 'function',
          key: `${file}#${name}`,
          name,
          file,
          line: at.line,
          entity: declared ? ctx.entityAt(file, at.line) : undefined,
        });

        const timer = emit.node({ kind: 'scheduler', key: `${file}#${name}`, name: schedule, file, line: evidence.line, attrs: { schedule } });
        emit.link({ kind: 'triggers', from: timer, to: job, evidence: [evidence] });
      });
    }
  },
};
```

`linkFromSite` takes the site twice, as `site` (decides the owner) and in `evidence`:

```js
const site = ctx.evidenceAt(sf, call);
emit.linkFromSite({ kind: 'http', to: apiNodeId, site, evidence: [site] });
```

## Other languages

lay ships [tree-sitter](https://tree-sitter.github.io/) grammars for `php`, `python`, `ruby`, `go`,
`java`, `csharp`, `rust` and `kotlin`, so a pack for one of them needs no parser of its own.

```js
export default {
  name: 'python-env',
  version: '1.0.0',
  requires: ['parsers'],
  detect: (ctx) => typeof ctx.parse === 'function' && ctx.glob('**/*.py').length > 0,

  extract(ctx, emit) {
    for (const file of ctx.glob('**/*.py')) {
      const tree = ctx.parse(file, 'python'); // undefined when it cannot be read or is over 1 MB
      if (!tree) continue;
      for (const call of tree.rootNode.descendantsOfType('call')) {
        if (call.childForFieldName('function')?.text !== 'os.getenv') continue;
        const [name, fallback] = call.childForFieldName('arguments')?.namedChildren ?? [];
        if (name?.type !== 'string') continue;
        const at = call.startPosition;
        emit.envRead({
          name: name.text.slice(1, -1),
          site: ctx.evidenceAtLine(file, at.row + 1, at.column + 1),
          hasDefault: !!fallback,
        });
      }
    }
  },
};
```

- **The tree** is web-tree-sitter's own: rows and columns are 0-based, evidence lines are 1-based. lay keeps
  the trees until the scan ends and frees them; do not delete or edit one. A file with syntax errors still
  gives a tree, with `ERROR` nodes where it is broken.
- **Your own grammar.** For any other language, put the bytes of a tree-sitter `.wasm` inside your pack (as
  base64, say) and pass `ctx.parse(file, { name: 'swift', wasm })`. A pack is still limited to 2 MiB.
- **Settings.** `emit.envRead()` in `extract` hands a read to the builtin env pack, which reports the ones
  no env example declares. `hasDefault` marks a read the code gives a value for.
- **A pack that depends on others.** `detectLate(ctx, system)` is asked after every `extract` when
  `detect` said no; say yes there to run `extract` and `finalize` after all.
- **Dependency folders.** A `vendor/` folder beside a `composer.json` or `go.mod` is not scanned.

## A declarative (JSON) pack

No code: patterns over calls, JSX tags and imports. Save as `lay-packs/supabase.json`.

```json
{
  "name": "supabase",
  "detect": { "dependency": "@supabase/supabase-js" },
  "nodeStyles": { "table": { "label": "table", "glyph": "tbl", "color": "#3ecf8e" } },
  "nodes": [{ "id": "supabase:system:db", "kind": "datastore", "name": "Supabase" }],
  "rules": [
    {
      "call": "*.from",
      "arg": 0,
      "node": { "kind": "table", "key": "{arg0}", "name": "{arg0}", "parent": "supabase:system:db" },
      "link": { "kind": "reads" }
    },
    {
      "call": ["*.insert", "*.update", "*.upsert", "*.delete"],
      "chainArg": { "call": "*.from", "arg": 0 },
      "node": { "kind": "table", "key": "{arg0}" },
      "link": { "kind": "writes" }
    }
  ]
}
```

In this example `db.from('users').insert(x)` produces both a `writes` link and, from the first rule,
a `reads` link. To record reads only for real reads, make the first rule
`"call": "*.select", "chainArg": { "call": "*.from", "arg": 0 }` and use `{arg0}` as before.

### Rule fields

| Field | Meaning |
| --- | --- |
| `call` | Callee patterns. `fetchUsers` exact; `*.from` any receiver (not `Array.from` and other JS globals); `client.*.findMany` one segment; `**` any number; `/regex/flags`. Includes `new X()`. |
| `jsx` | JSX tag patterns, same syntax: `Link`, `Ui.*`, `/^[A-Z]/`. |
| `import` | Module patterns: `stripe`, `@aws-sdk/*`, `twenty-ui/**`, `/regex/`. Alone, the rule fires once per runtime import (type-only imports are skipped). Together with `call` or `jsx`, it keeps only names imported from a matching module. |
| `arg` | Argument index that supplies `{arg0}` (default 0 when a template uses it). |
| `chainArg` | Take `{arg0}` from an earlier call of the same chain: `{ "call": "*.from", "arg": 0 }`. |
| `attr` | JSX attribute that supplies `{attr}`; the rule needs it. |
| `files` | Only these files (`!pattern` excludes). |
| `node` | `{ kind, key, name?, parent?, attrs? }`, templated. Without `link` it **declares** the thing at this site and anchors it, so code inside owns its own calls. |
| `link` | `{ kind, to?, confidence?, attrs? }` from the owner of the site to `node`, or to the id template `to`. |
| `issueIfMissing` | `{ kind, severity, message }`: report the site when the target does not exist after all packs ran. The target is `link.to`, or else the id `node` describes (that node is then not created by this rule). |

Placeholders: `{arg0}`, `{attr}`, `{import}`, `{file}`, `{package}`, `{tag}` (jsx rules; with
`import` it is the exported name, so `<TButton/>` imported as `Button as TButton` gives `Button`).

A value must be statically known: a literal, a same-file `const`, or concatenations of those.
Otherwise the rule does not fire at that site.

A second example, for a UI kit, is `examples/packs/twenty-ui.json`.

## Testing a pack

```ts
import * as path from 'node:path';
import { expect, it } from 'vitest';
import { runPackOnFixture } from '../src/system/testing.js';
import myPack from '../lay-packs/my-pack.mjs';

it('finds the jobs', async () => {
  const system = await runPackOnFixture(path.resolve('test/fixtures/my-app'), [myPack]);
  expect(system.packs[0].error).toBeUndefined();
  expect(system.nodes.map((n) => n.id)).toContain('my-pack:function:nightly');
});
```

`runPackOnFixture(root, packs)` runs only those packs (plus builtin packs named in their `after`) on
a light code model: files and symbols from the parser, no type checker, no relations. `lightModel(root)`
builds that model alone. Both work on real repositories, and neither writes to them. For a JSON pack,
pass `declarativeToPack(json)`; `validateDeclarativePack(json)` lists what is wrong with one.

Check `system.packs[*].error`: a pack that throws does not fail the call.

## Rules for determinism and evidence

1. The same input gives the same output. Only `generatedAt` and `packs[*].ms` differ between runs.
   No clocks, randomness, network calls or environment variables of the machine.
2. Ids never contain line numbers or absolute paths.
3. Every link has at least one evidence site: file (relative, forward slashes), 1-based line and
   column, and the trimmed line. Links without evidence are dropped.
4. Never invent a link. If a value is not static, emit nothing. If a convention suggests a link, mark
   it `inferred`.
5. Do not execute the repository's code and do not build a TypeScript Program.

## lay.config.json

All fields are optional. Comments and trailing commas are allowed.

```jsonc
{
  "include": ["app", "services/*"],   // analyze only these; each is its own project
  "packInclude": ["deploy"],          // extra folders packs may read
  "exclude": ["*.gen.ts", "legacy"],  // folder names, path prefixes or globs
  "packs": ["./tools/lay-packs"],     // relative to this file
  "declarativePacks": [],
  "disable": ["compose"],
  "packOptions": { "node-cron": {} },
  "ignorePackages": ["react", "@acme/*"], // never marked as broken; "*" means every package
  "maxFiles": 50000                       // the most source files one scan reads; 0 = no limit
}
```

Two packs take an `apiEnv` list, the variables that hold this codebase's own address:

```jsonc
{
  "packOptions": {
    "http": { "apiEnv": ["EXPO_PUBLIC_API_URL"] }, // only these are matched against your endpoints
    "expo": { "apiEnv": ["EXPO_PUBLIC_WEB_URL"] }  // pages opened through these are your pages
  }
}
```

Without `http.apiEnv` any variable may be yours. `expo` links a page through a variable only when the
variable is listed or another part of the project binds it.

In a folder with several repositories, a call through a variable is drawn into another repository only when
that one serves more than half of what is asked through the variable. When a line is missing for that reason,
name the variable in `http.apiEnv`. The list then has to hold every variable that is yours.

`include`, `packInclude` and `exclude` are relative to the scan root, even when the file lives
elsewhere (`loadConfig(root, configPath)`). In a pattern `*` and `?` stay within one name, `**` is any
number of folders, and `{a,b}` is a choice, also with a `/` in it: `{**/legacy,apps/*/old}`. `[abc]` is one
of these letters, but in `exclude` only beside `*`, `?` or `{`: `app/[id]` alone is the folder with that name.

An entry can have 1,000 characters. Written out without its braces it can be 1,000 patterns, with 20,000
characters together. lay leaves out an entry over a limit, and says so. `lay security` then sends nothing
until that is repaired: the packages of a folder you meant to exclude would be sent too.

### Packages that are never marked as broken

`ignorePackages` lists npm package names and your own workspace packages. A name may use `*`
(`@acme/*`, `lodash.*`), and `"*"` alone means every package. Issues about a listed package are left
out of the scan: an import of a package that `package.json` does not declare, an import of a workspace
package that has no such entry, and a name the package should export but does not. The package stays on
the map and keeps its links. A broken relative or alias import, and type errors, are your own code and
stay. The scan says how many issues it left out. Changing the list makes the next scan run in full.

### Guards against overloading the computer

- **Memory.** While lay reads the code, it watches its own memory. A folder whose apps do not fit in it together is read one
  app at a time, which takes longer. It stops, and says what to do, when it
  uses more than half of the computer's memory (at least 1.5 GB). Set `LAY_MAX_MEMORY_MB` to choose your own
  ceiling (256 or more). The map that was saved earlier stays on screen.
- **Priority.** lay runs below normal priority, so other programs stay quick. Set `LAY_PRIORITY=normal` to
  turn this off.
- **Files.** A scan of more than `maxFiles` source files (default 50,000) is refused, with a message that
  says to narrow it with `include` / `exclude`. Set `"maxFiles": 0` for no limit.
- **Map size.** The window draws at most 250 parts at first, parts with broken links first, and says how
  many it left out. "show 250 more" and "show all" draw more.

## The builtin compose pack

Reads `compose.yml`, `docker-compose*.yml` and `*.dokploy.yml`. It gives one `system` per project (an
`*.override.yml` merges into its base file), a node per service (`datastore` or `queue` by image
name), `depends-on` links, `connects` links from environment values and commands that name another
service (by name, hostname, container name or network alias), and env bindings for those variables.
It does not read `.env` or `env_file` contents, so a host that only exists there is not seen;
`${VAR:-default}` uses the default.
