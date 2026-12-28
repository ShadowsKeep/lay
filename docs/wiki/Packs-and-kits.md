# Packs and kits

A **pack** teaches lay a framework or library: which parts it has and how they connect. Some are built in.
A **kit** is one file holding packs (and a few settings) that you can give to someone else.

## Ready packs

Some packs come with lay. In the desktop app, with no folder open, click **Packs** at the left and
**Add** under **Library**, then read and allow the code. From a terminal:

```sh
lay kit library
lay kit add php
lay kit show php                        # read the code and copy its sha256
lay kit trust php/php --sha256 <hex>
```

`php` reads PHP and Laravel projects: routes, pages, data, jobs, the schedule, outside services and
settings.

`expo` adds what the built-in router pack leaves out of an Expo app: its settings and build profiles,
push, the web pages it opens, sign-in and the links from your back end into it. Add it the same way.

For a web stack there are six more, added the same way:

- `supabase`: tables, database and edge functions, buckets, and what the code reads and writes
- `react-router`: pages, layouts, loader and action routes, and the links between them
- `shopify`: app addresses, webhooks, extensions and Admin GraphQL
- `hono` and `mastra`: server routes; agents and their tools
- `prisma`: the models of the schema and what the code reads and writes

## Share

```sh
lay kit export --from path/to/project --name my-stack --out my-stack.laykit.json
```

## Use one

```sh
lay kit import my-stack.laykit.json --dry-run   # look first
lay kit import my-stack.laykit.json
lay kit list
```

Installed kits apply to every project you scan. `--no-installed-packs` turns them off for one run.

## Code in a kit

Rule packs are data and are on once imported. Packs written in JavaScript are **off** until you allow them:

```sh
lay kit show my-stack                            # read the code and copy its sha256
lay kit trust my-stack/node-cron --sha256 <hex>
```

Allowed code has full access to your computer, so read it first. If the file changes, it is off again.

The desktop app does the same at **Packs**, when no folder is open: **…** above the list has **Import a Kit** and
**Save a Kit from a Folder**, and a click on a kit shows its code.

Writing a pack: [docs/PACKS.md](https://github.com/ShadowsKeep/lay/blob/main/docs/PACKS.md).
