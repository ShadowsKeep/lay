# Changelog

## 0.1.1 (2026-12-15)

- A project you opened before shows its saved map at once while the files are read again; the page says "updating" until that is done.
- Project menu: "Open in browser" shows the map at `http://lay.localhost:<port>/`.
- Guards against overloading the computer: a memory ceiling (`LAY_MAX_MEMORY_MB`), a lower priority while reading the code (`LAY_PRIORITY=normal` turns it off), a limit on source files per scan (`maxFiles`), and a limit on parts drawn in the map, with "show more".
- `ignorePackages` in `lay.config.json`: packages that are never marked as broken, npm or your own workspace packages.

## 0.1.0 (2026-12-14)

- Code map with evidence for every relation, broken links, and table, flow, summary, diff and cycle views.
- System map: how apps, services, datastores and outside services connect. Framework support comes from packs.
- `lay.ts` user maps that work like an end-to-end test.
- Live traffic from your own apps and logs.
- Kits: export and import packs. Imported code stays off until you trust it by its hash.
- AI access: `lay mcp` (an MCP server that never changes your code) and a skill.
- Desktop app for Windows, Linux and macOS, with a project list, packs and AI setup.
