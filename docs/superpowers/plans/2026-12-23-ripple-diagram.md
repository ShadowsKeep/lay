# Ripple diagram: implementation plan

Spec: [2026-12-23-ripple-diagram-design.md](../specs/2026-12-23-ripple-diagram-design.md). Executed inline,
test first. Nothing is committed until the owner asks. Sample names only in tests.

## 1. Facts - `src/system/ripple.ts`, `test/ripple-routes.test.ts` (hand-built models)

Keep every existing property and test. Add:

- `subjects(system): SystemNode[]` - functions, plus routes with something to show.
- `Ripple.sameRecord: { object, objectId, uses: Use[] }[]`, `How` gains `'may wake'`.
- `Ripple.setsOff: { fn, how, changes: { object, objectId }[], sends: string[], more: boolean }[]`.
- `Ripple.shows: { to, name }[]`; `Ripple.undetailed: string[]` (object ids read or changed with no detail).
- `WakeRow.kind` gains `'call' | 'sent'`, with `from` on those only.

Tests: a route gets a ripple and counts as "who else"; missing map links are ignored; same-record matching
with no field and with spread data; "may wake"; jobs, handler and woken functions in `setsOff`; callers,
senders, outside services and run-time timers in `wake`; every evidence line kept without detail; path
search finds a route.

## 2. Scene - `ui/src/system/ripple-scene.ts` + test

`rippleScene(model, ripple, open: ReadonlySet<string>): { scene: Scene; actions: Map<string, Action> }`,
`Action = { open: id } | { object: id, group } | { send: id } | { more: key }`. `Line` gains `weak`, `tip`.

Tests: columns and prefixed ids; a record read and written appears twice; empty-column notes; cap and
"+N more"; same-record summary box above 5; weak and dashed lines; route titles keep their end.

## 3. Page - `Canvas.tsx` (`page`, `label` props), `FunctionsPage.tsx`, `ripple-text.ts`, `Detail.tsx`,
`SystemView.tsx`, `system.css`

Diagram outside the 880px column, panel under it, notes outside `<details>`, page keyed by subject,
back button over a trail, routes listed apart from functions, system keys ignored off the system view.

## 4. Check

`npm run typecheck`, `npm test`, `npm run build`, then `lay serve` on a scratch copy of a fixture and on a
scan in a scratch folder, in the browser, at two widths.
