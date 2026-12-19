# lay

**See how your apps and code connect, with a file and line behind every link.**

[![CI](https://github.com/ShadowsKeep/lay/actions/workflows/ci.yml/badge.svg)](https://github.com/ShadowsKeep/lay/actions/workflows/ci.yml)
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
- **AI access**: an MCP server and a skill, so an assistant can ask instead of guessing. It never changes
  your code.
- **Desktop app**: Windows, Linux and macOS.

lay never writes into the project it scans, and never runs its code unless you say so
([details](docs/SAFETY.md)).

## Start

Needs Node 22.12 or newer and git.

```sh
git clone https://github.com/ShadowsKeep/lay.git
cd lay
npm ci
npm run build
node dist/cli.js serve path/to/your/project
```

Open the address it prints. To try it first, use `examples/system-demo` as the project.

| Command | Does |
| --- | --- |
| `serve <dir>` | scan and open the workbench |
| `system <dir>` | print the system map (`--json` for all of it) |
| `test <dir>` | check your `lay.ts` maps (fails when a link is missing) |
| `check <dir> --since <ref>` | what broke since a git ref |
| `live <dir>` | workbench plus live traffic collector |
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

## Use it with an AI assistant

```sh
claude mcp add --transport stdio --scope user lay "--" node /path/to/lay/dist/cli.js mcp
```

The assistant can then ask what connects to what, what a file touches and what is broken. Setup for other
tools, and the skill: [docs/AI.md](docs/AI.md).

## Packs and kits

A pack teaches lay a framework or library. A kit is a file of packs you can export and share. Code in an
imported kit stays switched off until you trust it by its hash. See [docs/PACKS.md](docs/PACKS.md).

Some packs come with lay, ready to add: **PHP and Laravel** (`php`) and **Expo** (`expo`). Each is added
the same way:

```sh
node dist/cli.js kit add php
node dist/cli.js kit show php                        # read it, copy its sha256
node dist/cli.js kit trust php/php --sha256 <hex>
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

## Support lay

lay is free. If it saves you time, you can [buy me a coffee](https://buymeacoffee.com/fxshadowking).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) ·
[Changelog](CHANGELOG.md)

[MIT](LICENSE) © Shadows Keep
