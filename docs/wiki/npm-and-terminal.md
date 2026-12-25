# npm and the terminal

The npm package is lay itself: the `lay` command, the page for [your browser](Web-browser) and the server for
[AI tools](AI-access). It works on Windows, Linux and macOS.

## Install

You need [Node.js](https://nodejs.org) 22.12 or newer and git.

| I want to | Type |
| --- | --- |
| install it | `npm install -g @shadowskeep/lay` |
| try it without installing | `npx @shadowskeep/lay serve path/to/your/project` |
| get the newest version | `npm install -g @shadowskeep/lay@latest` |
| see which version I have | `lay --version` |
| remove it | `npm uninstall -g @shadowskeep/lay` |

What lay saved stays in the `.lay` folder of your home folder. Delete that folder too if you want nothing left.

## Commands

| Command | Does |
| --- | --- |
| `lay serve <dir>` | shows the map [in your browser](Web-browser) |
| `lay system <dir>` | prints how the apps, services and databases connect (`--json` for all of it) |
| `lay check <dir>` | prints what is broken, with file and line |
| `lay check <dir> --since <ref>` | only what broke since a git ref |
| `lay test <dir>` | checks the connections you expect: see [User maps](User-maps) |
| `lay security <dir>` | installed packages with known vulnerabilities: see [Security check](Security-check) |
| `lay live <dir>` | the map, plus a collector for [live traffic](Live-traffic) |
| `lay kit library` | the packs you can add: see [Packs and kits](Packs-and-kits) |
| `lay mcp` | the server for [AI tools](AI-access) |
| `lay help` | everything else. `lay check --help` and so on works too |

Exit codes, for scripts: **0** done, **1** something was found, **2** lay could not do it.

## In CI

lay can stop a pull request that breaks a link. On GitHub Actions:

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 0
- uses: actions/setup-node@v7
  with:
    node-version: 24
- run: npx --yes @shadowskeep/lay check . --since origin/main
- run: npx --yes @shadowskeep/lay security . --online on --fail-on high
```

- `check` ends with exit code 1 when something broke since `origin/main`.
- `security` ends with 1 on a finding, and 2 when something could not be checked. `--online on` is your yes to asking
  the services: read [Security check](Security-check) first.

## From the source

```sh
git clone https://github.com/ShadowsKeep/lay.git
cd lay
npm ci
npm run build
node dist/cli.js serve examples/system-demo
```

Write `node dist/cli.js` where these guides say `lay`. The example project comes with the source only.
