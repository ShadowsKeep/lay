# Live traffic

The System map shows what the code **says** connects. Live traffic shows what **actually fired**: how often,
how slow, how often it failed, and which traffic has no matching code. It is an overlay; static evidence is
never changed or replaced.

The implementation contract is `src/live/types.ts`.

## Quick start (a Node service)

The capture preload and the browser client come in the `lay-map` package. It is not on npm yet. Add it to
your project as a dev dependency from a lay checkout:
`npm install --save-dev /path/to/lay/packages/lay-map`.

`lay` on this page is short for `node /path/to/lay/dist/cli.js`.

```sh
lay live .                          # workbench + collector on http://127.0.0.1:4777
lay live run "--" npm run dev       # in a second terminal: your app, with the capture preload
```

Keep the quotes around `"--"`: PowerShell can swallow a bare one.

`lay live` prints the URL it really listens on. If 4777 is taken it moves to the next port, and clients still
pointed at 4777 send nothing to lay.

`lay serve` and `lay watch` show the same live data (on the System map, and as a list under Live Calls in the panel) and
accept traffic on their own port. `lay live` is only needed for sources (`--source` or `live.sources`) or a
second listener (`--listen`). Everything received is kept in the `live/` folder of the project's output folder
(by default `~/.lay/projects/<folder name>-<hash>/`, outside the project; see [SAFETY.md](SAFETY.md)), whichever command
received it, so traffic from `lay ingest` or `lay live pull` shows up too.

`lay live run` appends `--require "<abs path>/lay-map/runtime/register.cjs"` to `NODE_OPTIONS`: the copy that
ships with lay, or with `--local-packs` the one your project has installed. To set it up
yourself, `lay live env` prints the exact lines for bash, PowerShell or cmd. Use the absolute path with forward
slashes: a bare `lay-map/register` stops `node` from starting in any directory that cannot resolve it.

`lay live run` looks a bare program name up on `PATH` only. Write `./name` for a program in the current folder.
A program of the project that `PATH` leads to (`node_modules/.bin` inside `npm run`, say) needs
`--local-packs` or its written path: `lay live run "--" ./node_modules/.bin/vite`.

On Windows, what that program starts in turn is found the way the shell does it, the current folder first: a
global tool's `.cmd` shim that calls plain `node` runs a `node.cmd` in the project, with lay or without it.
Set `NoDefaultCurrentDirectoryInExePath=1` to turn that off.

| Variable | Meaning | Default |
| --- | --- | --- |
| `LAY_URL` | collector | `http://127.0.0.1:4777` |
| `LAY_TOKEN` | sent as `x-lay-token` | none |
| `LAY_SERVICE` | who is reporting | nearest `package.json` name |
| `LAY_FILE` | append to a file instead of sending | off |
| `LAY_SAMPLE` | fraction to record (0..1) | 1 |
| `LAY_DISABLE=1` / `LAY_DEBUG=1` | off / verbose | |

The preload captures `fetch`, `http`/`https` (so axios and most SDKs) and inbound server requests. It does not
capture database drivers, Redis, gRPC or raw sockets, and it never adds headers to your requests.
Give each process of a package (web, worker) its own `LAY_SERVICE`, or preload all of them.

## Reading the result

- **Observed** link: count, errors, p95, last seen.
- **Inferred** link: only one thing could have caused it (for example a function with a single trigger ran).
- **Shared** link: traffic was seen between the two ends, but lay cannot tell which of several callers made it.
- **Live only** link: it happened, and no code lay scanned explains it.
- **Silent** link: never seen, although a source that would have seen it was running.
- **Not observable**: nothing that was running could have seen it. This is never reported as "did not happen".

Issues added by the live layer:

