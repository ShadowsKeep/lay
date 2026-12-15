# Ripple Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For any function, show what it reads, writes and sends at field level, who else uses those fields and what for, without opening the code; plus a cron list and an object field table from the same facts.

**Architecture:** The Twenty pack records per-site detail (operation, fields, filter fields, static values, nearest comment) as a `detail` link attribute and credits effects to the function through the helpers it calls (pack-local, parser-only call following). A pure module `src/system/ripple.ts` joins those facts across functions (wake rules, selectors, readers, writers); the UI renders it as three new full-width screens.

**Tech Stack:** TypeScript 6.0.3 compiler API (parser only), Preact 10 + Vite 8, Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-15-ripple-page-design.md`

## Global Constraints

- Node 26.12.1, Windows 11 and CI on 3 OSes: POSIX paths in all model data, deterministic (sorted) output.
- No new dependencies. Parser-only AST (`ctx.ast`), never a `ts.Program` in a pack.
- `SYSTEM_VERSION` stays `1`; only additive attributes. An old saved scan must still open.
- Tests and fixtures use generic sample names only (`acme-billing`, `invoice`). Nothing from the owner's own projects, in any file.
- Never write inside the owner's other projects (only this repo is written). Real-project checks are read-only, with `--out` in a temporary folder outside them.
- No commit steps in this plan: the owner commits when they ask. Before any commit run the denylist grep (see the owner's notes) and no co-author or "generated with" lines.
- Honesty rules from the spec: no invented purpose, no invented value, "not followed" is named, never guessed.

## Review Focus

Failure modes the spec implies; each has a test in the task named after it.

1. Helpers that call each other in a loop (A calls B calls A): must end, and credit each site once. (Task 3)
2. A call through a parameter or callback: named in `notFollowed`, never guessed. (Task 3)
3. Written data with a spread or a computed key: the field list says some fields are decided at run time. (Task 2)
4. A write with no comment nearby: "no comment in code", never an invented purpose. (Task 2, Task 5)
5. A function woken by its own write: shown as waking itself, not hidden. (Task 4)

## File Structure

| File | Responsibility |
|---|---|
| `src/system/crons.ts` (new) | `describeCron`, `cronRows` (pure) |
| `src/system/access-detail.ts` (new) | `AccessDetail` type, `encodeDetail`, `detailOf`, `DETAIL_ATTR` (shared by pack and UI) |
| `src/system/runtime/store.ts` | `mergeAttrs` unions `detail` |
| `src/system/packs/twenty/data.ts` | `Access` gains op, fields, where, set, dynamic, why |
| `src/system/packs/twenty/reach.ts` (new) | follow calls from a function's files through repo helpers |
| `src/system/packs/twenty/index.ts` | emit `detail`, credit helpers' effects to the function, `notFollowed`, credit outbound calls in `finalize` |
| `src/system/ripple.ts` (new) | `rippleFor`, `findFunctions`, `objectTable` (pure, shared with UI) |
| `ui/src/system/ViewSwitch.tsx`, `CronPage.tsx`, `FunctionsPage.tsx`, `ObjectTablePage.tsx`, `ripple-text.ts` (new) | the three screens and their wording |
| `ui/src/system/SystemView.tsx` | mounts the switch and pages |
| `test/fixtures/system-ripple/**` (new) | the sample workspace for Tasks 2 to 5 |
| `docs/PACKS.md` | document the `detail` attribute for pack authors |

---

### Task 1: Cron list

**Files:**
- Create: `src/system/crons.ts`, `test/crons.test.ts`, `ui/src/system/ViewSwitch.tsx`, `ui/src/system/CronPage.tsx`
- Modify: `ui/src/system/SystemView.tsx`

**Interfaces:**
- Produces:
  - `describeCron(expr: string): string`
  - `interface CronRow { functionId: string; name: string; app: string | undefined; schedule: string; words: string; reads: string[]; writes: string[]; site?: Evidence }`
  - `cronRows(system: SystemModel): CronRow[]` (sorted by app, name, schedule)
  - `type PageView = 'system' | 'functions' | 'crons'` exported from `ViewSwitch.tsx`

- [ ] **Step 1: Write the failing tests** in `test/crons.test.ts`

```ts
const CASES: Array<[string, string]> = [
  ['* * * * *', 'every minute'],
  ['*/5 * * * *', 'every 5 minutes'],
  ['11-59/15 * * * *', 'every 15 minutes, starting at minute 11'],
  ['30 * * * *', 'every hour at minute 30'],
  ['0 3 * * *', 'every day at 03:00'],
  ['0 9 * * 1-5', 'at 09:00, Monday to Friday'],
  ['0 0 * * 0', 'at 00:00, Sunday'],
  ['0 10 1 * *', 'at 10:00 on day 1 of every month'],
  ['5 4 * * 1,3', 'at 04:05, Monday, Wednesday'],
  ['0 0 1 1 *', '0 0 1 1 *'], // not recognised: raw text, never a guess
  ['not a cron', 'not a cron'],
];
it.each(CASES)('describes %s', (expr, words) => expect(describeCron(expr)).toBe(words));
```

Plus two `cronRows` tests. (a) On `runPackOnFixture(test/fixtures/system-twenty/workspace, [twenty])`: the `nightly-sweep` row `toMatchObject({ functionId: 'twenty:function:acme-shipping/nightly-sweep', schedule: '0 3 * * *', words: 'every day at 03:00', reads: ['person'], writes: ['task'] })`; its `app` equals the `name` of node `twenty:app:acme-shipping`; its `site` is `{ file: 'apps/shipping/src/logic-functions/nightly-sweep.ts', line: 16 }`; the `sync` row has `schedule: '*/5 * * * *'`; rows are sorted by `compareStrings` on `app/name/schedule`. (b) On a hand-built `SystemModel` with one scheduler node, one function and a `triggers` link whose `attrs.schedule` is `['0 9 * * 1-5', '0 3 * * *']`: two rows, one per schedule.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/crons.test.ts`
Expected: FAIL, cannot resolve `../src/system/crons.js`.

