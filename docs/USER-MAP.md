# The user map

A user map is your own statement of how the system should connect. lay shows it as a layer on top of what it
detects, and treats every declared connection as a test: **no detected connection, no pass.**

Run `lay test` to check it (section 7). The System tab of `lay serve` shows the same results.
(`lay` on this page is short for `node /path/to/lay/dist/cli.js`.)

## 1. Install

`lay-map` is not on npm yet, so install it from a lay checkout:

```sh
npm i -D /path/to/lay/packages/lay-map
```

For maps you need only `defineMap` and its types from it (it also holds the capture code for
[live traffic](LIVE.md)). lay does not need it installed to read your maps.

## 2. Write a map

Create `lay.ts` at the project root.

```ts
import { defineMap } from 'lay-map';

export default defineMap({
  name: 'shop',
  nodes: {
    intake: { kind: 'function', match: 'intake-shippo' },
    shippo: { kind: 'external', match: 'api.shippo.com' },
    billing: { kind: 'service', name: 'billing-worker' }, // planned: fails until it exists
  },
  links: [
    { from: 'api', to: 'postgres', kind: 'depends-on' },
    { from: 'intake', to: 'shippo', kind: 'http' },
    { from: 'shippo', to: 'POST /webhooks/shippo', kind: 'webhook' },
    { from: 'intake', to: 'shipments', note: 'one row per label' },
    { from: 'shippo', to: 'shipments', kind: 'reaches' },
    { from: 'api', to: 'Stripe', optional: true },
    { from: 'billing', to: 'postgres' },
  ],
  flows: [{ name: 'label', steps: ['shippo', 'POST /webhooks/shippo', 'intake', 'shipments'] }],
});
```

Several maps are fine: `lay.ts` plus any `*.lay.ts` (for example `billing.lay.ts`), in `.ts`, `.tsx`, `.js`
or `.mjs`. CommonJS works too (`module.exports = defineMap({ ... })`). A file named `lay.ts` that is not a
map (no `defineMap`, no map-shaped default export) is ignored.

With `include` in the config, maps at the project root, and in the folders above an included one, are still
read and checked: `include` narrows what is scanned, not what is tested. A map in any other folder is read
only when `include` or `packInclude` covers it, so keep shared maps at the root. `exclude` still applies to
every map. A link to something outside `include` fails, because the scan has nothing to match it with.

## 3. How a name is matched

`from`, `to` and flow steps are tried in this order:

1. An exact node id, for example `twenty:function:shop-ops/intake-shippo`.
2. A key of this file's `nodes`.
3. A name, key or other name of a node, ignoring case: host, path, `POST /path`, plural object name.
4. A part of a name, key or host, when only one node has it (`Stripe` finds `$STRIPE_WRITE_URL`).

Each passing result says which code line satisfied it. A result that used step 4 also says so, for example
`["Stripe" read as $STRIPE_WRITE_URL, a partial name match]`. Check those: if the thing you meant was not
detected, a part of another name can match instead. Write the full name or an id to rule that out.

- **Several matches** are reported as ambiguous and fail. Write the full id, or add an entry under `nodes`
  with `kind` or `parent` to narrow it.
- **No match** is reported as unknown and fails. For a key under `nodes`, lay also draws a placeholder node,
  so planned parts of the system are visible.

`match` accepts a list (tried in order) and `*` patterns: `match: ['twenty:function:*intake*']`.

## 4. What "connected" means

| You write | Passes when lay found |
| --- | --- |
| `{ from, to }` | any direct link from `from` to `to` |
| `{ from, to, kind: 'http' }` | a direct link of that kind |
| `{ from, to, kind: 'reaches' }` | a route of at most 3 links |
| a flow | every step directly connected to the next |
| a flow with `kinds` | every step connected by one of those kinds (`reaches` allows a route) |

- **Inside counts.** An app includes its functions, screens and endpoints, so a link from any of them is a
  link from the app.
- **Direction matters.** `from: 'api', to: 'postgres'` does not pass on a link from postgres to api.
- **Indirect is not direct.** If a function reaches a table through a helper service, use `reaches`.
- Kinds you will meet: `depends-on`, `connects`, `http`, `webhook`, `triggers`, `reads`, `writes`, `emits`,
  `subscribes`, `navigates`, `renders`, `uses`.

### optional

A missing optional link is listed as skipped. It does not fail the test.

### strict

`strict: true` adds a warning for every detected connection between two nodes the file mentions that no
declaration covers.

### live

