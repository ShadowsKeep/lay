# Packs and kits

A **pack** teaches lay a framework or library: which parts it has and how they connect. Some are built in.
A **kit** is one file holding packs (and a few settings) that you can give to someone else.

## Share

```sh
node dist/cli.js kit export --from path/to/project --name my-stack --out my-stack.laykit.json
```

## Use one

```sh
node dist/cli.js kit import my-stack.laykit.json --dry-run   # look first
node dist/cli.js kit import my-stack.laykit.json
node dist/cli.js kit list
```

Installed kits apply to every project you scan. `--no-installed-packs` turns them off for one run.

## Code in a kit

Rule packs are data and are on once imported. Packs written in JavaScript are **off** until you allow them:

```sh
node dist/cli.js kit show my-stack                            # read the code and copy its sha256
node dist/cli.js kit trust my-stack/node-cron --sha256 <hex>
```

Allowed code has full access to your computer, so read it first. If the file changes, it is off again.

The desktop app can export, import and allow kits from its **Packs** page.

Writing a pack: [docs/PACKS.md](https://github.com/ShadowsKeep/lay/blob/main/docs/PACKS.md).
