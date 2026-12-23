# Leaner MCP answers: implementation plan

**Goal:** An assistant reads fewer characters for the same facts from `touches`, `search` and `connections`.

**Architecture:** List items become one-line rows built from separately cleaned fields; the JSON envelope,
paging and size limit stay. `search` returns exact matches first. A modification-time check names files
edited since the scan.

**Spec:** `docs/superpowers/specs/2026-12-23-leaner-mcp-answers-design.md`

**Execution:** inline in one session, no subagents. No commits until asked.

## Global constraints
- Paths, names and attributes come from scanned code: clean, cap and quote each field on its own.
- Every fact in an old result is in the new row or follows from it.
- The server reads only modification times of project files, never their content.
- `skills/lay/SKILL.md` and `plugins/lay/skills/lay/SKILL.md` stay identical.
- No claim of money or tokens saved: the numbers are characters.

## Review focus
- A symbol named `basic` at a three-digit line must not be read as a credential.
- A name with spaces or quotes must not pass as other fields.
- A row longer than 500 characters keeps its end.
- A model path outside the project is never looked at.
- At depth 2, an `out` site that is not in the target's file is written with its path.

## Row formats (the contract for Tasks 2 and 3)

    code    <in|out> <relations> [<kind>] <ref> [L<a>[-<b>]] [name=] [file=] [depth=N] [at <line|path:line>]
    symbol  <kind> <ref> [L<a>[-<b>]] [name=] [file=]
    system  as symbol; in search results it starts with the word "system"
    link    <kind> <from> <to> <declared|inferred> at <path:line> [at <path:line>] [sites=N] [<attr>=<value>]...
    crossing link (connections without "to"): <in|out> other=<name> then the link row

`name=` and `file=` are left out only when the ref contains them. `sites=N` appears when there are more
sites than shown.

### Task 1: Row
**Files:** `src/mcp/shape.ts`; new test `test/mcp-rows.test.ts`.
**Produces:** `class Row { text: string; toJSON(): string }`, `field(value: string, max?: number): string`
(cleaned, then JSON-quoted if empty or holding whitespace or `"`), `row(...parts: Array<string | false |
undefined>): Row`. `sanitize` returns a `Row` as it is.

- [ ] Tests: `field('a b')` is `"a b"`; `field('')` is `""`; a `row('in', 'calls', field('sym:a.ts#basic'),
  'L166-178')` comes out of `fit` with that exact text; a row of 700 characters is not cut; a name with a
  newline and a quote stays one quoted field.
- [ ] Run `npx vitest run test/mcp-rows.test.ts`: fails on missing exports. Implement. Passes.

### Task 2: touches and connections
**Files:** new `src/mcp/rows.ts`; `src/mcp/tools.ts`; `test/mcp-rows.test.ts`, `test/mcp.test.ts`.
**Produces:** `codeRow(c: TouchedCode, targetFile: string | undefined, depth: boolean): Row`,
`entityRow(e: Entity, lead?: string): Row`, `nodeRow(n: SystemNode, lead?: string): Row`,
`linkRow(link: SystemLink, ...lead: string[]): Row`.

- [ ] Tests with hand-made entities assert whole strings, e.g.
  `in calls function sym:src/a.ts#f L3-9 at 5`, an `out` site in another file as `at src/b.ts:7`, a node
  whose ref lacks its name, a link with three sites ending `sites=3`.
- [ ] Integration: `code`, `nodes`, `links`, `candidates`, `direct`, `directBack`, `path`, `pathBack`,
  `declared` are arrays of strings; `target` keeps its object and gains `endLine`.
- [ ] Red, implement, green. `overview` keeps `nodeRef` objects.

### Task 3: exact matches first
**Files:** `src/mcp/tools.ts`, `test/mcp.test.ts`.
**Produces:** argument `similar: boolean` (new `boolean` case in `Prop` and `wrong`). A hit is exact when
its score is at least `SEARCH_SCORES.exactName`. With an exact hit and no `similar: true`, `results` holds
exact hits only and `similar` counts the others. Code search asks for 1000 hits so the count is right.

- [ ] Tests: `search {query:'pay'}` on a fixture with an exact `pay` returns only `pay` rows and
  `similar > 0`; with `similar: true` the others appear and no count; `similar: "yes"` is an error; a query
  with no exact match is unchanged. Update the `parcel` test to pass `similar: true`.
- [ ] Red, implement, green.

### Task 4: changedSinceScan
**Files:** new `src/mcp/changed.ts`; `src/mcp/rows.ts`, `src/mcp/tools.ts`; `test/mcp-rows.test.ts`,
`test/mcp.test.ts`.
**Produces:** `changedSince(root: string, scannedAt: string, files: Iterable<string>): string[]`, at most 20,
sorted. Skips absolute and escaping paths and directories; a missing file counts as changed; a missing
root or unreadable date gives `[]`.

- [ ] Tests: edited file listed, deleted file listed, `../x` and an absolute path not listed, untouched
  file not listed. Integration: absent after a scan; present after editing a file that a row names.
- [ ] Red, implement, green. Added to `touches`, `search`, `connections` only when not empty.

### Task 5: descriptions, skill, docs
**Files:** `src/mcp/tools.ts`, both `SKILL.md`, `docs/AI.md`, `CHANGELOG.md`.

- [ ] Each of the three tool descriptions carries a one-line row legend (not every client shows the server
  instructions to the model). Shorten the other descriptions and `PROJECT`.
- [ ] Skill: read by line range; `inferred` wording matches rows; use text search for an error message or a
  single definition you can name.
- [ ] `docs/AI.md`: rows, `similar`, the modification-time read. Changelog: the result format changed.
- [ ] `npx vitest run test/mcp.test.ts test/plugin.test.ts`.

### Task 6: measure
**Files:** new `scripts/measure-tokens.mjs`, new `docs/TOKENS.md`.

- [ ] Script takes `--before <cli.js> --after <cli.js> --scan <cli.js> --corpus <dir>`; scans once into a
  temporary `LAY_HOME`, asks both servers, prints characters per question, a text-search figure beside each,
  and the fixed cost (tool list, instructions, skill).
- [ ] Corpus and "before": `git archive 86c55d3`. The scan is made by the new build, so the page is reproducible.
- [ ] `npm run build`, `npx vitest run`, run the script, write `docs/TOKENS.md` with the output and the
  questions lay loses.
