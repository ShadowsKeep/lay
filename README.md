# lay

**See how your apps and code connect, with a file and line behind every link.**

[![CI](https://github.com/ShadowsKeep/lay/actions/workflows/ci.yml/badge.svg)](https://github.com/ShadowsKeep/lay/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@shadowskeep/lay)](https://www.npmjs.com/package/@shadowskeep/lay)
[![Socket](https://badge.socket.dev/npm/package/@shadowskeep/lay)](https://socket.dev/npm/package/@shadowskeep/lay)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
[![Buy me a coffee](https://img.shields.io/badge/Buy_me_a_coffee-support_lay-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/fxshadowking)

![The System view of the example project: services, apps, functions and the links between them](docs/images/system-map.jpg)

AI writes code faster than you can keep a picture of it. lay rebuilds that picture from the code itself, and
tells you where the code does not do what the system needs.

## What it does

- **Code map**: packages, files and symbols, what uses what, and what is broken.
- **System map**: apps, services, databases, queues and outside services. Framework knowledge lives in packs.
- **Expected connections**: write them in `lay.ts`; lay checks them like an end-to-end test.
- **Live traffic**: what actually fired, how often and how slow. Shapes only, never content.
- **Security check**: which installed npm and PHP packages have known vulnerabilities, and which version fixes them.
- **AI access**: an MCP server and a skill, so an assistant can ask instead of guessing. It never changes
  your code.
- **Desktop app**: Windows, Linux and macOS.

lay never writes into the project it scans, and never runs its code unless you say so
([details](docs/SAFETY.md)).

## Start

Needs Node 22.12 or newer and git.

```sh
npm install -g @shadowskeep/lay
lay serve path/to/your/project
```

Open the address it prints.

To build it from the source instead (the example project is only there):

```sh
git clone https://github.com/ShadowsKeep/lay.git
cd lay
npm ci
npm run build
node dist/cli.js serve examples/system-demo
```

In the commands below, `lay` is the installed package; from a source build, write `node dist/cli.js`.

| Command | Does |
| --- | --- |
| `serve <dir>` | scan and open the workbench |
| `system <dir>` | print the system map (`--json` for all of it) |
| `test <dir>` | check your `lay.ts` maps (fails when a link is missing) |
| `check <dir> --since <ref>` | what broke since a git ref |
| `live <dir>` | workbench plus live traffic collector |
| `security <dir>` | installed packages with known vulnerabilities (asks before it goes online) |
| `mcp` | server for AI tools |
| `help` | everything else |

## Desktop app

![The desktop app: a project with a small picture of its map and one thing to fix](docs/images/desktop.jpg)

Pick a folder and see the map, without a terminal. Once a version is released, installers are on
[Releases](https://github.com/ShadowsKeep/lay/releases); they are not code-signed, so your system warns you
the first time. On macOS, if it says the app is damaged or cannot be checked, move it to Applications and
run `xattr -dr com.apple.quarantine /Applications/lay.app`. It needs Node 22.12 or newer installed; if the
app does not find it, set `LAY_NODE` to the full path of `node`. To build it yourself, see
[CONTRIBUTING.md](CONTRIBUTING.md).

Each release has a `SHA256SUMS` file to check a download against. The licences of what is inside the app
are in `THIRD-PARTY-NOTICES.txt`, in the `lay` folder of the app's files.

## VS Code

The extension in [vscode/](vscode/README.md) opens the map in a tab, lists what the current file uses and what
uses it, and connects Claude Code in one click. It is not on a marketplace yet; its guide says how to build it.

## Known vulnerabilities

```sh
lay security path/to/your/project
```

lay reads your lockfiles (npm, pnpm, yarn, bun, Composer) and looks the installed versions up at
[OSV](https://osv.dev) and [Packagist](https://packagist.org). [CISA](https://www.cisa.gov/known-exploited-vulnerabilities-catalog)
says which vulnerabilities are being exploited. The first time, lay says which names go to whom and asks you.
Nothing is sent before you answer yes. Packages that your settings or lockfile show to be private are not sent. A private package on the public npm registry
looks like any other: list it under `neverSend`.

You get malware first, then what is known to be exploited, then the rest by severity, each with the lowest
checked version that fixes it. What could not be checked is listed too.

In CI, `lay security --online on --fail-on high` agrees without the question. It exits 1 on a finding, and 2 when
something was not checked. Behind a proxy, set `NODE_USE_ENV_PROXY=1` with `HTTPS_PROXY` (Node 22.21 or newer).
Details: [docs/SAFETY.md](docs/SAFETY.md#lay-security-asks-online-after-a-yes).

## Use it with an AI assistant

For Claude Code, install the plugin. It brings the MCP server and the skill. From a terminal (the desktop app
and VS Code share what is installed for your user):

```sh
claude plugin marketplace add ShadowsKeep/lay
claude plugin install lay@shadowskeep-lay
```

In VS Code without the `claude` command, open this link, or type `/plugins` in the Claude panel and add
`ShadowsKeep/lay` on the Marketplaces tab:

```
vscode://anthropic.claude-code/install-plugin?plugin=lay&marketplace=ShadowsKeep/lay
```

The assistant can then ask what connects to what, what a file touches and what is broken. Other tools, and
setting it up by hand: [docs/AI.md](docs/AI.md).

## Packs and kits

A pack teaches lay a framework or library. A kit is a file of packs you can export and share. Code in an
imported kit stays switched off until you trust it by its hash. See [docs/PACKS.md](docs/PACKS.md).

Some packs come with lay, ready to add: **PHP and Laravel** (`php`) and **Expo** (`expo`). Each is added
the same way:

```sh
lay kit add php
lay kit show php                        # read it, copy its sha256
lay kit trust php/php --sha256 <hex>
```

`expo` reads an app's settings, push, web pages, sign-in and the links from your back end into it.

Packs for other languages can use the parsers lay ships for PHP, Python, Ruby, Go, Java, C#, Rust and
Kotlin.

## Docs

- [Wiki](https://github.com/ShadowsKeep/lay/wiki): guides
- [docs/USER-MAP.md](docs/USER-MAP.md): writing `lay.ts`
- [docs/LIVE.md](docs/LIVE.md): live traffic
- [docs/PACKS.md](docs/PACKS.md): writing and sharing packs
- [docs/SAFETY.md](docs/SAFETY.md): what lay reads, writes and runs
- [docs/DESIGN.md](docs/DESIGN.md): how it is built
- [docs/SAMPLE-REPORT.md](docs/SAMPLE-REPORT.md): an example risk report on an invented Laravel app

## Support lay

lay is free. If it saves you time, you can [buy me a coffee](https://buymeacoffee.com/fxshadowking).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) ·
[Changelog](CHANGELOG.md)

[MIT](LICENSE) © Shadows Keep
