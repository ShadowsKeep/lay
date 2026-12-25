# Use lay with an AI assistant

lay has an MCP server (`mcp`, over stdio) and a skill, so an assistant can ask how your apps and code
connect instead of guessing. The server never changes your code.

## Claude Code: the plugin

It brings the MCP server and the skill, in the terminal, the desktop app and VS Code. Needs Node 22.12 or
newer and git.

```sh
claude plugin marketplace add ShadowsKeep/lay
claude plugin install lay@shadowskeep-lay
```

It runs the published `@shadowskeep/lay` of the same version, fetched with `npx` the first time. It does that
from the plugin's own folder, not from your project, so a project cannot choose what runs. Its tools appear
as `mcp__plugin_lay_lay__...`; if you also added a server named `lay` by hand, remove one of the two.

If `/mcp` shows it as failed:

- The first start downloads lay, which can take longer than Claude Code waits on a slow link. Reconnect from
  `/mcp`, or set `MCP_TIMEOUT` to more milliseconds.
- If the log says `ENOENT` for a `package.json` under `_npx`, a download was cut off. Delete that folder
  (the log gives its path) and reconnect.

## Set it up by hand

Install lay once, and find where it went:

```sh
npm install -g @shadowskeep/lay
npm root -g
```

The server is `<that folder>/@shadowskeep/lay/dist/cli.js`. From a source build it is
`/path/to/lay/dist/cli.js`. On Windows, write the path with forward slashes.

## Claude Code

```sh
claude mcp add --transport stdio --scope user lay "--" node /path/to/lay/dist/cli.js mcp
claude mcp list
```

Keep the quotes around `"--"`: PowerShell can swallow a bare one.

`--scope user` makes it available in every project. Claude Code tells the server which project you are in
(`CLAUDE_PROJECT_DIR`).

To share the setup with a team, put this in the `.mcp.json` of your own project and let each person set
`LAY_CLI` to their `dist/cli.js`:

```json
{ "mcpServers": { "lay": { "type": "stdio", "command": "node", "args": ["${LAY_CLI}", "mcp"] } } }
```

## Other MCP clients

Any client that starts a local stdio server can use it. Most take an entry like this (the file and the key
names differ between clients):

```json
{
  "mcpServers": {
    "lay": {
      "command": "node",
      "args": ["/path/to/lay/dist/cli.js", "mcp", "--root", "/path/to/your/project"]
    }
  }
}
```

The server serves `--root`, else `CLAUDE_PROJECT_DIR`, else the folder it was started in. Give `--root` when
your client does not start it in your project.

## The skill

The skill tells the assistant when to use lay and how, with the server or with the CLI alone. The Claude Code
plugin brings it. Without the plugin, copy [skills/lay/SKILL.md](../skills/lay/SKILL.md) to `~/.claude/skills/lay/SKILL.md` (every project) or to
`.claude/skills/lay/SKILL.md` in one project. Other tools that read `SKILL.md` files have their own folder.

Kits are the user's to manage. Do not let an assistant run `lay kit import`, `trust`, `untrust` or `remove`:
trusting a kit lets its code run on your computer. The skill says so too.

## Tools

| Tool | Answers | Arguments |
| --- | --- | --- |
| `projects` | what lay has scanned, and how old each scan is | |
| `overview` | apps, services, datastores, outside services, links between apps, issue counts, `lay.ts` results | |
| `search` | the id of a symbol, file, app, function or endpoint | `query`, `in`, `kind`, `limit`, `similar` |
| `connections` | how two parts connect, or everything in and out of one | `from`, `to`, `limit`, `offset` |
| `touches` | what a file or symbol uses and what uses it | `target`, `direction`, `depth`, `limit` |
| `issues` | broken links and failed `lay.ts` expectations | `severity`, `kind`, `under`, `source`, `limit`, `offset` |
| `security` | installed packages with known vulnerabilities, fixes, what is snoozed or gone, and what was not checked | `group`, `limit`, `offset` |
| `live` | what recorded traffic shows ([LIVE.md](LIVE.md)) | `window`, `view`, `limit` |
| `scan` | scans again after code changes | `typecheck` |

Every tool but `projects` also takes `project`, an id from `projects`. Without it the current folder is used.

`search`, `connections`, `touches` and `security` list one row a line, its leading fields in a fixed order:

    code    in calls function sym:src/a.ts#pay L10-18 at 14
    symbol  function sym:src/a.ts#pay L10-18
    link    http compose:service:web http:external:stripe declared at web/src/pay.ts:3 method=POST
    finding used high axios 1.13.0 fix=1.13.5 ids=GHSA-...,CVE-... title="..." at package-lock.json:120

A `search` row for a System node starts with `system`. `connections` without `to` starts each row with `in` or `out`
and `other=<name>`, then the link.

`at` is a bare line when it is in the caller's file (`in`) or the target's (`out`), else `path:line`. A field
with a space or a quote in it is written as a JSON string. `search` answers an exact name or id with that
match alone and counts the others in `similar`; `similar: true` lists them.

Options of `mcp`:

| Option | Does |
| --- | --- |
| `--root <dir>` | the project to serve |
| `--config <file>` | the config file for that project, as with `scan --config` |
| `--no-local-packs` | scans without any pack that comes from the project, JSON ones too |

## What it does and does not do

- It reads what lay saved. `scan` writes, only into lay's own output folder, and repeats the excludes and `tsconfig` of
  the last scan. `security` notes there which package names have to stay on this computer, when it sees new ones. Nothing
  else writes. See [SAFETY.md](SAFETY.md).
- `search`, `connections` and `touches` also read the modification time, never the content, of the files a
  result names, and list in `changedSinceScan` those written after the scan, or since removed. It lists 20 at
  most: when there are more, `changedSinceScanTotal` says how many, and a file not listed may have changed.
- It never runs your project's code: there is no way to turn on `--local-packs` through it.
- `security` reads the answer of the last check, and the lockfiles as they are now. You start a check on the page Security or with
  `lay security` in a terminal, because it sends package names to servers after your yes. Snoozing is for you too: only the page can. An assistant should not give that yes for you. When a lockfile was changed or added after that
  check, the answer names it under `changedSinceScan` and asks for a new check.
- The server itself opens no network connection. A `scan` runs the kit code you trusted, which can do anything,
  and reads a network path if the project's config names one.
- `scan` refuses a drive, your home folder and any folder above it: give `--root` when your client starts
  the server somewhere like that.
- A result is at most 24,000 characters. Longer lists are cut and marked `"truncated": true`; where there is
  a `nextOffset`, asking again with it as `offset` gives the rest.
- What the assistant reads goes to its model provider: file paths (your folder names included), names,
  signatures (default values included), issue messages and traffic summaries. Whole files and doc comments
  are not sent.
- Names, messages and live traffic values were written by whoever wrote the code or sent the request, and can
  contain text aimed at an assistant. Results say they are data, and lay removes invisible characters and
  masks common kinds of credentials and e-mail addresses. That is pattern matching, not a guarantee.

## When something is off

| It says | Do |
| --- | --- |
| no saved scan | ask the assistant to call `scan`, or run `scan` on the folder yourself |
| an old `ageSeconds` | call `scan` |
| nothing you scanned is listed | if you set `LAY_HOME`, set it for the server too |
| the client cannot start the server | give the full path to `node` |

Protocol: MCP 2026-07-28, and the `initialize` handshake of 2025-11-25, 2025-06-18, 2025-03-26 and
2024-11-05. Tools only.
