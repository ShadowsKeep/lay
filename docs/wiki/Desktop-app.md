# Desktop app

The app shows your maps without a terminal. It needs [Node.js](https://nodejs.org) 22.12 or newer installed.

## Install

Once a version is released, download the file for your system from
[Releases](https://github.com/ShadowsKeep/lay/releases). Until then,
[build it yourself](https://github.com/ShadowsKeep/lay/blob/main/CONTRIBUTING.md).

| System | File |
| --- | --- |
| Windows | `.exe` installer |
| Linux | `.deb` or `.AppImage` |
| macOS (Intel and Apple Silicon) | `.dmg` |

The installers are not code-signed. Windows: choose "More info", then "Run anyway". macOS: move the app to
Applications and try to open it, then choose "Open Anyway" in System Settings, Privacy & Security. If macOS
says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/lay.app`.

If the app does not find Node, set `LAY_NODE` to the full path of `node`.

## Use

1. **Open a folder** (or drop one on the window), then **Scan and show**.
2. The list remembers your last eight projects, with a small picture of each map and what is broken. Click one
   to open it.
3. **Settings** on a row opens it, so you can add or remove a settings file, which can limit what is scanned.
   **Forget** only removes the row.
4. **Packs** imports and exports kits: see [Packs and kits](Packs-and-kits).
5. **Connect AI** shows the line that connects your AI tool: see [AI access](AI-access). On Linux this needs
   the `.deb`: an AppImage moves each time it runs.
6. **Project, Open in browser** shows the same map in your own browser, at `http://lay.localhost:<port>/`.
   Browsers know `.localhost` names without any set-up. The port is 4777, or the next free one.

A project you opened before shows its saved map at once while the files are read again; the page says
"updating" until that is done. To keep a big project from slowing the computer, lay runs below normal
priority and stops when it would use too much memory: see
[lay.config.json](https://github.com/ShadowsKeep/lay/blob/main/docs/PACKS.md#layconfigjson).
