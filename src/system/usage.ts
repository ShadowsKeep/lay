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
`;