- [ ] **Step 3: Implement `src/system/crons.ts`**

`describeCron` handles only the five-field patterns in the table above (minute field `*`, `*/n`, `a-b/n`, `a`, or `a,b`-free; hour `*` or number; day-of-month `*` or number; month `*`; day-of-week `*`, number, range or list with names Sunday..Saturday, 0 and 7 both Sunday) and returns the input unchanged for anything else. `cronRows`: every `triggers` link whose `from` node has `kind === 'scheduler'` and whose `attrs.schedule` is a string or string array, one row per schedule; `app` is the name of the function node's `parent` when that node has kind `app`; `reads` / `writes` are the sorted unique `name`s of object-kind targets of the function's `reads` / `writes` links; `site` is the first evidence of the trigger link.

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run test/crons.test.ts`
Expected: PASS.

- [ ] **Step 5: Build the screen.** `ViewSwitch.tsx`: three buttons (System, Functions, Crons) styled with the existing `.sv-tab` classes. `CronPage.tsx`: a table with columns when (`words`, with `schedule` as a tooltip and small mono text), function, app, reads, writes; a row click calls an optional `onOpenFunction(functionId)` prop (rows stay plain text until Task 5 passes it). `SystemView.tsx`: a `view: PageView` state under `LiveToolbar`; when `view === 'crons'` render `CronPage` in place of the canvas and side panel; `'functions'` shows a "coming next" empty state until Task 5. Read `ui/src/system/system.css` for tokens and add styles there.

- [ ] **Step 6: Verify**

Run: `npm run typecheck`
Expected: no errors.

---

### Task 2: Field-level detail on reads and writes

**Files:**
- Create: `src/system/access-detail.ts`, `test/system-ripple-access.test.ts`, the fixture `test/fixtures/system-ripple/` (below)
- Modify: `src/system/packs/twenty/data.ts`, `src/system/packs/twenty/index.ts`, `src/system/runtime/store.ts`

**Interfaces:**
- Produces (`src/system/access-detail.ts`):
  - `type AccessOp = 'find' | 'create' | 'update' | 'upsert' | 'delete'`
  - `interface AccessDetail { file: string; line: number; op?: AccessOp; fields?: string[]; where?: string[]; set?: Record<string, string>; dynamic?: true; why?: string; via?: string[] }`
  - `const DETAIL_ATTR = 'detail'`
  - `encodeDetail(d: AccessDetail): string` (JSON, fixed key order, sorted arrays)
  - `detailOf(attrs: Record<string, AttrValue> | undefined): AccessDetail[]` (parses `attrs.detail`, skips entries that do not parse, sorted by file then line)
- `Access` in `data.ts` gains `detail?: Omit<AccessDetail, 'file' | 'line' | 'via'>`.
- `mergeAttrs` (store.ts) unions and sorts the `detail` key like it does `host`.

**The fixture** (`test/fixtures/system-ripple/`; write every file; code is never run, only parsed):

- `package.json`: `{ "name": "ripple-sample", "private": true, "workspaces": ["apps/*"] }`
- `apps/billing/package.json`: name `acme-billing`, dependencies `twenty-sdk` and `twenty-client-sdk` (both `2.0.0`)
- `apps/billing/src/objects/invoice.ts`: `defineObject` with `nameSingular: 'invoice'`, `namePlural: 'invoices'`, a literal `universalIdentifier`, one field `status`
- `src/logic-functions/settle-invoice.ts`: trigger `databaseEventTriggerSettings: { eventName: 'invoice.created' }`. Handler takes a parameter `notify`, comment `// Only invoices that are still open can be settled.` above `client.query({ invoices: { __args: { filter: { status: { eq: 'OPEN' } } }, edges: { node: { id: true, status: true, amountDue: true } } } })`, then calls `markPaid(client, id)` (from `src/utils/mark-paid`), `sendReceipt(id)` (from `src/utils/send-receipt`) and `await notify(id)`.
- `src/utils/mark-paid.ts`: `export async function markPaid(client, id)` with comment `// Payment cleared, so the reminders can stop.` above `client.mutation({ updateInvoice: { __args: { id, data: { status: 'PAID', paidAt: stamp() } }, id: true } })`, then `await finish(client, id)`; `async function finish(client, id)` calls `markPaid(client, id)` (a deliberate loop, never run). `src/utils/stamp.ts`: `export const stamp = () => new Date().toISOString();`
- `src/utils/send-receipt.ts`: `export async function sendReceipt(id: string)` doing `await fetch('https://mail.example.com/send', { method: 'POST', body: id });`
- `src/logic-functions/chase-overdue.ts`: `cronTriggerSettings: { pattern: '0 9 * * 1-5' }`; `client.query({ invoices: { __args: { filter: { status: { eq: 'OPEN' }, dueDate: { lt: 'today' } } }, edges: { node: { id: true, dueDate: true } } } })`; comment `// Remind the customer once per overdue invoice.` above `client.mutation({ updateInvoice: { __args: { id: 'x', data: { reminderSentAt: new Date().toISOString() } }, id: true } })`.
- `src/logic-functions/on-status-change.ts`: `databaseEventTriggerSettings: { eventName: 'invoice.updated', updatedFields: ['status'] }`; handler queries `invoices` selecting `id` and `status`.
- `src/logic-functions/audit-all.ts`: `{ eventName: 'invoice.updated' }`; handler body empty.
- `src/logic-functions/stamp-updated.ts`: `{ eventName: 'invoice.updated' }`; handler `client.mutation({ updateInvoice: { __args: { id: 'x', data: { updatedNote: 'seen' } }, id: true } })`.
- `src/logic-functions/bulk-import.ts`: no trigger. Handler: `client.mutation({ createInvoice: { __args: { data: { ...row, [column]: 1, number: 'A-1' } }, id: true } })` (no comment above) and `await createTwentyRecord('invoices', { number: 'A-2', status: 'OPEN' })` imported from `src/utils/records` (`export const createTwentyRecord = async (object: string, data: unknown) => ({ object, data });`).
- `src/logic-functions/archive-old.ts`: no trigger. A doc comment `/** Archive paid invoices after a year. Runs from the admin panel. */` above `const handler`, whose body is `client.mutation({ deleteInvoice: { __args: { id: 'x' }, id: true } })`.
- `src/logic-functions/deep-call.ts` (used in Task 3): trigger `invoice.created`; handler calls `step1(client)` from `src/utils/deep`. `src/utils/deep.ts`: `step1` .. `step9` each `export const stepN = async (c) => step(N+1)(c)` written as a direct call `stepN+1(c)`, and `step10` doing `c.mutation({ createInvoice: { __args: { data: { number: 'deep' } }, id: true } })`.

