# How much an assistant reads

These are **characters, not tokens**, and no model was called. A shorter answer costs less to read; what that
means for a bill depends on the model, the client and the session, and has not been measured.

## Result

Old answers (0.4.1) against new, on lay's own code at that release and its `examples/system-demo`. "Items" is
how many rows each answer holds. "Text search" is what a plain search prints: matching lines only, without
the reading around them that an assistant often needs next.

| Question | Before | After | Smaller by | Items before/after | Text search |
| --- | --: | --: | --: | --: | --: |
| Find a function by its exact name | 3273 | 334 | 9.8x | 20/2 | 257 |
| Find symbols by part of a name | 819 | 451 | 1.8x | 4/4 | 233 |
| A word that one thing is named and others contain | 1502 | 273 | 5.5x | 9/1 | 1279 |
| The same, then listing the others (two calls) | 1502 | 966 | 1.6x | 9/9 | 1279 |
| Who calls `clean()` | 1065 | 722 | 1.5x | 3/3 | 1508 |
| Which files import `mcp/projects.ts` | 1610 | 844 | 1.9x | 7/7 | 337 |
| What a change to `resolveWindow` reaches (2 steps), incomplete* | 2040 | 1132 | 1.8x | 8/8 | 1209 |
| What a large file uses and what uses it | 9613 | 3831 | 2.5x | 50/50 | 1384 |
| Where an error message comes from | 210 | 210 | 1.0x | 0/0 | 129 |
| Demo: how website and Shipping connect | 746 | 664 | 1.1x | 1/1 | 4661 (every file) |
| Demo: everything in and out of website | 1579 | 1114 | 1.4x | 5/5 | 4661 (every file) |

\* 0.4.1 misses callers that take a name out by destructuring, so this answer is short of links on both sides.
Run it again once that is fixed.

What every session reads once:

| | Before | After |
| --- | --: | --: |
| Tool list | 5885 | 5780 |
| Server instructions | 306 | 306 |
| Skill (when loaded) | 2260 | 2511 |

## Where lay costs more, or does not help

- **A text search prints less** for one definition you can name (257 against 334), for part of a name, for
  the files that import one file, and for what a large file uses and what uses it (1384 against 3831, though
  the search gives bare import lines and lay gives each symbol with its lines).
- **It does not search the text of the code.** For an error message it finds nothing.
- **The skill got longer** by 251 characters and the tool list shorter by 105: 146 more a session when the
  skill is loaded.
- **A word that is also an exact name** (`Window`, where one thing is called `window`) now returns that one
  and `"similar": 8`. Asking for the others is a second call.
- **The lines a row gives** save reading only if the assistant reads those lines and not the whole file.
  That depends on the assistant and was not measured.

## Run it again

The same saved scan is read by both builds, so only the answers differ. From the repository root, in a POSIX
shell (Git Bash on Windows). The numbers move by a few characters with the folder's name and the date.

```sh
mkdir ../corpus ../before
git archive 86c55d3 | tar -x -C ../corpus
git archive 86c55d3 | tar -x -C ../before
(cd ../before && npm ci && npm run build:node)
npm ci && npm run build:node
node scripts/measure-tokens.mjs --corpus ../corpus --before ../before/dist/cli.js
```
