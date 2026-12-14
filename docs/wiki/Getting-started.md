# Getting started

You need [Node.js](https://nodejs.org) 22.12 or newer and git. About 3 minutes.

1. Get lay and build it:

   ```sh
   git clone https://github.com/ShadowsKeep/lay.git
   cd lay
   npm ci
   npm run build
   ```

2. Point it at a project:

   ```sh
   node dist/cli.js serve /path/to/your/project
   ```

3. Open the address it prints (normally `http://127.0.0.1:4777`).

To try it on the example that ships with lay, use `examples/system-demo` as the project.

## The tabs

| Tab | Shows |
| --- | --- |
| Map | packages, folders, files and symbols, and what uses what |
| Broken | unresolved imports and names, missing members, wrong calls |
| Table, Flow, Summary, Cycles | the same model, sliced differently |
| Diff | what changed since a git ref (start with `serve <dir> --diff <ref>`) |
| System | apps, services, datastores, outside services and the links between them |

## Large repositories

The first scan reads everything. To scan only the part you care about, add a `lay.config.json` with `include`
and `exclude` lists. See
[lay.config.json](https://github.com/ShadowsKeep/lay/blob/main/docs/PACKS.md#layconfigjson).

## Where the results go

Into `~/.lay/projects/<name>-<hash>/`. lay writes nothing into your project.
