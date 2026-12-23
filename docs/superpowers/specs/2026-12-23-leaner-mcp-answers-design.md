# Leaner MCP answers: design

Status: approved. Built on top of pull request 14, which changes the same file.

## Why
An assistant using lay should read fewer characters to get the same answer. Measured on lay's own code, its
`touches` rows repeat the same path three times and `search` returns 20 results when one name matches exactly.

## Approaches
- A. Shorter answers (chosen): no new kind of data leaves the computer; the result format changes.
- B. A plus a file outline: a plain search for declarations is nearly as small. Dropped.
- C. Return source code, as CodeGraph and SpannerCG do: likely a larger saving, but breaks the promise in
  `docs/AI.md` that whole files are not sent, and keeps more text in the assistant's context. Dropped.

## What changes
1. Rows instead of objects. The JSON envelope, notice, paging and size limit stay; list items become strings.

        before {"direction":"in","relation":"calls","ref":"sym:src/mcp/shape.ts#sanitize","kind":"function",
                "name":"sanitize","file":"src/mcp/shape.ts","line":66,"at":"src/mcp/shape.ts:67"}
        after  "in calls function sym:src/mcp/shape.ts#sanitize L66-78 at 67"

   `at` is a bare line when its file is the obvious one (the caller's for `in`, the target's for `out`), else
   `path:line`. Applies to `touches`, `search` and `connections`.

   Paths and names come from the scanned code and are treated as hostile. Each field is cleaned and capped
   on its own before the row is joined, so a long name cannot cut off the fields after it, and a field with
   whitespace or a quote in it is written as a JSON string, so a crafted name cannot pass as other fields.
2. Every row for a symbol carries its first and last line, so only those lines need reading.
3. `changedSinceScan` lists files named in a result that were written after the scan, so old line numbers
   are not trusted. The server only reads their modification time, which `docs/AI.md` has to say.
4. `search`: when a name matches exactly, return only those, plus `similar: <count>`; `similar: true` lists them.
5. Shorter tool descriptions.
6. Both copies of `SKILL.md`: read by line range; use a text search for error messages and for one definition
   you can name, because lay costs more there.
7. `scripts/measure-tokens.mjs` and `docs/TOKENS.md`: the before and after numbers, against a pinned commit,
   including the questions lay loses. `docs/AI.md` and `CHANGELOG.md` updated.

## Not included
Returning source, a file outline, a ranked repository map, `overview` and `issues` formats, the CLI's `--json`,
the page's `/api/touches`.

## Done means
- Tests pass, including one with a name crafted to look like other fields; every fact in an old result is
  in the new row or follows from it.
- Measured with the script, before and after, with the same analyzer on both sides. A re-encoding of real
  results in this format, envelope kept, gave `touches` 1.5-2.5x smaller and one exact-name `search` 9x
  smaller; the report states what the built version measures, whatever it is.
- The "what does a change reach" comparison counts only with the dynamic-import fix (branch
  `fix/dynamic-import-calls`) included: without it lay's answer is incomplete.
- No claim of money saved: that needs live sessions, priced and approved first.

## Risk
Anything that parses the MCP results by field name stops working. It goes in the changelog as a change in
format.
