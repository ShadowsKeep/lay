# lay for VS Code

See how your apps and code connect, with a file and line behind every link.

- **Open Map** shows lay's map in a tab, dark or light as VS Code is when it opens. It has the places, the side bar and
  the panel of lay's own window, without what VS Code already shows.
- **Security** on that map lists installed packages with known vulnerabilities. It asks you before it goes online
  ([what is sent](https://github.com/ShadowsKeep/lay/blob/main/docs/SAFETY.md#lay-security-asks-online-after-a-yes)).
- **The lay view** lists what the current file uses, what uses it, and its problems. Click a row to open the line.
- **Show This File on the Map** selects the current file on the map.
- **Connect Claude** installs lay's Claude Code plugin, after showing you the commands.

lay is inside the extension. It reads your project on your machine, writes its results to `~/.lay`, and never
runs your code. Nothing is sent anywhere, except by Security after your yes. It starts when you open the lay view or run a lay command, and stops with the window.

## Connect Claude needs

Claude Code, Node 22.12 or newer with `npx`, and `git`.

## Limits

- Not available in untrusted or virtual workspaces.
- Very large projects can be more than VS Code's own Node can hold. The view says so; run lay from npm then:
  `npm install -g @shadowskeep/lay`.

## Build it yourself

From the repository root:

```
npm ci
cd vscode
npm ci --ignore-scripts
npm run package
code --install-extension lay-0.7.0.vsix
```
