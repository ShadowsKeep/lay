# System demo

A small shop: a website, a Twenty CRM app that tracks parcels, and the containers they run in. It exists to
try the System layer. Nothing here is installed or run; lay reads it as text.

```sh
node dist/cli.js system examples/system-demo
node dist/cli.js test examples/system-demo    # exit 1: one assertion fails on purpose
node dist/cli.js serve examples/system-demo   # opens on the map of the system
```

`lay.ts` declares two connections. One exists. The other (the nightly sweep telling Slack) was never built, so
it fails.