| Issue | Severity | Meaning |
| --- | --- | --- |
| `live/unmodeled-connection` | warn | traffic with no static link: unscanned code, another language or a missing pack |
| `live/unknown-endpoint` | warn | requests to a path that no endpoint declares (a webhook set to a wrong URL, say) |
| `live/error-rate` | warn | more than 5% errors over at least 20 calls (configurable) |
| `live/silent-link` | info | a link that never fired while it was fully observable |

On the page, **Live Calls** in the panel lists the last calls. A click on one picks its part or its link on the map, and
says why when it has no place there. A service is known by its own name, or by the name in the `package.json` of the app
it is built from.

Traffic lay cannot attribute is listed as **unmatched**, with the reason and the candidates. It is not dropped
and not guessed.

### When links show as unknown

A link with no traffic is only called **silent** when lay could have seen it. If traffic arrived that lay could
not place, every link it might have belonged to is shown as **not observable** (unknown) instead:

- **Ambiguous**: a host name, or a reporter name, fits more than one node (two compose services called
  `server`, say). The traffic is listed under unmatched with the candidates.
- **Unmapped**: a host lay does not know (your server's public domain, or a URL built from a variable lay
  could not resolve). The traffic is drawn as a live only link to that host.

Name the host or the reporter in `lay.config.json`:

```json
{
  "live": {
    "hosts": { "api.example.com": "api", "server:3000": "server" },
    "services": { "my-worker": "worker" }
  }
}
```

A key under `hosts` is `host` or `host:port`. A value is a node name or a node id (`lay system --json` lists
both). Restart `lay serve` or `lay live` after editing: the mapping is read at start.

## Privacy

Recorded, per request or run: time, reporter name, kind, method, host and port, a **normalized** path or route
template, status, duration, an error code or class name, trace ids, and a few fixed fields (function name, app,
trigger type, object name, event name, previous screen, a recognized webhook sender such as `stripe`).

Never recorded: request or response bodies, headers, cookies, query strings, URL credentials, client IP
addresses, user ids, User-Agent strings (reduced to a sender name where it is read, then discarded), error
messages, log text or record field values.

Paths are normalized in your process before anything is sent, and again by the collector:
`/users/john-smith/orders/8f14e45f-...?token=x` is stored as `/users/:id/orders/:id`. UUIDs, numbers, emails,
prefixed ids (`cus_...`), tokens, dates and webhook secrets are replaced.

Limits you should know:

- A fixed part of your own routes that looks like an id or a secret (`/users/password`) may be replaced too.
  lay then treats links to that route as not fully observable instead of calling them silent.
- Normalization is pattern based. A name or a letters-only secret under an unlisted segment
  (`/team/john-smith`) can survive. Check `/api/live/recent` before sharing an output folder's `live/`, and add
  endpoints to the code model so that route templates are used.
- Host names are kept, and a subdomain can identify a tenant. Use `live.ignore.hosts` to drop one.
- Data stays on your machine in the output folder's `live/`, kept 14 days. Delete the folder to erase it.
  Old days are deleted when new traffic is written, and only the day files lay wrote.
- The collector listens on `127.0.0.1`. Listening elsewhere requires a token, and that listener accepts data
  only: it serves neither the workbench nor the recorded traffic.
- lay does not encrypt the connection. For anything that crosses a network you do not control, use a tunnel
  (SSH, Tailscale) or copy files instead.

## Setup recipes

### Web app: Astro, Vite, Next.js

Server side (SSR, API routes, dev server): the Node recipe above.

Browser side, Vite or Astro, one line of dev config and no app source:

```js
// astro.config.mjs
import { layVite } from 'lay-map/vite';
export default { vite: { plugins: [layVite({ service: 'site' })] } };
```

The plugin only runs under the dev server (`apply: 'serve'`), so production builds contain nothing of it.

Next.js, or any other bundler, needs a guarded dynamic import in client code:

```ts
if (process.env.NODE_ENV !== 'production') {
  import('lay-map/web').then((lay) => lay.installLay({ service: 'web', runtime: 'browser' }));
}
```

