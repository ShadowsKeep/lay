# Ripple diagram: the function page as a flow diagram

Status: direction approved by the owner on 2026-12-23 ("Build the diagram"). The honesty rules of
[the ripple page design](2026-12-15-ripple-page-design.md) still bind.

## Why

The owner does not want what a function affects as a text list. They want it drawn like the rest of lay.
Swapping the drawing alone is not enough: in a scan with no field details (PHP/Laravel) most data access
belongs to routes, which had no page, and nobody "else" was ever matched.

## What the owner sees

```
STARTED BY / IT READS     THE SUBJECT            CHANGES / SETS OFF / SENDS     WHO ELSE USES IT
[a screen]            ->                     ->  [invoice: status]           -> [chase-overdue]  selects
[customer]            ->  [POST /invoices]   ->  [job: send-receipt]         -> [receipt]        job changes
                                             ->  [mail.example.com]
```

A click on a function or route opens its diagram. A click on a record or outside service shows its values,
comments, file and line under the diagram. The old text stays folded under "Show as a list", because the
[accessibility statement](../../../ACCESSIBILITY.md) promises the page works without a mouse.

## Decisions

Facts (`src/system/ripple.ts`):

- Subjects are functions and routes (`endpoint` nodes). Both count in "who else uses it" and "set by".
- A link the user's own map declares but the code lacks (`status: missing`) is never a fact.
- Matching by field stays as it was. Uses that cannot be matched by field (no field named, spread data) are
  listed apart as "same record", and a filtered update trigger that cannot be decided is "may wake".
- "Sets off" covers jobs, listeners, mail and commands (`emits`), a route's handler (`webhook`) and functions
  a saved record wakes. One step only; a box says when it goes further.
- "Started by" covers record events, timers, routes, install steps, callers, senders and outside services.
  A timer whose time the code works out is "decided at run time".
- Where a pack reads no fields or comments, the page says so for that code, shows every file and line, and
  offers no "re-scan" advice.

Drawing:

- The existing Canvas and column layout. Four columns; the subject stays at the top.
- One box per record. Field-level users are drawn one each (8, then "+N more"). Same-record users are one
  box per record with counts when there are more than 5.
- An empty column says so in a box; it never just disappears.
- "Same record" lines are drawn weaker and say so; the dashed "saving starts it" line is only used for that.
- The page scrolls; the diagram never captures the wheel. It scales with the page down to 85%, then
  scrolls sideways.

## Not in this change

Field names in the PHP pack, an MCP tool, a "what does my change affect" view, live traffic on the diagram.
