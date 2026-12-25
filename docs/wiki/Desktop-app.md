# Desktop app

The app shows your maps without a terminal. It needs [Node.js](https://nodejs.org) 22.12 or newer installed.

## Install

Download the file for your system from [Releases](https://github.com/ShadowsKeep/lay/releases). The installers are not
code-signed, so your system warns you the first time. `SHA256SUMS` on the same page lets you check a download.

### Windows

1. Download the `.exe` and open it.
2. When Windows warns you, choose "More info", then "Run anyway".

### Linux

- Debian and Ubuntu: download the `.deb` and install it with `sudo apt install ./<the file>`.
- Others: download the `.AppImage`, allow it to run with `chmod +x <the file>`, and open it. **Connect AI** needs the
  `.deb`, because an AppImage moves each time it runs.

### macOS

The `.dmg` is built apart from the others and added to a release when it is ready. If the newest release has none,
[build it yourself](https://github.com/ShadowsKeep/lay/blob/main/CONTRIBUTING.md).

1. Move the app to Applications and try to open it.
2. Choose "Open Anyway" in System Settings, Privacy & Security.
3. If macOS says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/lay.app`.

### All systems

If the app does not find Node, set `LAY_NODE` to the full path of `node`.

## Use

The app starts as VS Code does: a **Welcome** page, and no folder open.

1. **Open Folder** in the side bar or the File menu, or drop a folder on the window. lay reads it and shows the map.
   The page says how far it is, and **Stop** ends it.
2. **Recent** on the Welcome page has your last folders, and **Last Scans** a small picture of each map with what is
   broken. File, **Open Recent** (`Ctrl+R`) has them too.
3. A right click on a recent folder opens it with a settings file, which can limit what is scanned, or without one, and
   removes it from the list. lay remembers the settings file for the next time.
4. **File** also has **Scan Again**, **Close Folder** and **Open in Browser**, which shows the same map in your own
   browser at `http://lay.localhost:<port>/`. Browsers know `.localhost` names without any set-up. The port is 4777, or
   the next free one.
5. With no folder open, **Packs** at the left has your kits and the ones that come with lay: see
   [Packs and kits](Packs-and-kits). **Connect AI** has the line that connects your AI tool: see [AI access](AI-access).

Closing the last tab brings you back to **Welcome** with the folder still open: go on from there, open another folder, or
choose **Close Folder**.

`Ctrl+Shift+P` lists everything the app can do. On macOS and Linux the system's own title bar and menu stay above the
window.

A project you opened before shows its saved map at once while the files are read again; the page says
"updating" until that is done. To keep a big project from slowing the computer, lay runs below normal
priority and stops when it would use too much memory: see
[lay.config.json](https://github.com/ShadowsKeep/lay/blob/main/docs/PACKS.md#layconfigjson).
