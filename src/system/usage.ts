/** `lay kit`'s part of `lay help`, also printed by `lay kit help`. */
export const KIT_USAGE = `  lay kit list | show <kit> | remove <kit>
  lay kit import <file> [--dry-run] [--replace]
  lay kit library  |  lay kit add <name> [--dry-run] [--replace]     the packs lay ships, such as PHP
  lay kit export [<pack>...] [--from <dir>] [--config <file>] [--settings] [--name <kit>]
                 [--description <text>] [--out <file>]
  lay kit trust <kit>/<pack> --sha256 <hex>  |  lay kit untrust <kit>/<pack>
      share packs as one file, and use packs others shared (--json on each). An imported kit applies to
      every scan until removed; --no-installed-packs (scan, serve, watch, system, packs, test, live,
      ingest) leaves them out for one run. Its code packs run only after "lay kit trust" with the hash
      "lay kit show" prints, and then with full access to your machine.
`;

/** The System layer's part of `lay help`. Kept apart so that reading it loads nothing else. */
export const SYSTEM_USAGE = `  lay system [dir] [--json] [--config <file>] [--out <dir>] [--exclude <x>]... [--only <pack>]...
      how the code runs and connects (services, functions, routes, data, external services): a summary,
      or the whole System model with --json; also written to <out>/system.json
  lay packs [dir] [--json] [--config <file>]
      which framework packs apply to this repo, what each found, and why the others did not apply
  lay test [dir] [--json] [--config <file>]
      check the connections declared in lay.ts files and @lay comments against the code;
      exit 0 all pass, 1 failures or no map files, 2 could not run
  Code packs (lay-packs/*.mjs, "packs" modules) are code from the project and run only with
  --local-packs (scan, serve, watch, system, packs and test); JSON and declarative packs always load.
  --no-local-packs loads no local packs at all.
${KIT_USAGE}`;
