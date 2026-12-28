# lay

**See how your apps and code connect, with a file and line behind every link.**

[![CI](https://github.com/ShadowsKeep/lay/actions/workflows/ci.yml/badge.svg)](https://github.com/ShadowsKeep/lay/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@shadowskeep/lay)](https://www.npmjs.com/package/@shadowskeep/lay)
[![Socket](https://badge.socket.dev/npm/package/@shadowskeep/lay)](https://socket.dev/npm/package/@shadowskeep/lay)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
[![Buy me a coffee](https://img.shields.io/badge/Buy_me_a_coffee-support_lay-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/fxshadowking)

![lay with the example project open: the map of its apps and services, the tree of parts beside it, and below it what one function calls, with file and line](docs/images/system-map.jpg)

lay is a free, open-source tool that reads a TypeScript or JavaScript project (PHP and Laravel with a pack) and draws
how its apps, services, databases and functions connect.

AI writes code faster than you can keep a picture of it. lay rebuilds that picture from the code itself, and
tells you where the code does not do what the system needs.

## Features

**See how it connects**

- **System map**: apps, services, databases, queues and outside services, and what calls what.
- **Code map**: packages, folders, files and symbols, what uses what, and import cycles.
- **A page for each function and route**: what starts it, what it reads and changes, and what it sets off.
- **Evidence**: every link has the file and line it comes from. One click opens it in your editor.

**Find what is wrong**

- **Problems**: imports that lead nowhere, missing members, wrong calls.
- **Changes**: what broke since a git ref, on your computer or in CI.
- **Expected connections**: write them in `lay.ts`; lay checks them like an end-to-end test.
- **[Security check](#known-vulnerabilities)**: installed npm and PHP packages with known vulnerabilities, malware first,
  and the version that fixes each one, if there is one. It marks what is new, and what you have dealt with can be snoozed.
- **Live traffic**: what actually fired, how often and how slow. Shapes only, never content.

**Fits your work**

- **AI access**: an MCP server and a Claude Code plugin, so an assistant can ask instead of guessing.
- **Frameworks**: Next.js, Astro, Expo Router, Docker Compose and Twenty are built in. PHP, Laravel and Expo are packs you
  add, and you can write and share your own.
- **Looks and works like VS Code**: the same menus, side bar, tabs, panel, settings and keys. Dark or light
  as your computer is, until you choose.
- **Private**: it runs on your computer, needs no account and has no telemetry.

lay never writes into the project it scans, and never runs its code unless you say so
([details](docs/SAFETY.md)).

## Where to use it

The same map, in four places:

| | Get it | Guide |
| --- | --- | --- |
| **Desktop app** | [download](https://github.com/ShadowsKeep/lay/releases) for Windows or Linux | [Desktop app](https://github.com/ShadowsKeep/lay/wiki/Desktop-app) |
| **Browser** | `npx @shadowskeep/lay serve path/to/your/project --open` | [In your browser](https://github.com/ShadowsKeep/lay/wiki/Web-browser) |
| **npm** | `npm install -g @shadowskeep/lay` | [npm and the terminal](https://github.com/ShadowsKeep/lay/wiki/npm-and-terminal) |
| **VS Code** | build the extension from [vscode/](vscode/README.md) | [VS Code](https://github.com/ShadowsKeep/lay/wiki/VS-Code) |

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
| `serve <dir>` | scan and show the map in your browser |
| `system <dir>` | print the system map (`--json` for all of it) |
| `test <dir>` | check your `lay.ts` maps (fails when a link is missing) |
| `check <dir> --since <ref>` | what broke since a git ref |
| `live <dir>` | the same, plus a collector for live traffic |
| `security <dir>` | installed packages with known vulnerabilities (asks before it goes online) |
| `mcp` | server for AI tools |
| `help` | everything else |

## Find your way

The icons at the left are the places: **System** (how your apps and services connect), **Code**, **Problems**,
**Changes** and **Packs**. On the map, one click shows what a part is linked to, a double click opens it, and a right
click has the rest. In the diagram of a function, one click lights up everything before and after a box, and a double click
opens it.

| Key | Does |
| --- | --- |
| `Ctrl+P` or `/` | search parts, files and code |
| `Ctrl+Shift+P` | everything lay can do, by name |
| `Ctrl+F` | find a part on the map |
| `Ctrl+B`, `Ctrl+J` | side bar, panel with problems and details |
| `Ctrl+,` | settings |
| `Ctrl+K Ctrl+S` | all the keys |

## Desktop app

![The desktop app without a folder: a Welcome page with the last folders and a small picture of each map](docs/images/desktop.jpg)

Open a folder, or drop one on the window, and see the map without a terminal. Installers for Windows and Linux are on
[Releases](https://github.com/ShadowsKeep/lay/releases); they are not code-signed, so your system warns you
the first time. The macOS one is built apart and added to a release when it is ready; until then you can
[build it yourself](CONTRIBUTING.md). The app needs Node 22.12 or newer installed; if it does not find it, set
`LAY_NODE` to the full path of `node`. More in [the guide](https://github.com/ShadowsKeep/lay/wiki/Desktop-app).

Each release has a `SHA256SUMS` file to check a download against. The licences of what is inside the app
are in `THIRD-PARTY-NOTICES.txt`, in the `lay` folder of the app's files.

## VS Code

The extension in [vscode/](vscode/README.md) opens the map in a tab, lists what the current file uses and what
uses it, and connects Claude Code in one click. It is not on a marketplace yet; its guide says how to build it.

## Known vulnerabilities

Open **Security** in the bar of icons (key `4`), or ask in a terminal:

```sh
lay security path/to/your/project
```

![Security: the packages with known problems, the worst first](docs/images/security.jpg)

lay reads your lockfiles (npm, pnpm, yarn, bun, Composer) and looks the installed versions up at
[OSV](https://osv.dev) and [Packagist](https://packagist.org). [CISA](https://www.cisa.gov/known-exploited-vulnerabilities-catalog)
says which vulnerabilities are being exploited. The first time, lay says which names go to whom and asks you.
Nothing is sent before you answer yes. With your yes, an open page asks again once a day; that can be switched off. Packages that your settings or lockfile show to be private are not sent. A private package on the public npm registry
looks like any other: list it under `neverSend`.

You get malware first, then what is known to be exploited, then the rest by severity, each with the lowest
checked version that fixes it. What could not be checked is listed too. A problem that was not there at the last check is
marked NEW for a week, and one that is gone is listed for a month, with the reason. On the page you can snooze a package
until a day you choose: it comes back earlier when something new is known about it. A snooze counts on your computer only, so
CI still reports the finding.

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

Some packs come with lay, ready to add: **PHP and Laravel** (`php`), **Expo** (`expo`), **Supabase**,
**React Router**, **Shopify**, **Hono**, **Prisma** and **Mastra**. Each is added the same way:

```sh
lay kit add php
lay kit show php                        # read it, copy its sha256
lay kit trust php/php --sha256 <hex>
```

`expo` reads an app's settings, push, web pages, sign-in and the links from your back end into it.

Packs for other languages can use the parsers lay ships for PHP, Python, Ruby, Go, Java, C#, Rust and
Kotlin.

## Docs

- [Wiki](https://github.com/ShadowsKeep/lay/wiki): guides, for each place you can use lay
- [Security check](https://github.com/ShadowsKeep/lay/wiki/Security-check): what is asked, what is sent, and CI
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
