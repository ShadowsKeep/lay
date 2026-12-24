# VS Code

The extension shows lay's map in a tab of VS Code, and what touches the file you are in. lay is inside it, so there is
nothing else to install.

It is not on a marketplace yet. You build it once, from the source.

## Install

You need VS Code 1.101 or newer, [Node.js](https://nodejs.org) 22.12 or newer and git.

```sh
git clone https://github.com/ShadowsKeep/lay.git
cd lay
npm ci
cd vscode
npm ci --ignore-scripts
npm run package
code --install-extension lay-0.5.1.vsix
```

The last line has the version in the name of the file: use the name that `npm run package` prints.

## Use

Open your project, and type one of these after `Ctrl+Shift+P`:

| Command | Does |
| --- | --- |
| `lay: Open map` | the map in a tab, dark or light as VS Code is |
| `lay: Show this file on the map` | picks the current file on the map |
| `lay: Connect Claude` | installs lay's Claude Code plugin, after showing you the commands |
| `lay: Restart` | starts lay again |
| `lay: Show log` | what lay said, for when something is wrong |

The **lay** view at the left lists what the current file uses, what uses it, and its problems. Click a row to go to the
line.

## Good to know

- It does not work in workspaces you have not trusted, or in virtual ones.
- A very large project can be more than VS Code can hold. The view says so. Use lay
  [in your browser](Web-browser) or the [desktop app](Desktop-app) for it.
- lay starts when you open its view or use one of its commands, and stops with the window.
