# A VS Code extension for lay

2026-12-23

## Intent

The second step towards users, after the npm package and the Claude Code plugin. Someone installs an
extension in VS Code and, without a terminal or a separate Node install, sees how their project connects and
what touches the file they are in. One more click gives Claude the same answers.

## Goals

1. Open lay's map in an editor tab, or in the browser if VS Code cannot show it.
2. Show what touches the current file.
3. Connect Claude Code to lay with one click.

Goals 1 and 2 need nothing but VS Code 1.101 or newer. Goal 3 also needs Claude Code, Node 22.12 or newer
with `npx` on PATH (the Claude plugin runs on them), and `git` (to fetch the marketplace).

## Not goals

- Publishing to the Marketplace or Open VSX: the maintainer does that.
- A map panel of the extension's own, or a map that follows the current file.
- Connecting AI tools other than Claude Code.
- Marks in the editor text (CodeLens, squiggles), settings, or telemetry.
- Codespaces in a web browser.

## Anti-goals

Any of these makes the extension a failure even if the three goals work.

- It writes into the project being read, or runs code from it.
- It scans when neither the lay view nor a lay command has been used.
- It changes the person's Claude Code setup without asking.
- It leaves processes running after VS Code closes.
- Its sidebar and Claude give different answers about the same file from the same lay version and the same
  scan. They can differ when Claude's plugin pins another version, or when Claude reads a saved scan older
  than the one the extension is keeping up to date.

## Approaches

| | How it works | Trade-off |
|---|---|---|
| **A, chosen** | lay ships inside the extension. The map opens in VS Code's built-in browser, a sidebar lists the current file. | The map does not follow the file by itself. The browser command is not a published API. |
| B | lay ships inside; the map is in the extension's own webview. | It can follow the file, but lay's server must allow framing, and there is more to build and test. |
| C | A small extension that runs lay from npm. | Tiny download, but needs Node and a network on first run. |

A was chosen because it needs the least new code and leaves the server's security headers as they are.

## Design

### Where it lives

A top-level `vscode/` folder with its own `package.json`, like `desktop/`. Its version equals lay's, and a
test ties them. The packaged `.vsix` carries lay as the npm package lays it out (`dist`, `grammars`,
`library`, `packages/lay-map/runtime`) with its production dependencies, about 57 MB unpacked. It holds only
JavaScript and WebAssembly, so one `.vsix` serves Windows, macOS and Linux. The npm package does not change.

### Running lay

The extension starts lay's own command on VS Code's Node:

