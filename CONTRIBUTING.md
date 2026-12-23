# Contributing to lay

## Set up

Needs Node 22.12 or newer.

```sh
npm ci
npm run build
npm test
```

The desktop app also needs Rust and the [Tauri system packages](https://v2.tauri.app/start/prerequisites/):

```sh
cd desktop
npm ci
npm test
npm run build
```

## Releases

Set the new version in `package.json`, `desktop/package.json`, `desktop/src-tauri/tauri.conf.json`,
`desktop/src-tauri/Cargo.toml` and `src/version.ts`. Update the lock files too. Then push the tag, such as
`v0.2.0`.

Before the tag, run the Desktop app workflow by hand and look for `no licence text` in its log. A tag build
stops on it.

The Desktop app workflow checks the tag and the code, builds the installers and makes a draft release with a
`SHA256SUMS` file. Publish the draft by hand.

### The npm package

The Claude Code plugin runs the npm package `@shadowskeep/lay` of the same version, and a published version
number cannot be used again. So, for a change that names a new version:

1. Set the version in `plugins/lay/.claude-plugin/plugin.json` and `plugins/lay/start.mjs` too (`npm test`
   fails if they differ), and open a draft pull request.
2. Wait for CI to pass on every system.
3. Publish from that commit, with nothing uncommitted:

   ```sh
   npm ci
   npm login
   npm publish
   ```

4. Try the published package, then merge. Never merge first: the plugin and the guides on `main` would name
   a version that does not exist.

`npm publish` empties `dist`, builds and runs the checks first. The first time, the npm organisation
`shadowskeep` has to exist and you have to own it.

## Rules that keep lay trustworthy

1. **lay never writes into the project it scans.** Output goes to `~/.lay` or `--out`.
2. **Scanning never runs the project's code.** Code packs run only when the user opts in.
3. **Every link has evidence**: a file and a line. A guess is marked `inferred`.
4. **Live traffic records shapes, not content.** No bodies, headers, cookies, query values or user ids.

A change that breaks one of these will not be merged.

## Adding support for a framework

You usually do not need to change lay. Write a pack: see [docs/PACKS.md](docs/PACKS.md).

## Pull requests

Keep them small, add a test for new behaviour, and say how you checked it.
