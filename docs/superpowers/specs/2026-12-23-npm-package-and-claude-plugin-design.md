# One-command install and a Claude Code plugin

2026-12-23

## Intent

Today a person clones lay and builds it, or runs an unsigned installer. Make it one command, and let
Claude Code (terminal, desktop and VS Code) get lay's tools by installing a plugin. First step towards
users; the VS Code extension, listings and funding come after and are not part of this.

## Goals

- `npm install -g @shadowskeep/lay`, then `lay serve <project>`, once the package is published. The guides do not
  suggest `npx` for this: run inside a project it reads that project's npm settings.
- `claude plugin marketplace add ShadowsKeep/lay` then `claude plugin install lay@shadowskeep-lay` gives
  the MCP server and the skill.
- Works on Windows, macOS and Linux.

## Not goals

- Publishing to npm, the MCP registry or any directory: the maintainer does that.
- Publishing `lay-map` to npm (it still installs from a clone).
- A version bump or a release.

## Approaches

1. **Plugin at the repository root** (`source: "./"`). No copied skill. But each user gets a copy of the
   whole repository in their plugin cache.
2. **Plugin in `plugins/lay/` (chosen).** Small copy. A plugin cannot read files outside its folder, and
   symlinks are unreliable on Windows, so the skill is a second copy that a test keeps identical.
3. **No plugin, only `claude mcp add` instructions.** Least work, but no skill and no one-click install.

## Parts

- `package.json`: name `@shadowskeep/lay`, public, `mcpName` `io.github.ShadowsKeep/lay` (needed later by
  the MCP registry, and it has to be inside the published package), and a `prepublishOnly` that builds
  from an empty `dist` and runs the checks. The tarball holds only what lay runs on.
- `.claude-plugin/marketplace.json`: marketplace `shadowskeep-lay` (`shadowskeep` is already another repository's marketplace), one plugin, `./plugins/lay`.
- `plugins/lay/`: `plugin.json`, the skill, and `start.mjs`, which starts the MCP server.

## Why a start script and not `npx` in the plugin file

- On Windows `npx` is a `.cmd` file, and the Claude Code docs do not say a plugin can start one.
- `npx` run inside a project reads that project's `.npmrc` and `node_modules`, and Windows looks in the
  current folder for `npx.cmd` first. A project being scanned could then choose the code that runs, and
  lay must never run a project's code. The script starts `npx` from the plugin's own data folder and
  passes the project in `CLAUDE_PROJECT_DIR`, which lay already reads.

The command pins the exact version. A test ties the pin, the plugin version and `package.json` together.

## After the independent review

- The script runs `npx` from a `run` folder with an empty `package.json`: npm searches upwards for a project.
- From the cache when it can (`--prefer-offline`): without that every start waited about 75 seconds when the
  registry could not be reached. Alone it breaks updates, because npm trusts its old list of versions and says
  `ETARGET`; on that answer, and no other, the script starts again without the flag. npm has read none of the
  input by then. Asking first with a second `npx` was tried: it doubled the start time past the 30-second limit.
- `build:ui` writes `dist/ui/THIRD-PARTY-NOTICES.txt`: the UI bundle carries preact and elkjs.

## Order that matters

The npm scope `@shadowskeep` belongs to the maintainer. Draft pull request, green CI, `npm publish` from that
commit, try the published package, then merge: until it is published, `main` must not name it.

## Left to the builder

Wording of the guides and the test layout.