- `process.execPath <extension>/lay/dist/cli.js serve <workspace folder> --watch`
- environment: `ELECTRON_RUN_AS_NODE=1`, `LAY_EXIT_WITH_PARENT=1`, `LAY_NO_RESPAWN=1` (lay would otherwise
  start a second process to ask for more memory, which VS Code's Node does not give)
- working folder: the extension's global storage, never the project
- stdin is a pipe that the extension holds. No shell.

Closing that pipe stops the server, and it closes by itself if the extension host dies. So no process-tree
killing is needed.

The manifest sets `extensionKind: ["workspace"]`, so under WSL and SSH lay runs where the files are. The
page's `vscode://file` links may not resolve there; the sidebar's rows do.

- It starts when the lay view is visible (also one left open from last time) or a lay command runs.
- If the server stops, the view says so, with a button to start it again.
- One server for each workspace folder that has been asked about.
- The URL is read from the line `serve` prints once it listens. Until then the view shows the progress lines
  `serve` writes; a first scan of a large project can take minutes.
- No `--port`: lay takes 4777, or the next free port.
- Scans are saved where the command line saves them (`LAY_HOME`, else `~/.lay`), so lay in a terminal, the
  extension and Claude share them.
- Installed packs load as they do today. `--local-packs` is never passed.

### The map (goal 1)

"Open map" starts the server if needed and passes its base URL through `vscode.env.asExternalUri` (port
forwarding for WSL and SSH). Any `#...` part is then added as plain text, never through `vscode.Uri`, which
encodes the `=` and `&` the page splits on. Then:

- if VS Code lists the command `workbench.action.browser.open`, runs it with the URL;
- otherwise opens the normal browser with `vscode.env.openExternal`.

It does not fall back to Simple Browser: without the built-in browser that is a frame, which lay's
`frame-ancestors 'none'` blocks.

"Show on map" opens the Map tab with the current file selected and its folders expanded
(`#tab=map&sel=file:<path>&x=<folders>`).

### The sidebar (goal 2)

A lay icon in the activity bar, holding one tree:

```text
LAY                          [Open map] [Show on map] [Connect Claude]
orders/api.ts
  Uses (3)
    orders table      reads     api.ts:14
    payments          calls     api.ts:31
    db.ts             imports   api.ts:2
  Used by (2)
    checkout page     requests  checkout.tsx:40
    routes.ts         imports   routes.ts:3
  Issues (1)
    missing export    api.ts:2
```

- Uses and Used by hold both code relations and links to databases, services and apps, one step out, up to
  100 a side; past that the tree says how many more there are.
- Symbols are grouped under their file: one row per other file, database, service or app, which opens to
  show the symbols when there is more than one.
- Clicking a row opens the file at that line.
- The tree follows the active editor. Focus moving to something that is not a file (the map tab) keeps the
  last file.
- It refreshes when the server says the scan changed (`/api/events`).
- It says so plainly when there is no folder open, the file is outside the folder or not in the scan, or the
  scan failed (with a button to the log).
- Database and service links come from a second model that can still be scanning, or can fail. The tree then
  says they are not ready or failed, and does not just show none.

### One server change

The "what touches this" logic exists only in the MCP `touches` tool. The page's `/api/entity` gives a file's
own relations: it does not include its symbols' relations or any link to a database or service.

So the logic moves into a module that the MCP tool and a new `GET /api/touches?file=<path>` both use. The
shared function takes that second model as optional, as the tool does today. The route also returns, for
each link, whether it goes out or comes in, the state of the second model, and the file's folders (for "Show
on map"). The MCP tool's output does not change.

### Connect Claude (goal 3)

One button, in this order:

1. Find Claude Code: `claude` on PATH, else the program inside the Claude Code extension
   (`anthropic.claude-code`, `resources/native-binary/`). If neither is there, show the two commands to copy.
2. Check `node` (22.12 or newer), `npx` and `git`. If one is missing, say which and stop.
3. Read `claude plugin list --json`. If `lay@shadowskeep-lay` is there with `enabled: true`, say it is
   connected and stop. If it is there but disabled, offer `claude plugin enable lay@shadowskeep-lay`.
4. Ask, showing the commands:
   - `claude plugin marketplace add ShadowsKeep/lay`
   - `claude plugin install lay@shadowskeep-lay`
5. Run them, then say a new Claude session has lay's tools.

Programs are found by their full path and run from the extension's global storage, never the project: the
same reason as `plugins/lay/start.mjs`. The install is for the user, not the project. On Windows a `.cmd`
needs the shell; only fixed strings go through it.

The button installs the plugin and does not point Claude at the lay inside the extension, whose folder changes
with every update. So Claude runs the version the plugin pins, which can differ from the extension's.

### Trust and limits

- Off in untrusted and virtual workspaces.
- VS Code's Node has a memory limit of about 4 GB that lay cannot raise. A project too big for it needs lay
  from npm on a normal Node; the extension's error says so.
- Like `lay serve`, the server answers on this computer only and has no password.
- Someone who already added lay with `claude mcp add` gets a second lay server from the button.

## Checked, and not yet

Checked on Windows with VS Code 1.151 (Node 24.22.3):

- `scan` and `serve --watch` run on VS Code's Node.
- With `LAY_EXIT_WITH_PARENT=1`, closing stdin ends the server and leaves no process.
- The heap limit stays at 4192 MB when 8192 is asked for.
- VS Code's own Simple Browser hands URLs to `workbench.action.browser.open`.
- In a throwaway Claude config: the plugin installs, `claude plugin list --json` reports `id` and `enabled`,
  and adding the marketplace a second time succeeds (tried with a local folder, not GitHub).

To check first when building, in a real VS Code, because the design leans on them:

- An extension can open the map with that command, and running it again reuses or updates the tab.
- The `vscode://file` links on the page work inside the built-in browser.
- A "Show on map" address arrives with its `#...` part intact, in the built-in browser and in the normal one.
- Adding the marketplace from GitHub does need `git`; drop that check if not.

Not checked at all: macOS, Linux, WSL, SSH, and VS Code forks. Node 22.12 or newer is expected from VS Code
1.101; on an older Node lay prints its own message.

## Testing

- `/api/touches` and the MCP tool answer the same for the same file, on a synthetic project.
- Unit tests, with a fake `vscode`, for: how the server is started, reading its URL, choosing the browser,
  building the tree, finding `claude` and `node`, and the order of Connect Claude.
- A short manual list for a real VS Code: the items above, that no process is left after closing, and
  Connect Claude from a clean setup.
- Tests use a temporary `LAY_HOME`.

## Left to the builder

The build script that puts lay into the `.vsix`, command and message wording, the icon, how progress is
shown, the test layout, and the lines for the README and CHANGELOG.

## For the maintainer

Choosing the publisher id (`shadowskeep` is assumed), creating the accounts, and publishing. Earlier research
says Marketplace global tokens retire on 27 January 2027 and Open VSX needs an Eclipse account; check both
before publishing.