- [ ] **Step 1: Write the failing tests** in `test/system-ripple-access.test.ts`. Setup: `system = await runPackOnFixture(ROOT, [twenty])` in `beforeAll`; `FN = (n) => 'twenty:function:acme-billing/' + n`; `link = (kind, fn) => system.links.find((l) => l.id === \`${kind}|${FN(fn)}|twenty:object:invoice\`)`; `lineOf(file, needle)` reads the fixture file and returns the 1-based line of the first line containing `needle`. Assertions (all through `detailOf(link(...)?.attrs)`):

```ts
it('lists the fields a query selects and filters on', () => {
  expect(detailOf(link('reads', 'chase-overdue')!.attrs)).toEqual([
    { file: 'apps/billing/src/logic-functions/chase-overdue.ts', line: lineOf(CHASE, 'invoices: {'), op: 'find', fields: ['dueDate', 'id'], where: ['dueDate', 'status'] },
  ]);
});
it('lists written fields and static values, and the comment above', () => {
  const [d] = detailOf(link('writes', 'chase-overdue')!.attrs);
  expect(d).toMatchObject({ op: 'update', fields: ['reminderSentAt'], why: 'Remind the customer once per overdue invoice.' });
  expect(d.set).toBeUndefined(); // the value is decided at run time
});
it('maps the mutation name to an operation', () => {
  expect(detailOf(link('writes', 'archive-old')!.attrs)[0].op).toBe('delete');
  expect(detailOf(link('writes', 'archive-old')!.attrs)[0].fields).toBeUndefined(); // the call names no fields
  expect(detailOf(link('writes', 'stamp-updated')!.attrs)[0]).toMatchObject({ op: 'update', fields: ['updatedNote'], set: { updatedNote: 'seen' } });
});
it('marks spread and computed keys, and does not invent a comment', () => { // Review Focus 3, 4
  const entries = detailOf(link('writes', 'bulk-import')!.attrs);
  const genql = entries.find((e) => e.op === 'create' && e.dynamic)!;
  expect(genql).toMatchObject({ fields: ['number'], set: { number: 'A-1' }, dynamic: true });
  expect(genql.why).toBeUndefined();
});
it('reads fields from a record helper call', () => {
  const entries = detailOf(link('writes', 'bulk-import')!.attrs);
  expect(entries.find((e) => !e.dynamic)).toMatchObject({ op: 'create', fields: ['number', 'status'], set: { number: 'A-2', status: 'OPEN' } });
});
it('falls back to the first sentence of the enclosing doc comment', () => {
  expect(detailOf(link('writes', 'archive-old')!.attrs)[0].why).toBe('Archive paid invoices after a year.');
});
it('merges detail across sites as a sorted union', () => {
  expect(mergeAttrs({ detail: ['b'] }, { detail: ['a', 'b'] })).toEqual({ detail: ['a', 'b'] });
});
it('round-trips', () => {
  const d = { file: 'a.ts', line: 3, op: 'update' as const, fields: ['x', 'y'], why: 'w' };
  expect(detailOf({ detail: [encodeDetail(d)] })).toEqual([d]);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/system-ripple-access.test.ts`
