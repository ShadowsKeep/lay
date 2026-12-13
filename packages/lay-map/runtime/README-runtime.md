# lay-map runtime clients

Small development clients that tell lay's live view which requests actually happen. No dependencies, no
changes to application source for Node and Vite, and nothing in production builds.

## What is sent

Time, method, scheme, host, port, **normalized** path, route template, status, duration, an error code, a
trace id, the service name you chose, and, for inbound calls, a sender id derived from the User-Agent
(`stripe`, `github`, `browser`, ...).

Never sent: request or response bodies, headers, cookies, query strings, user identifiers. Paths are
normalized inside your process (`/users/john-smith?x=1` becomes `/users/:id`), and again by the collector.

## Node (servers, scripts, workers)

```sh
# --require covers CommonJS and ES module apps, and child processes inherit NODE_OPTIONS
NODE_OPTIONS='--require lay-map/register' npm run dev
# without installing lay-map in the project: a quoted absolute path with forward slashes
NODE_OPTIONS='--require "C:/path to/lay-map/runtime/register.cjs"' node server.js
# --import works too
node --import lay-map/register server.js
```

`lay live run -- <command>` sets this up for you.

It listens on Node's diagnostics channels, so it covers `fetch` (undici), `http`/`https` clients and
`http`/`https`/Express-style servers. It does not add headers, change requests or install signal handlers.
Tested on Node 24 and 26 only.

| Variable | Meaning | Default |
| --- | --- | --- |
| `LAY_URL` | collector | `http://127.0.0.1:4777` |
| `LAY_TOKEN` | sent as `x-lay-token` | none |
| `LAY_SERVICE` | name to report as | name in the `package.json` nearest the started script, else `node` |
| `LAY_FILE` | append envelopes to this file instead of sending (`lay ingest` reads it) | none |
| `LAY_SAMPLE` | share of calls to record, 0 to 1; below 1, silence proves nothing | 1 |
| `LAY_DISABLE=1` | off | |
| `LAY_DEBUG=1` | say on stderr what is being captured | |

**Set `LAY_SERVICE` when a tool starts your app** (`vite`, `next dev`, `astro dev`, `expo start`, a script
in `node_modules`): the default is then the tool's package name, not yours.

## Vite and Astro (browser code, development server only)

```ts
import { layVite } from 'lay-map/vite';

// vite.config.ts
export default { plugins: [layVite({ service: 'web' })] };
// astro.config.mjs
export default { vite: { plugins: [layVite({ service: 'site' })] } };
```

The page posts to its own dev server (`/__lay/ingest`), which forwards to the collector (`url` option or
`LAY_URL`) and adds the token (`token` option or `LAY_TOKEN`). The token never reaches the page. `apply:
'serve'` keeps the plugin out of builds.

## Any other bundler, and React Native

Always a **guarded** dynamic import or `require`. A static or bare `import 'lay-map/web'` ships to
production.

```ts
// Vite without the plugin
if (import.meta.env.DEV) import('lay-map/web').then((lay) => lay.installLay({ service: 'web' }));

// Next.js and other bundlers, in client code
if (process.env.NODE_ENV !== 'production') {
  import('lay-map/web').then((lay) => lay.installLay({ service: 'web', runtime: 'browser' }));
}

// React Native / Expo, in the root layout
if (__DEV__) require('lay-map/web').installLay({ service: 'mobile', runtime: 'mobile' });
```

Screen changes with Expo Router, as route templates:

```tsx
function LayRouteProbe() {
  const segments = useSegments();
  useEffect(() => {
    if (__DEV__) require('lay-map/web').recordNavigation('/' + segments.filter((s) => !s.startsWith('(')).join('/'));
  }, [segments]);
  return null;
}
```

`installLay` options: `service` (required), `url`, `token`, `runtime`, `captureNavigation`, `flushMs`,
`ignore` (extra path prefixes). It returns a function that removes everything it patched.

A device cannot reach your computer's `127.0.0.1`: use `adb reverse tcp:4777 tcp:4777`, or
`lay live --listen 0.0.0.0:4778 --token ...` with `url: 'http://<pc-ip>:4778'` and `token`.

A server-rendered app needs both the Node preload and the browser client.

## What is not seen

A link that only uses one of these looks silent although it works.

- Node: HTTP/2, raw TCP, database drivers, message queues, WebSocket frames.
- Browser and React Native: native form posts and full page loads, `sendBeacon`, `WebSocket`, `EventSource`,
  `<img>`/`<script>` loads, service workers, web workers, hash-only route changes. React Native may lose up
  to the last second when the app is backgrounded. Code that kept its own reference to `fetch` before
  `installLay` ran.
- A process ended by `process.exit()` or a signal loses what it had not sent yet (up to about a second).
  With `LAY_FILE`, `process.exit()` loses nothing; a signal still can.
- npm, pnpm, yarn and corepack processes are left alone on purpose.

Not yet tried against real projects: Next.js, Astro, Expo on a device or simulator.

## If the collector is not running

The app is unaffected. Events queue (at most 1000, oldest dropped and counted), sending backs off, and an
exiting Node process waits at most 250 ms. A browser console may show the failed requests.