(Next.js has not been tested yet.) A browser app with server rendering needs **both** the preload and the
browser client before lay will call one of its links silent.

### Expo / React Native

React Native is not zero-change: add a guarded `require` in your root layout.

```tsx
if (__DEV__) {
  require('lay-map/web').installLay({ service: 'mobile', runtime: 'mobile' });
}
```

Screen changes with Expo Router, using route templates so no ids are recorded:

```tsx
function LayRouteProbe() {
  const segments = useSegments();
  useEffect(() => {
    if (__DEV__) require('lay-map/web').recordNavigation('/' + segments.filter((s) => !s.startsWith('(')).join('/'));
  }, [segments]);
  return null;
}
```

Never use a static or bare `import 'lay-map/web'`: it would ship to production.

Reaching your computer from a device:

| Device | What to do |
| --- | --- |
| iOS simulator, web | nothing |
| Android emulator or USB phone | `adb reverse tcp:4777 tcp:4777` |
| phone or tablet on Wi-Fi | `lay live --listen 0.0.0.0:4778 --token ...` and `url: 'http://<pc-ip>:4778', token: '...'` |

(Device setups have not been tested yet.)

### A Twenty deployment (no app code changes)

Check the server version first. The details below are for Twenty 2.x; 1.16 differs.

The `twenty` adapter reads run records your apps already write (error ledgers, process heartbeats, stored
webhook events) through the GraphQL API (`POST <url>/graphql`), asking only for record id, function name,
time, status, duration, trigger and event type. These queries never ask for people's names, messages or
payloads.

**Steps you perform** (lay never changes your server):