Expected: FAIL, cannot resolve `../src/system/access-detail.js`.

- [ ] **Step 3: Implement `access-detail.ts` and the `mergeAttrs` union**, then re-run: the round-trip and merge tests PASS, the rest still FAIL.

- [ ] **Step 4: Extend `DataScanner` (`data.ts`).** In `selection()`: for a query, `fields` = keys of the selection object (descending through `edges` then `node`; `__args` excluded), `where` = top-level keys of `__args.filter` plus keys inside one level of `and` / `or` arrays; for a mutation, `op` from the key prefix (`create` to create, `update`/`restore`/`merge` to update, `upsert` to upsert, `delete`/`destroy` to delete), `fields` = keys of `__args.data`, `set` = those whose value is a string, number, boolean or `null` literal (strings stored without quotes, at most 40 characters), `dynamic: true` if `__args.data` has a spread or a computed key (those keys add no field). Queries have `op: 'find'`. For record helpers: op from `recordVerb`'s verb (read verbs to find, `create`/`insert`/`add` to create, `update`/`patch`/`restore` to update, `upsert`, `delete`/`destroy`/`remove` to delete); the first object-literal argument after the object name gives `fields` and `set` for writes, `where` for reads. Pass-through wrappers and REST paths and GraphQL documents set only `op` (REST: method). `why`: the last leading comment of the statement that contains the call (strip `//`, `/** */` and leading `*`, collapse whitespace, at most 160 characters), else the trailing comment on the statement's last line, else the first sentence of the doc comment of the enclosing function or variable declaration; otherwise `undefined`. Use `ts.getLeadingCommentRanges` / `getTrailingCommentRanges` on `sf.text`.

- [ ] **Step 5: Emit it (`index.ts`, `dataAccess`).** Pass `attrs: { detail: [encodeDetail({ file, line, ...a.detail })] }` to the existing `linkFromSite` call (drop undefined keys).

- [ ] **Step 6: Run to verify pass, then the existing Twenty tests**

Run: `npx vitest run test/system-ripple-access.test.ts test/system-twenty.test.ts test/system-runtime.test.ts`
Expected: PASS. If `system-twenty.test.ts` asserts exact link attrs that now include `detail`, update those expectations (they are the same facts plus detail) and say so in the report.

---

### Task 3: Credit effects through helpers

**Files:**
- Create: `src/system/packs/twenty/reach.ts`, `test/system-ripple-reach.test.ts`
- Modify: `src/system/packs/twenty/index.ts`

