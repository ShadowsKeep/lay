# lay-map

Write down how your system is meant to connect. lay checks it against your code, like an end-to-end test:
every connection you declare must be backed by a connection lay can actually find, or it is reported.

## Install

`lay-map` is not on npm yet, so install it from a lay checkout:

```sh
npm i -D /path/to/lay/packages/lay-map
```

It is a dev dependency. It has no dependencies and does nothing at run time.

## Write a map

Put a `lay.ts` at the root of your project:

```ts
import { defineMap } from 'lay-map';

export default defineMap({
  name: 'shop',
  links: [
    { from: 'api', to: 'postgres', kind: 'depends-on' },
    { from: 'intake-shippo', to: 'Shippo', kind: 'http' },
    { from: 'intake-shippo', to: 'shipments', kind: 'writes', note: 'one row per label' },
    { from: 'api', to: 'Stripe', optional: true },
  ],
  flows: [{ name: 'label', steps: ['Shippo', 'POST /webhooks/shippo', 'intake-shippo', 'shipments'] }],
});
```

Names such as `api`, `Shippo` or `shipments` are the names lay detected: services, functions, endpoints,
data objects, external services. Then run `lay test`.

You can also name a connection right where it happens:

```ts
// @lay writes shipments
export const intakeShippo = async () => { /* ... */ };
```

## Where to put map files

Any file named `lay.ts` or `something.lay.ts` (also `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`),
anywhere in the project.

**Never put one inside a routing folder.** Expo Router turns every file under `app/` into a screen, so a
map there ships in your app. The same applies to Next.js `pages/` and Astro `src/pages/`. lay reports this
as an error (also for Next.js `app/`, to keep one rule).

## Why your build ignores them

- Your app never imports a map file, so a bundler never reaches it.
- `lay-map` is a dev dependency.
- `defineMap` returns its argument, and only the capture preload is listed in the package's `sideEffects`, so
  even an accidental import is removed by tree-shaking.

One exception: a plain `tsc` build compiles every file its `tsconfig.json` includes. If yours includes map
files, exclude them (`"exclude": ["dist", "**/lay.ts", "**/*.lay.ts"]`, with your own output folder in place of
`dist`); otherwise they appear in the output, and a build installed with `--omit=dev` fails to find `lay-map`.

## Values must be written in the file

lay reads the map as text and never runs it. Use literals, or `const`s declared in the same file. Imported
values, function calls and environment variables are reported as unreadable and count as failures. So does
changing a value after writing it (`links.push(...)`): write the whole list where it is declared.

## Fields

| Field | Meaning |
| --- | --- |
| `name` | Name of this map. |
| `nodes` | Short names: `{ kind?, name?, match?, parent? }`. `match` takes an id, a name or a `*` pattern. |
| `links` | `{ from, to, kind?, note?, optional?, live? }` |
| `flows` | `{ name, steps, kinds?, live? }`, every step connected to the next. |
| `live` | `{ window }`, default for live expectations: `15m`, `1h`, `24h` or `7d`. |
| `strict` | Also warn about connections between mapped nodes that the map does not declare. |

`live: true` or `live: { within: '24h', minCount: 3 }` on a link also expects real traffic. The optional
helpers that record it (`lay-map/register`, `lay-map/web`, `lay-map/vite`) are separate from the map and
described in `runtime/`.

The full guide is `docs/USER-MAP.md` in the lay repository.
