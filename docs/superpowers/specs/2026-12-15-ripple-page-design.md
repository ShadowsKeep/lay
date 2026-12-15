# Ripple page: see what any function changes, and who feels it

Status: approved by the owner on 2026-12-15 ("Yes, build it", after the mock below). Written down, not committed.

## Why

lay's job is to let you understand how code works without opening it. Today the Twenty view says "this function reads/writes the `invoice` object" and "an `invoice` update wakes 3 functions". That is too coarse to answer the real question: *if this function runs, what else happens?*

The owner's own words: a function is a ripple. For each thing it reads or writes, show **who else uses that same field and what it is for**. Do not replay the function step by step, and do not narrate what its helpers do inside. Twenty is the first model; the same page has to work for any call in any code the packs understand.

## What the owner sees

Search for a function (by name, app, object or field). The page for `settle-invoice` in the sample app:

```
settle-invoice                         app: acme-billing
wakes on: invoice.created

WHAT IT CHANGES, AND WHO FEELS IT
invoice.status  ->  'PAID'                      update (through markPaid)
  for: Payment cleared, so the reminders can stop.
  wakes     on-status-change      (runs when status changes)
  wakes     audit-all             (runs on any invoice update)
  selects   chase-overdue         (looks for status = 'OPEN')
invoice.paidAt  ->  decided at run time         update (through markPaid)
  for: Payment cleared, so the reminders can stop.
  wakes     audit-all

WHAT IT SENDS OUT
mail.example.com   POST   (through sendReceipt)

WHAT IT RELIES ON, AND WHERE THAT COMES FROM
invoice.status      set by: nothing in the scanned code
invoice.amountDue   set by: nothing in the scanned code
not followed: notify (a function passed in; decided at run time)
```

Same data, other doors: a **Crons** list (when, what, which objects it reads and writes) and an **object table** (each field of an object: who writes it, who reads it, who is woken by it).

## Goals

1. Field-level reads and writes per function: the operation (find, create, update, delete), the fields, the value when the code states it, and the nearest source comment as "what for".
2. Credit those effects to the function that causes them, through the helpers it calls, so a helper in a shared file is not a dead end.
3. For each written field: the other functions woken by it (database-event triggers, honouring their `updatedFields` filter), that select on it, that read it, that also write it.
4. Say plainly what the code does not tell us.
5. A cron list and an object field table from the same facts.

## Non-goals

- Step order, early exits, branches inside a function. (Can come back later as a folded section if the owner asks.)
- What a helper does internally beyond the reads, writes and sends it reaches.
- Live traffic on this page. An MCP tool for it. Both are follow-ups.
- Following calls through objects, parameters, callbacks and `this`. They are named as "not followed", never guessed.

## Honesty rules (anti-goals: the page must never)

- Invent a purpose. "for:" is the nearest source comment, or the words "no comment in code".
- Show a value the code does not state. A value that depends on the run shows "decided at run time".
- Hide that a field list is incomplete: spread data or computed keys show "more fields decided at run time".
- Claim a field is unused because nothing in the scanned code touches it: it may be set in the CRM itself. The page says "nothing in the scanned code".
- Leave a function out because an effect sits in a helper that could not be followed: it lists what it did follow and names what it did not.

## Approaches considered

| | What it is | Trade-off |
|---|---|---|
| A. Live traces only | Show what ran, from live traffic | Only shows what already happened; needs collection turned on; says nothing about paths not yet taken |
| **B. Static ripple (chosen)** | Field-level facts from the code, credited through the call chain, joined across functions | Cannot see run-time values or branches (said on the page); works with no server and no traffic |
| C. Written summary per function | A model writes a paragraph | Cannot be checked against the code; drifts; invents purpose |

The owner chose B by approving the mock.

## Design

### Facts the pack records

Each `reads` / `writes` link from a function to an object gets an attribute `detail`: a list of JSON strings, one per touching site (`file`, `line`, optional `op`, `fields`, `where`, `set`, `dynamic`, `why`, `via`). The list is a union when links merge. Shared encode/parse lives in `src/system/access-detail.ts`, used by the pack and the UI alike.

- `fields`: fields selected (reads) or written (writes), sorted. `where`: fields used in the filter (top level, and one level inside `and` / `or`). `set`: written field to static value, only when the code states it. `dynamic`: a spread or computed key was present.
- `why`: the comment directly above the statement, else its trailing comment, else the enclosing function's doc comment (first sentence), at most 160 characters. Nothing else.
- Shapes read: GenQL `client.query` / `client.mutation` (also through pass-through wrappers: operation only), record helpers (`createTwentyRecord('people', {...})`). REST paths and GraphQL document strings keep their operation but list no fields.

### Crediting through helpers

`src/system/packs/twenty/reach.ts` follows calls from each function's file (and its separate handler file, when there is one): identifier calls and namespace-import calls that resolve to a repo module, one declaration at a time, to a depth of 8 declarations, each declaration once (cycles end). Parser only, no type checker, so it also works on the light model used by tests. Every data access, and every outbound call, inside a reached declaration is also linked from the function with `confidence: 'inferred'` and `via: [helper names]`. Links credited to the app by the existing owner rule stay as they are.

Calls it does not follow, recorded on the function node as `attrs.notFollowed` (names): a call to a parameter of the enclosing function, a repo import whose declaration cannot be found, and the depth cap.

### Ripple facts

`src/system/ripple.ts`, pure and shared with the UI: `rippleFor(system, functionId)`, `findFunctions(system, query)`, `objectTable(system, objectId)`. The wake rule: a write op `create` / `update` / `delete` wakes a database-event trigger on the same object whose event ends in `.created` / `.updated` / `.deleted`; for `update`, a trigger that lists `updatedFields` wakes only when the written field is in the list. A function that wakes itself says so.

`src/system/crons.ts`: `describeCron(expr)` in plain words (raw text when it does not recognise the pattern) and `cronRows(system)`.

### Screens

A switch under the live toolbar: **System** (as today), **Functions** (search then ripple page), **Crons**. The Functions and Crons pages use the full width. An object's table opens from the object's detail panel and from the ripple page's object names. Rows jump to the code line.

## Constraints

- No new dependencies. Parser-only TypeScript compiler API. Deterministic output (sorted lists).
- No change to `SYSTEM_VERSION` (additive attributes only; an old saved scan still opens, its rows just show "re-scan for details").
- Tests and fixtures use generic sample names only. Nothing from the owner's own projects goes into the repo.
- Reading real projects stays read-only, output outside them.

## What is left to the builder

Visual details of the three screens (follow the existing `system.css` tokens), exact wording of relation words within the set shown above, and the cron phrase grammar beyond the patterns listed in the plan's tests.
