/** The live layer's part of `lay help`. Kept apart so that reading it loads nothing else. */
export const LIVE_USAGE = `Live traffic:
  lay live [dir] [--listen host:port] [--token T] [--source name]... [--out dir] [--config f]
      Receive runtime traffic and show it in the workbench. Non-loopback --listen needs a token.
  lay live env [--shell bash|powershell|cmd] [--listen host:port] [--local-packs]
      Print the lines that make Node processes started from this shell report to lay.
  lay live run [--listen host:port] [--local-packs] -- <command...>
      Run a command with lay's capture preload appended to NODE_OPTIONS.
      --listen (env and run): where lay listens, when it is not at LAY_URL or http://127.0.0.1:4777.
  lay live pull [dir] --source <name> [--window 24h] [--out dir] [--config f]
      Fetch once from a pull source (for example twenty).
  lay ingest <file> --format traefik|nginx|caddy|ndjson|otlp [--project dir] [--service name] [--out dir]
             [--config f] [--follow]
      Import access logs, envelope files or OTLP JSON. Importing a file twice adds nothing. --project names
      the folder lay reads (default: the current one); --out has to be outside it.
  lay test --live [dir] [--window 24h | --since <iso>] [--strict] [--require-observable] [--all] [--json]
      Check lay.ts live assertions against what was seen. Exit 1 when one fails, or when the map cannot
      be tested (no map file, no checkable connection, an unknown name, nothing marked live).
      --window: default the longest period the map names, else 1h.
  lay serve and lay watch show what was received, and accept traffic on their own port
  (set LAY_URL to it when it is not 4777).
  lay live, live pull, ingest and test --live also take --local-packs: without it no code from the
  project runs, neither code packs nor a --source / "live.sources" module. A project's own lay.config.json
  cannot set "live.tokenEnv" or make the proxy source listen beyond this machine, and the variables it names
  for the Twenty URL and key have to start with LAY_ or TWENTY_ (not LAY_TOKEN or LAY_URL). A file named with
  --config has no such limits.
  For live env and live run, --local-packs preloads the project's own lay-map instead of lay's, and lets
  live run take a program of the project (node_modules/.bin, for instance) by its bare name.
`;