`live: true` or `live: { within: '24h', minCount: 3 }` marks a connection that should also carry real traffic.
`live: { window: '24h' }` at the top sets the default `within`. These are checked by the live test
(`lay test --live`, see `docs/LIVE.md`), not by the static one.

## 5. Comment directives

Declare a connection next to the code it is about:

```ts
// @lay writes shipments
export const intakeShippo = defineLogicFunction({ /* ... */ });

async function notify() {
  // @lay http Resend -- order updates
  await send();
}
```

- Form: `@lay <kind> <target>`, optionally `-- note`. Works in `//`, `/* */` and `{/* */}` comments.
- The starting node is whatever owns that place: the function or screen the comment sits above or inside,
  otherwise the app or package.
- `<target>` is a node id or name. Keys from a `nodes` section do not apply.
- Each directive is one assertion, checked like a link with that kind.

## 6. Keep maps out of your build

A map is never imported by your app, `lay-map` is a dev dependency, and `defineMap` only hands back what you
give it. Two things to watch:

- **Routing folders.** Every file under Expo Router's `app/` becomes a screen. Next.js `pages/` and Astro
  `src/pages/` behave the same. lay reports a map there as an error. It applies the same rule to Next.js
  `app/`.
- **Plain `tsc` builds** compile whatever `tsconfig.json` includes. Exclude map files from the build config
  (`"exclude": ["dist", "**/lay.ts", "**/*.lay.ts"]`, with your own output folder in place of `dist`: setting
  `exclude` replaces TypeScript's own skip of it), especially if the build installs with `--omit=dev`.

## 7. lay test

`lay test` runs the map as a test suite. Every link, flow and directive is one assertion.

| Result | When |
| --- | --- |
| pass | the connection was found |
| skip | an `optional` connection was not found |
| fail | missing, unknown or ambiguous name, broken flow, unreadable entry |

The run also fails when:

- there is no map file at all (nothing was tested, so it is not a pass);
- a map declares no checkable connection, or nothing in it passes (also when every link is optional);
- a map file sits in a routing folder, or cannot be parsed.

The exit code is 1 on any failure, so CI stops there. It is 2 when lay could not run the test at all (no such
directory, unreadable `--config`, the map pack disabled).

`lay test` writes nothing into your project.

### lay test --live

`lay test --live` checks the connections you marked `live` against recorded traffic (`docs/LIVE.md`). It does
not fail for a connection that is only missing from the code: the traffic decides that. It exits 1 when:

- a live assertion fails: nothing was seen although the period was fully watched;
- with `--require-observable`, a live assertion is unobservable;
- the map cannot be tested, listed under "map problems":
  - there is no map file and no `@lay` comment;
  - a map declares no connection that can be checked (an empty file, `links: []`);
  - a name is unknown, even if the other links are fine (one misspelled name fails the run);
  - a link, flow or declaration cannot be read, or both ends of a link are the same node;
  - a map file sits in a routing folder;
  - nothing is marked live (`--all` checks every declared link instead);
  - every live assertion is optional and had no traffic;
  - the map check itself crashed (listed as `(map pack)`).

It exits 2 when it could not run: the map pack is disabled in the config, the project could not be scanned, or
an option is wrong.

### In CI

Run it like any other test step, with the `lay` CLI installed where CI can reach it:

```yaml
- run: npm ci
- run: node path/to/lay/dist/cli.js test
```

Do not use `npx lay` unless lay is installed in the project: npm would otherwise fetch whatever package has
that name in the registry. lay reads your code as text, so no build, database or secrets are needed.

## 8. Problems reported

| Issue | Severity | What to do |
| --- | --- | --- |
| `map/missing-link` | error, or info when optional | Build the connection, or correct the map. |
| `map/broken-flow` | error | The message names the first step that is not connected. |
| `map/unknown-node` | error | Fix the name, or build the thing. |
| `map/ambiguous-ref` | warn | Write the full id or narrow it under `nodes`. |
| `map/unparsable` | warn | Write the value in the file as a literal or a local `const`. |
| `map/empty-map` | error | Declare connections that can be checked. |
| `map/in-router-dir` | error | Move the file out of the routing folder. |
| `map/undeclared-link` | warn (strict only) | Declare the connection, or remove it from the code. |

## 9. Limits

- lay only knows what its packs detect. A real connection that no pack can see is reported as missing:
  mark it `optional`, or write a pack for that framework (`docs/PACKS.md`).
- Some detected connections are inferred (heuristic). The result says so.
- Comment directives are read from JavaScript and TypeScript files only.
