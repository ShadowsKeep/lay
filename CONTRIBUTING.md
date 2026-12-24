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

A version number on npm cannot be used again, so a release goes in this order:

1. Set the new version in `package.json`, `desktop/package.json`, `desktop/src-tauri/tauri.conf.json`,
   `desktop/src-tauri/Cargo.toml`, `src/version.ts`, `plugins/lay/.claude-plugin/plugin.json`,
   `plugins/lay/start.mjs`, `vscode/package.json` and the file name in `vscode/README.md`, and update the lock
   files. Move the changelog's Unreleased lines under the version, and open a pull
   request.
2. Run the Desktop app workflow by hand on the release branch (it does not run on pull requests):
   `gh workflow run desktop.yml --ref <branch>`. Wait for it and CI to pass on every system (see below about
   macOS). Look for `no licence text` in the Desktop log: a tag build stops on it.
3. Tag the last commit of the pull request, such as `v0.4.0`, and push the tag. The tag publishes
   `@shadowskeep/lay` to npm, and the Desktop app workflow builds the installers into a draft release with a
   `SHA256SUMS` file. Publish the draft by hand.
4. Try the published package, then merge with a merge commit, so the tagged commit stays on `main`. Never
   merge first: the plugin and the guides on `main` would name a version that does not exist.

macOS is left out of automatic runs for now, because GitHub often has no free machine for it. CI and the
Desktop app skip it and pass without it, so a release made meanwhile has no Mac installer. A run by hand still
includes macOS: while it is left out, a macOS job there that got no machine does not hold up a release. To
bring it back, set the repository variable `RUN_MACOS` to `true` (`gh variable set RUN_MACOS --body true`).

npm is published with trusted publishing, so there is no token. An owner of the package sets it up once:

```sh
npm trust github @shadowskeep/lay --file npm.yml --repo ShadowsKeep/lay --allow-publish
```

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
