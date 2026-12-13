# Writing a pack

A **pack** is a model of one framework, library, platform or UI kit. It reads your repository and
says what runs there and how the parts connect: services, apps, functions, endpoints, screens, data
objects, external services and triggers. Every link carries the file and line that prove it.

The contract is `src/system/types.ts`. This page explains how to use it.

## Where packs come from

| Source | Location | Replaces |
| --- | --- | --- |
| builtin | `src/system/packs/<name>/index.ts` (found by folder, no registry) | |
| local module | `<root>/lay-packs/*.mjs` or `*.js`, default export is a pack. Runs only with `--local-packs` | builtin of the same name |
| declarative | `<root>/lay-packs/*.json` | builtin of the same name |
| configured | `"packs"` (files or folders; code needs `--local-packs`) and `"declarativePacks"` (inline) in `lay.config.json` | all of the above |

lay's output folder (by default under `~/.lay`) is not a place for packs.

**Security:** a `.mjs` / `.js` pack is an ordinary Node module with full access to your machine, so lay runs
none of the code a project brings unless you ask: add `--local-packs` to `lay scan`, `serve`, `watch`,
`system`, `packs`, `test`, `live`, `live pull` or `ingest` (in code: `runSystem({ ..., localCode: true })`).
Read the pack first. Without the flag, one line names the files that were not run. JSON packs run no code and
are always on; `--no-local-packs` (`localPacks: false`) turns those off too.

To see what your pack did: `lay packs [dir]` says which packs applied and why, `lay system [dir]` prints
the model (`--json` for all of it, `--only <pack>` to run one).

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

## The context (`ctx`)

| Need | Use |
| --- | --- |
| TS/JS files in the code model | `ctx.sourceFiles` |
| Any file (YAML, `.astro`, `.env.example`) | `ctx.glob(patterns)`, `ctx.readText`, `ctx.readJson`, `ctx.readYaml` |
| A syntax tree | `ctx.ast(rel)`, `ctx.walk(sf, visit)`, `ctx.ts` |
| Values | `ctx.staticString(sf, expr)`, `ctx.envVarName(expr)`, `ctx.calleeText(call)` |
| Packages | `ctx.packages`, `ctx.packageFor(rel)`, `ctx.hasDependency(name)` |
| Evidence | `ctx.evidenceAt(sf, node)`, `ctx.evidenceAtLine(rel, line, col)` |
| Settings | `ctx.options()` reads `packOptions.<pack name>` |

`ctx.glob` skips `node_modules .git .lay dist build out coverage .next .expo .turbo .vercel .worktrees
worktrees .cache ios/Pods android/build` and the config's `exclude`. With `include` set,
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

With type checking, import the identity helper in a TypeScript pack: `definePack({ ... })`.

`linkFromSite` takes the site twice, as `site` (decides the owner) and in `evidence`:

```js
const site = ctx.evidenceAt(sf, call);
emit.linkFromSite({ kind: 'http', to: apiNodeId, site, evidence: [site] });
```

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
  "packOptions": { "node-cron": {} }
}
```

`include`, `packInclude` and `exclude` are relative to the scan root, even when the file lives
elsewhere (`loadConfig(root, configPath)`).

## The builtin compose pack

Reads `compose.yml`, `docker-compose*.yml` and `*.dokploy.yml`. It gives one `system` per project (an
`*.override.yml` merges into its base file), a node per service (`datastore` or `queue` by image
name), `depends-on` links, `connects` links from environment values and commands that name another
service (by name, hostname, container name or network alias), and env bindings for those variables.
It does not read `.env` or `env_file` contents, so a host that only exists there is not seen;
`${VAR:-default}` uses the default.