1. Create a dedicated API key with a role that can read those app log objects and nothing else.
2. In the terminal where you run lay, set `LAY_TWENTY_URL` and `LAY_TWENTY_KEY` (or `TWENTY_API_URL` /
   `TWENTY_API_KEY`). Do not put the key in `lay.config.json`. For other variable names set
   `live.twenty.urlEnv` and `keyEnv`; see [Configuration](#configuration) for which names are taken.
3. Run `lay live --source twenty` to poll, or `lay live pull --source twenty --window 24h` once.
4. Optional: copy the reverse proxy's access log to your machine and import it (below). With Traefik, use the
   JSON access log, if access logging is on.

By default it reads `jobHeartbeats`, `jobLogs` (error rows), `errors`, `logs`, `paymentEvents` (webhook
rows), `phoneEvents`, and each `<x>ErrorLog` or `<x>Heartbeat` object your scanned apps define. Add others with
`live.twenty.objects` (`replaceDefaults: true` reads only yours). `live.twenty.writeObjects:
[{ "singular": "person", "plural": "people" }]` records which app last changed records of an object; the key
needs read access to it. Runs that no app owns are reported as `twenty`, the Twenty node itself.

Twenty allows a workspace 100 API requests a minute by default, shared by all its keys. lay sends one request
at a time and at most 20 a minute. By default it polls every 300 s and reads up to 5 pages of 60 records per
object (`pollSeconds`, `maxPages`, `pageSize`), so a large one-off pull takes minutes.

Optional, for live function logs of chosen functions (`live.twenty.subscribeFunctions`): the key's role also
needs the **Workflows** permission, which allows managing workflows too, not just watching. Only the fact that
a function ran is recorded; log text is thrown away. `subscribeFunctions` lists function universal
identifiers. A run killed by its timeout is not published by Twenty, so it looks like silence, and run status
is not read, so published runs count as successful: failures come from the ledgers.

What each source can tell you:

| Source | Shows | Can prove "did not run"? |
| --- | --- | --- |
| error ledgers | failures | no |
| process heartbeats | latest run per function | no |
| stored webhook events | deliveries your app processed | no |
| function log subscription | every run of the chosen functions while connected | yes, for those |
| access log | every public HTTP call to `/s/...` routes | yes, for calls from outside |

Not visible without code changes: which external API a given function called, which object a function read,
which function (rather than which app) wrote a record, and successful cron or database-event runs of apps that
keep no heartbeat and that you do not subscribe to. Twenty runs app functions in child processes with
`NODE_OPTIONS` removed, so the Node preload on the server does not see inside them.

#### Turning on capture for a self-hosted server

The adapter above needs no change to the server. To also see the requests the server itself receives (including
the public `/s/...` routes of your apps) and the calls its own process makes, load the preload in the server
container. This is **your** change to your deployment. Try it on a staging copy first.

1. Copy `register.cjs` and `normalize.cjs` from lay's `packages/lay-map/runtime` into a folder next to your
   compose file, `lay-capture/runtime`, and create `lay-capture/out` (the container user must be able to write
   to it).
2. Add this to the `server` service (and to `worker`, with `LAY_SERVICE: twenty-worker` and its own `LAY_FILE`,
   to see that process too). If `NODE_OPTIONS` is already set there, append the `--require` to it.

```yaml
services:
  server:
    environment:
      NODE_OPTIONS: --require /lay/register.cjs
      LAY_SERVICE: twenty-server
      LAY_FILE: /lay-out/server.ndjson
    volumes:
      - ./lay-capture/runtime:/lay:ro
      - ./lay-capture/out:/lay-out
```

3. Recreate the container, use the system, then copy the file to your computer and import it:
   `lay ingest server.ndjson --format ndjson`.
4. Remove those lines and recreate the container when you are done: the file is not rotated.

For a server running in Docker on your own computer you can send directly instead of writing a file: replace
`LAY_FILE` with `LAY_URL` and `LAY_TOKEN` as described under Containers below.

The preload records the fields listed under Privacy and nothing else. It does not see inside app functions:
Twenty runs them in child processes with `NODE_OPTIONS` removed.

Do **not** turn on `EVENT_SINKS=console` to get traffic for lay. It prints record data into your container
logs: for objects with audit logging, each create, update, delete and restore is written as JSON with the
record values and the user id, and function log lines are printed as they are. lay reads none of it.

Tell lay which process serves the app routes:

```json
{
  "live": {
    "services": {
      "twenty-server": { "node": "twenty-server", "serves": ["twenty:*"] },
      "myproject-twenty-server-1": "twenty-server"
    },
    "hosts": { "crm.example.com": "twenty-server" }
  }
}
```

`node` is the name of the server in your own compose file (often `server`, not `twenty-server`). Use `serves`
for the routes. Do not map `node` to the Twenty system itself, or lay would believe the server process can see
calls made inside function child processes. The `live.services` entries are for the preload and the access log;
the `twenty` adapter reports under each app's name.

### Rails, WordPress, Python and other languages (OpenTelemetry)

lay accepts OTLP over HTTP (protobuf or JSON). gRPC is not supported.

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4777
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_SERVICE_NAME=shop-rails
OTEL_TRACES_EXPORTER=otlp
OTEL_METRICS_EXPORTER=none
OTEL_LOGS_EXPORTER=none
# only for a token-protected listener:
OTEL_EXPORTER_OTLP_HEADERS=x-lay-token=YOUR_TOKEN
```

The variables are not enough on their own; each language needs its OpenTelemetry packages (general
OpenTelemetry setup, not tested with lay):

- **Rails**: gems `opentelemetry-sdk`, `opentelemetry-exporter-otlp`, `opentelemetry-instrumentation-all` in
  the development/test group, plus a short initializer calling `OpenTelemetry::SDK.configure { |c| c.use_all }`
  in those environments only.
- **WordPress / PHP**: the `opentelemetry` PECL extension, the Composer SDK, OTLP exporter and WordPress
  auto-instrumentation packages, and `OTEL_PHP_AUTOLOAD_ENABLED=true`, on a development site.
- **Python**: `opentelemetry-distro` and run with `opentelemetry-instrument`. Set the protocol: its default
  is gRPC.

Only HTTP server and client spans are read, and from them only the fields listed under Privacy. An OTLP app
may sample, so these traces can show that something happened but never that it did not.

### Containers

A container cannot rely on `127.0.0.1` reaching your computer. Start `lay live --listen 0.0.0.0:4778` with
`LAY_TOKEN` set, and give the container `LAY_URL=http://host.docker.internal:4778` (or the OTLP endpoint) and
the same token. Make sure your firewall does not expose that port further than you intend.

### Importing access logs

```sh
lay ingest access.log.json --format traefik
lay ingest access.log      --format nginx --service shop-web
lay ingest caddy.log       --format caddy
```

Run it in the project folder, or name the project with `--project <dir>`.
Add `--follow` to keep reading. Importing the same file again does not count it twice. The nginx combined
format has no host or duration and needs `--service`. Map router names to services with `live.services`.

The **log file itself** still contains IP addresses and query strings. lay does not read them into its data,
but treat your copy of the file as sensitive and delete it when done. A proxy log only sees calls that pass
through the proxy, not calls between containers.

### Proxy (last resort)

The optional `proxy` source records only host and port of outgoing connections, for processes you cannot
preload (set `HTTP_PROXY`, `HTTPS_PROXY`, `NODE_USE_ENV_PROXY=1` and `NO_PROXY=localhost,127.0.0.1,...`). It
counts connections, not calls. If it stops, outgoing requests of those processes fail, so do not use it in
production.

Turn it on with `"sources": [{ "use": "proxy", "options": { "service": "shop-api" } }]` under `live`, and
point the two proxy variables at `http://127.0.0.1:4788`.

## Testing live connections

Mark assertions in `lay.ts` (the syntax needs the matching map pack and `lay-map` version):

```ts
import { defineMap } from 'lay-map';

export default defineMap({
  live: { window: '24h' }, // default period for live assertions in this file
  links: [
    { from: 'Stripe', to: '/webhooks/stripe', live: true },
    { from: 'shop-api', to: 'Stripe', live: { within: '1h', minCount: 1 } },
  ],
  flows: [{ name: 'checkout', steps: ['mobile', '/api/checkout', 'Stripe'], live: true }],
});
```

`from` and `to` are satisfied by anything inside them: an app is satisfied by any of its functions. A proxy
connection on its own never passes an assertion.

```sh
lay test --live --window 24h
```

Each assertion is one of:

- **pass**: it was observed, recently and often enough.
- **fail**: it was not, although it was fully observable for at least 90% of the period.
- **unobservable**: lay could not have known, with the reason (source not running long enough, only error
  ledgers, several possible callers).
- **skip**: an optional link with no traffic.

Add `--require-observable` to fail on unobservable too, `--strict` to reject inferred traffic, and `--all` to
check every declared link.

### When it fails

A live run is a test of the map, so it does not pass where the map cannot be tested.

| Exit code | When |
| --- | --- |
| 0 | nothing failed and there is no map problem (unobservable assertions are allowed) |
| 1 | an assertion failed |
| 1 | with `--require-observable`, an assertion is unobservable |
| 1 | a map problem, listed under "map problems (these fail the run)" |
| 2 | lay could not run the test: the map pack is disabled in the config, the scan failed, or a wrong option |

Map problems:

- no `lay.ts` or `*.lay.ts` map file and no `@lay` comment;
- a map that declares no connection that can be checked (an empty file, `links: []`);
- an unknown name, even when the other links are fine;
- a link, flow or declaration that cannot be read, or a link whose two ends are the same node;
- a map file in a routing folder;
- nothing marked live (add `live: true`, or run with `--all`);
- every live assertion optional and without traffic;
- the map check itself crashed (listed as `(map pack)`).

`--all` does not turn a missing or empty map into a pass. A connection that is only missing from the code is not
a map problem: the traffic decides it. Warnings are printed under "map warnings" and do not fail the run.

### In CI

No collector process is needed:

```sh
export LAY_FILE="${RUNNER_TEMP:-/tmp}/lay-traffic.ndjson"
START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
lay live run "--" npm run test:e2e
sleep 1
END=$(date -u +%Y-%m-%dT%H:%M:%SZ)
lay ingest "$LAY_FILE" --format ndjson
lay test --live --window "$START..$END" --require-observable
```

The window ends when the tests end, so the time spent importing and scanning does not count against coverage.
Coverage counts from the moment your app started capturing: if it starts late in a short run, an assertion
with no traffic is reported as unobservable rather than failed. Both make the command fail here.

The app under test must exit normally, or be stopped at least a second after its last request: events are
written every second, and a killed process loses the unwritten ones.

## Configuration

`lay.config.json`, all optional:

| `live.` key | Purpose |
| --- | --- |
| `services` | reporter or log router name -> System node (`serves` adds inbound routes) |
| `hosts` | `host` or `host:port` -> System node |
| `servedPrefixes` | URL prefix per pack (default `{ "twenty": "/s" }`) |
| `ignore` | `hosts`, `paths`, `services` to drop |
| `sources` | extra collectors, including your own modules |
| `origins`, `allowedHosts`, `tokenEnv` | listener access |
| `retentionDays`, `errorRate`, `minCoverage` | storage and thresholds |
| `keepSegments`, `capabilityHosts` | normalization adjustments |
| `twenty` | env var names (`urlEnv`, `keyEnv`), extra object mappings, subscriptions |

The project's own `lay.config.json` cannot name the token variable or open the proxy to other computers:
`live.tokenEnv`, and a `proxy` source that listens beyond this computer, take effect only from a file named
with `--config`. Without it lay says so on stderr, takes the token from `--token` or `LAY_TOKEN`, and does not
start that proxy.

The Twenty API key is sent to the Twenty URL, and both come from environment variables. So from the project's
own file, `urlEnv` and `keyEnv` are taken only when they start with `LAY_` or `TWENTY_`. `LAY_TOKEN` and
`LAY_URL` are lay's own and are not taken either. This holds for `live.twenty` and for the options of a
`twenty` entry in `live.sources`. Any other name is ignored with a warning, and lay reads the default
variables. A file named with `--config` may name anything.

### Your own source

A module that default-exports `{ name, description, start(ctx, sink) }` or `{ ..., pull(ctx, window) }`,
listed in `live.sources` or given with `--source`. It emits observations, which are normalized like any other,
and coverage claims that say what it could see. It is code from a file, so lay runs it only with
`--local-packs` (`lay live` and `lay live pull`, the two commands that run sources); without the flag one line
names the module that was not run. It runs with your permissions, so only add code you trust. `--local-packs`
also runs the project's code packs, here and in `lay ingest`, `test --live`, `serve` and `watch`.

## Why this is ignored by your build

- `lay-map` is a **dev dependency**. `lay.ts` files are read by lay as text and are never imported by your app.
  A plain `tsc` build still compiles one that your `tsconfig.json` includes: see [USER-MAP.md](USER-MAP.md).
- The Node preload is added at run time through `NODE_OPTIONS`. No source file imports it.
- The browser and React Native client is only reached through a `__DEV__`, `import.meta.env.DEV` or
  `NODE_ENV` guard with a dynamic `require`/`import`, which bundlers remove from production builds. The Vite
  plugin applies only to the dev server.
- lay's output is kept outside the project.

Check once for your bundler: search the production bundle for `x-lay-token`. It should not be there.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| nothing arrives | the URL `lay live` printed; `LAY_DEBUG=1`; was the preload applied to the process that does the work |
| `403` | the Host or Origin is not allowed (`live.allowedHosts`, `live.origins`) |
| `401` | token missing or different |
| everything is unmatched | map the reporter name with `live.services` |
| everything is unobservable | the source ran for too little of the window; use a shorter `--window` |