**Interfaces:**
- Consumes: `Resolver` (`resolve.ts`: `imports(sf)`, `module(fromRel, spec)`), `DataScanner.scan(rel)` facts, `AccessDetail.via`.
- Produces (`reach.ts`):
  - `interface Reached { rel: string; startLine: number; endLine: number; via: string[] }` (1-based lines; `via` is the chain of declaration names from the function; empty for the function's own files)
  - `interface NotFollowed { name: string; site: Evidence; reason: 'callback' | 'missing' | 'depth' }`
  - `reach(ctx: PackContext, resolver: Resolver, roots: string[]): { reached: Reached[]; notFollowed: NotFollowed[] }`
  - `const MAX_DEPTH = 8`

- [ ] **Step 1: Write the failing tests** in `test/system-ripple-reach.test.ts` (fixture from Task 2; `runPackOnFixture(ROOT, [http, twenty])`):

```ts
it("credits a helper's write to the function that calls it", () => {
  const l = system.links.find((x) => x.id === `writes|${FN('settle-invoice')}|twenty:object:invoice`)!;
  expect(l.confidence).toBe('inferred');
  expect(detailOf(l.attrs)).toContainEqual(expect.objectContaining({
    file: 'apps/billing/src/utils/mark-paid.ts', op: 'update', fields: ['paidAt', 'status'], set: { status: 'PAID' },
    why: 'Payment cleared, so the reminders can stop.', via: ['markPaid'],
  }));
});
it("keeps the function's own accesses without a via", () => {
  expect(detailOf(system.links.find((x) => x.id === `reads|${FN('settle-invoice')}|twenty:object:invoice`)!.attrs)[0].via).toBeUndefined();
});
it('ends on a loop and credits the site once', () => { // Review Focus 1
  const lines = detailOf(system.links.find((x) => x.id === `writes|${FN('settle-invoice')}|twenty:object:invoice`)!.attrs).filter((d) => d.file.endsWith('mark-paid.ts'));
  expect(lines).toHaveLength(1);
});
it('names a call it cannot follow instead of guessing', () => { // Review Focus 2
  expect(system.nodes.find((n) => n.id === FN('settle-invoice'))!.attrs!.notFollowed).toEqual(['notify']);
});
it('stops at the depth cap and says so', () => {
  expect(system.links.find((x) => x.id === `writes|${FN('deep-call')}|twenty:object:invoice`)).toBeUndefined();
  expect(system.nodes.find((n) => n.id === FN('deep-call'))!.attrs!.notFollowed).toEqual(['step9']);
});
it('credits an outbound call made inside a helper', () => {
  const l = system.links.find((x) => x.kind === 'http' && x.from === FN('settle-invoice'))!;
  expect(l.confidence).toBe('inferred');
  expect(l.attrs).toMatchObject({ through: ['sendReceipt'] }); // `via` is already the http pack's library name
  expect(system.nodes.find((n) => n.id === l.to)!.attrs).toMatchObject({ host: 'mail.example.com' });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/system-ripple-reach.test.ts`
Expected: FAIL (no `inferred` writes link for `settle-invoice`).

- [ ] **Step 3: Implement `reach()`.** Roots are whole files (`fn.rel`, plus `fn.handlerRel` when set) with `via: []`. Within a reached region walk the AST for call expressions: an identifier callee resolves, in this order, to a declaration in the same file (function declaration, or `const x = <arrow or function expression>`), or to an import whose `Resolver.module` is a repo file where an exported declaration of that name exists; a `ns.fn()` callee resolves the same way for namespace imports. Follow one declaration at a time (its line range), `via` extended by the declaration name, each `file#name` once, depth counted in declarations along the chain, cap `MAX_DEPTH`. A callee that is a parameter of the code being read records `callback`; a parameter call inside a followed helper is judged at each call site instead (an inline function, or a name that can be found and is followed, handed to it is covered; anything else records `callback` with the helper's parameter name); the two callbacks of `new Promise((resolve, reject) => ...)` are ignored; a repo import whose declaration is not found records `missing`; a follow refused by the cap records `depth` with the callee's name (the name of the call that would have been the ninth declaration). Calls into bare packages and calls through objects are neither followed nor recorded.

- [ ] **Step 4: Wire it (`index.ts`).** Remember `{ id, fn }` for each function in `functions()`. At the end of `dataAccess()`: for each function run `reach` (memoise `scanner.scan` per file, scanning reached files that the loop skipped); for every access whose site lies in a reached region with `file !== fn.rel`, `emit.link({ kind: writes|reads, from: functionId, to: objectId(object), evidence: [site], confidence: 'inferred', attrs: { detail: [encodeDetail({ file, line, ...a.detail, via }) ] } })`; omit `via` when empty and use `confidence: 'declared'` for the separate handler file (it is the function's own code), `'inferred'` for helpers; set `attrs.notFollowed` (sorted unique names) on the function node when any. In `finalize` (which runs after owner resolution): for every `http` link in `system.links` whose evidence site lies in a reached region of function F (keep the reached regions in the `states` map next to the routes) and whose `from` is not F, emit the same link from F with `confidence: 'inferred'` (`'declared'` for the separate handler file) and the original attrs plus `through: [helper names]` (not `via`: the http pack already uses that key for the library name).

- [ ] **Step 5: Run to verify pass, then the neighbours**

Run: `npx vitest run test/system-ripple-reach.test.ts test/system-ripple-access.test.ts test/system-twenty.test.ts test/system-integration.test.ts`
Expected: PASS.

---

### Task 4: Ripple facts

**Files:**
- Create: `src/system/ripple.ts`, `test/ripple.test.ts`

**Interfaces:**
- Consumes: `detailOf`, `describeCron`, the system model.
- Produces:
  - `type How = 'wakes' | 'selects' | 'reads' | 'writes'` (fixed order in that sequence)
  - `interface Use { fn: string; how: How[] }` (`fn` is a function node id; sorted by `fn`)
  - `interface ChangeRow { object: string; objectId: string; field?: string; ops: AccessOp[]; values: string[]; valueUnknown: boolean; why: string[]; via: string[][]; sites: Site[]; others: Use[] }` (`type Site = Pick<Evidence, 'file' | 'line'>`: the detail records only file and line)
  - `interface RelyRow { object: string; objectId: string; field?: string; setBy: string[]; sites: Site[] }`
  - `interface SendRow { to: string; name: string; method?: string; via: string[]; site?: Site }` (`via` is read from the link's `attrs.through`)
  - `interface WakeRow { kind: 'event' | 'cron' | 'route' | 'install'; text: string; words?: string; onlyFields?: string[] }`
  - `interface Ripple { fn: SystemNode; app?: SystemNode; hasDetail: boolean; wake: WakeRow[]; changes: ChangeRow[]; sends: SendRow[]; relies: RelyRow[]; moreFields: Array<{ object: string; objectId: string; sites: Site[] }>; notFollowed: string[] }` (`moreFields`: writes whose field list is incomplete, for the "more fields decided at run time" line the spec requires)
  - `rippleFor(system: SystemModel, functionId: string): Ripple | undefined`
  - `findFunctions(system: SystemModel, query: string, limit?: number): SystemNode[]` (default limit 20; function name starts with the query, then contains it, then an app, object or field name matches; ties by name)

- [ ] **Step 1: Write the failing tests** in `test/ripple.test.ts` (fixture run with `[http, twenty]`). Wake rule used below: a write wakes a database-event trigger on the same object when the event suffix matches the operation (`created` for create or upsert, `updated` for update or upsert, `deleted` for delete); for update, a trigger with `updatedFields` wakes only when the field is listed.

```ts
const r = rippleFor(system, FN('settle-invoice'))!;
it('names the function, app and wake-up', () => {
  expect(r.fn.name).toBe('settle-invoice');
  expect(r.app?.name).toBe('acme-billing');
  expect(r.wake).toEqual([{ kind: 'event', text: 'invoice.created' }]);
  expect(rippleFor(system, FN('chase-overdue'))!.wake).toEqual([{ kind: 'cron', text: '0 9 * * 1-5', words: 'at 09:00, Monday to Friday' }]);
  expect(rippleFor(system, FN('on-status-change'))!.wake).toEqual([{ kind: 'event', text: 'invoice.updated', onlyFields: ['status'] }]);
});
it('shows a written field with its purpose and who else uses it', () => {
  const status = r.changes.find((c) => c.field === 'status')!;
  expect(status).toMatchObject({ object: 'invoice', ops: ['update'], values: ['PAID'], valueUnknown: false, why: ['Payment cleared, so the reminders can stop.'], via: [['markPaid']] });
  expect(status.others).toEqual([
    { fn: FN('audit-all'), how: ['wakes'] },
    { fn: FN('bulk-import'), how: ['writes'] },
    { fn: FN('chase-overdue'), how: ['selects'] },
    { fn: FN('on-status-change'), how: ['wakes', 'reads'] },
    { fn: FN('stamp-updated'), how: ['wakes'] },
  ]);
});
it('says a value is decided at run time', () => {
  const paid = r.changes.find((c) => c.field === 'paidAt')!;
  expect(paid).toMatchObject({ values: [], valueUnknown: true });
  expect(paid.others).toEqual([{ fn: FN('audit-all'), how: ['wakes'] }, { fn: FN('stamp-updated'), how: ['wakes'] }]);
});
it('shows a function that wakes itself', () => { // Review Focus 5
  const own = rippleFor(system, FN('stamp-updated'))!.changes[0];
  expect(own.others).toContainEqual({ fn: FN('stamp-updated'), how: ['wakes'] });
});
it('lists what it sends out, through helpers', () => {
  expect(r.sends).toEqual([expect.objectContaining({ name: 'mail.example.com', via: ['sendReceipt'] })]);
});
it('lists what it relies on and who sets it', () => {
  expect(r.relies.find((x) => x.field === 'amountDue')).toMatchObject({ setBy: [] });
  expect(r.relies.find((x) => x.field === 'status')).toMatchObject({ setBy: [FN('bulk-import')] });
  expect(r.notFollowed).toEqual(['notify']);
});
it('lists a write that names no field at object level', () => {
  expect(rippleFor(system, FN('archive-old'))!.changes).toEqual([expect.objectContaining({ object: 'invoice', field: undefined, ops: ['delete'], why: ['Archive paid invoices after a year.'], others: [] })]);
});
it('opens an old scan that has no detail', () => {
  const old = withoutDetail(system); // same model with every `detail` attr removed
  const rr = rippleFor(old, FN('settle-invoice'))!;
  expect(rr.hasDetail).toBe(false);
  expect(rr.changes.every((c) => c.field === undefined)).toBe(true);
});
it('finds functions by name, object or field', () => {
  expect(findFunctions(system, 'chase').map((n) => n.name)).toEqual(['chase-overdue']);
  expect(findFunctions(system, 'reminderSentAt').map((n) => n.name)).toEqual(['chase-overdue']);
  // name first, then functions that touch an object or field of that name, each group by name
  expect(findFunctions(system, 'invoice').map((n) => n.name)).toEqual(['settle-invoice', 'archive-old', 'bulk-import', 'chase-overdue', 'on-status-change', 'stamp-updated']);
  expect(findFunctions(system, 'zzz')).toEqual([]);
});
```

`withoutDetail` is a local test helper that maps the model's links, dropping `attrs.detail`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/ripple.test.ts`
Expected: FAIL, cannot resolve `../src/system/ripple.js`.

- [ ] **Step 3: Implement `ripple.ts`.** Build once per call an index of every function's `reads` / `writes` links (kind `reads` / `writes`, `from` a node of kind `function`, `to` an object) parsed with `detailOf`, and of every `triggers` link from an object to a function (`attrs.event`, `attrs.updatedFields`). Rows merge by (object, field); a link with no `detail` yields one object-level row (`field` undefined, no ops). `others` for a written field: every other function that reads (`fields`), selects (`where`), also writes it, or is woken by the write (rule above; a function may be woken by its own write, `self` stays in the list for `wakes` only). `how` uses the fixed order. `sends`: `http` links from the function to nodes of kind `external` or `endpoint`, `via` from `attrs.through`. `wake`: `triggers` links into the function (object to event rows with the `updatedFields` as `onlyFields`; scheduler to cron rows, `words` from `describeCron`; app to install rows; `webhook` links from an endpoint to route rows with the endpoint's name). `hasDetail`: any reads or writes link anywhere carries `detail`. `relies`: one row per field in the union of `fields` and `where` of the function's reads (object-level row when none), `setBy` = other functions that write that field. `findFunctions` matches a query (case-insensitive) in the function's name, its app's name, or the name of an object or field it reads or writes.

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run test/ripple.test.ts`
Expected: PASS.

---

### Task 5: Functions page and object table

**Files:**
- Create: `ui/src/system/ripple-text.ts`, `ui/src/system/ripple-text.test.ts`, `ui/src/system/FunctionsPage.tsx`, `ui/src/system/ObjectTablePage.tsx`
- Modify: `src/system/ripple.ts` (add `objectTable`), `test/ripple.test.ts`, `ui/src/system/SystemView.tsx`, `ui/src/system/CronPage.tsx`, `ui/src/system/system.css`

**Interfaces:**
- Consumes: Task 4's `Ripple`, `ChangeRow`, `findFunctions`.
- Produces:
  - `interface ObjectTable { object: SystemNode; fields: Array<{ field: string; writes: string[]; reads: string[]; selects: string[]; wakes: string[] }>; unnamed: { reads: string[]; writes: string[] } }` and `objectTable(system: SystemModel, objectId: string): ObjectTable | undefined` in `ripple.ts` (function ids sorted; `fields` sorted by name; `wakes` = update triggers whose `updatedFields` list the field, plus update triggers with no `updatedFields`)
  - `ripple-text.ts`: `valueText(c: { ops: AccessOp[]; values: string[]; valueUnknown: boolean }): string`, `whyText(why: string[]): string`, `opText(c: { ops: AccessOp[]; via: string[][] }): string`, `howText(how: How[]): string`

- [ ] **Step 1: Write the failing tests.** In `test/ripple.test.ts`:

```ts
it('builds the field table of an object', () => {
  const t = objectTable(system, 'twenty:object:invoice')!;
  const status = t.fields.find((f) => f.field === 'status')!;
  expect(status.writes).toEqual([FN('bulk-import'), FN('settle-invoice')]);
  expect(status.reads).toEqual([FN('on-status-change'), FN('settle-invoice')]);
  expect(status.selects).toEqual([FN('chase-overdue'), FN('settle-invoice')]);
  expect(status.wakes).toEqual([FN('audit-all'), FN('on-status-change'), FN('stamp-updated')]);
  expect(t.unnamed.writes).toEqual([FN('archive-old')]);
});
```

In `ui/src/system/ripple-text.test.ts`:

```ts
it('words a value', () => {
  expect(valueText({ ops: ['update'], values: ['PAID'], valueUnknown: false })).toBe("'PAID'");
  expect(valueText({ ops: ['update'], values: [], valueUnknown: true })).toBe('decided at run time');
  expect(valueText({ ops: ['delete'], values: [], valueUnknown: false })).toBe('record removed');
});
it('never invents a purpose', () => { // Review Focus 4
  expect(whyText([])).toBe('no comment in code');
  expect(whyText(['Stop the reminders.'])).toBe('Stop the reminders.');
});
it('words the operation and the helper it went through', () => {
  expect(opText({ ops: ['update'], via: [['markPaid']] })).toBe('update (through markPaid)');
  expect(opText({ ops: ['create'], via: [[]] })).toBe('create');
  expect(opText({ ops: [], via: [[]] })).toBe('writes');
});
it('words a relation', () => expect(howText(['wakes', 'reads'])).toBe('wakes, reads'));
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/ripple.test.ts ui/src/system/ripple-text.test.ts`
Expected: FAIL (`objectTable` and `ripple-text` missing).

- [ ] **Step 3: Implement `objectTable` and `ripple-text.ts`**, run the same command: PASS.

- [ ] **Step 4: Build the screens.** `FunctionsPage.tsx`: a search box (autofocus, `/` focuses it from anywhere in the view) with the `findFunctions` results as a list (name, app, wake text); choosing one shows the ripple page in the layout drawn in the spec (three sections; each change row: field in mono, operation text, value text, `for:` line, then the `others` lines with `howText` and the other function's name as a link that opens its page; the row's site is a jump-to-code link using the existing `actions` prop used by `NodeDetailPanel`; an object name opens the object table). When `!hasDetail` show one note: "This scan has no field details. Re-scan to see them." and the object-level rows. `notFollowed` renders as "not followed: a, b (decided at run time)". `ObjectTablePage.tsx`: the table from `objectTable` (columns: field, written by, read by, selected on by, wakes), then the "touched without naming fields" lists. `SystemView.tsx`: `view === 'functions'` renders `FunctionsPage`; the Crons page's `onOpenFunction` now opens that function's page; an object's detail panel gets a link "Fields of this object" that opens its table. Add styles to `system.css` using its existing tokens.

- [ ] **Step 5: Verify**

Run: `npm run typecheck`
Expected: no errors.

---

### Task 6: Document, verify, rebuild

**Files:**
- Modify: `docs/PACKS.md`
- No tests created.

- [ ] **Step 1: Document the `detail` attribute** in `docs/PACKS.md`: one short section for pack authors (key `detail`, the `AccessDetail` fields, that links merge it as a sorted union, and that other packs may emit it on `reads` / `writes` links to appear on the ripple page).

- [ ] **Step 2: Run the whole suite**

Run: `npm run typecheck && npx vitest run`
Expected: all pass. A timing failure in `ui/src/map/layout.test.ts` under full-suite load is a known flaky test: re-run it alone (`npx vitest run ui/src/map/layout.test.ts`), it must pass alone; report it by name.

- [ ] **Step 3: Rebuild the shipped bundles**

Run: `npm run build`
Expected: both builds succeed.

- [ ] **Step 4: Read-only check on a real Twenty workspace chosen by the owner.** Run `lay scan` / `lay system` on it with `--out` set to a temporary folder outside the project (never inside it, never any git command there). Then confirm with a small script over the saved system file: (a) count of `reads` / `writes` links from function nodes that carry `detail`; (b) the count of `inferred` function links added by Task 3; (c) the cron row count equals the number of `triggers` links from the scheduler. Report the numbers; do not copy any content from the project into the repo.

- [ ] **Step 5: Look at it.** `lay serve` the saved scan on port 4795 (4893 is reserved on this machine), open it in the built-in browser, search for a function, check the ripple page, the Crons page and an object table against the spec's sketch, and screenshot at desktop width. Stop only the server you started.

- [ ] **Step 6: Stop.** Leave everything uncommitted and tell the owner: the installed desktop app needs a new installer to get this; the `lay` MCP is not extended yet (follow-up).
