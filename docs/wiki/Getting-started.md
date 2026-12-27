# Getting started

You need [Node.js](https://nodejs.org) 22.12 or newer. Then choose one:

- **[Desktop app](Desktop-app)**: download it, open a folder. No terminal.
- **[In your browser](Web-browser)** with the [npm package](npm-and-terminal): the three steps below. Needs git too.
- **[VS Code](VS-Code)**: the map beside your code. You build the extension yourself for now.

## With npm, in your browser

About 3 minutes.

1. Install lay:

   ```sh
   npm install -g @shadowskeep/lay
   ```

2. Point it at a project:

   ```sh
   lay serve /path/to/your/project
   ```

3. Open the address it prints (normally `http://127.0.0.1:4777`).

In these guides `lay` is the installed package. To build it from the source, and for the example project:
[npm and the terminal](npm-and-terminal#from-the-source).

## The places

The icons at the left are the places. Press `/` to search all of them at once, or Ctrl+Shift+P for a list of
everything lay can do.

| Place | Shows |
| --- | --- |
| System | apps, services, datastores, outside services and the links between them; functions, routes and timers |
| Code | packages, folders, files and symbols, and what uses what; import cycles |
| Problems | unresolved imports and names, missing members, wrong calls, and what is wrong between the parts |
| Changes | what changed since a git ref (start with `serve <dir> --diff <ref>`) |
| Packs | what lay can read, and what it found with it |

In a list, click a row to see its code under the list, and double click to go to the map. The side bar has the filters.
On the map, click a part to see its links in the panel, double click to open it, and right click for the rest. In the
diagram of a function or route, one click lights up everything before and after a box, and a double click opens it. Every
map is moved by dragging, zoomed with `Ctrl` and the wheel or `=` and `-`, and fitted with `F`. Below the
places are **Connect AI** (the commands for your assistant) and the wheel, for Settings and the list of keys.

## The window

It works like VS Code.

- **Tabs**: a page opens in one tab that the next page takes over; its title is in italics. A double click keeps it.
- **Side bar** (`Ctrl+B`): the parts as a tree, and check boxes for what the map shows.
- **Panel** (`Ctrl+J`): the details of what you picked, the problems by file, and live calls.
- **Search** (`Ctrl+P`): parts, files and code. Type `>` for commands.
- **Keyboard**: arrows go through every list, and typing the first letters of a name goes to it. `Shift+F10` opens the
  menu of a right click. On a map, `+` and `-` zoom and `F` fits it to the window. `Ctrl+K Ctrl+S` lists all keys.
- **Settings** (`Ctrl+,`): colours, tabs, what the maps start with. They are saved at once. lay is dark or light as your
  computer is, until you choose one.

## Large repositories

The first scan reads everything. To scan only the part you care about, add a `lay.config.json` with `include`
and `exclude` lists. See
[lay.config.json](https://github.com/ShadowsKeep/lay/blob/main/docs/PACKS.md#layconfigjson).

## Where the results go

Into `~/.lay/projects/<name>-<hash>/`. lay writes nothing into your project.
