# User maps

A user map says how your system **should** connect. lay treats each connection as a test: no detected
connection, no pass.

1. Add the helper package to your project (from a lay checkout until it is on npm):

   ```sh
   npm i -D /path/to/lay/packages/lay-map
   ```

2. Create `lay.ts` at the project root:

   ```ts
   import { defineMap } from 'lay-map';

   export default defineMap({
     name: 'shop',
     links: [
       { from: 'api', to: 'postgres', kind: 'depends-on' },
       { from: 'api', to: 'Stripe', optional: true },
     ],
     flows: [{ name: 'order', steps: ['website', 'api', 'postgres'] }],
   });
   ```

3. Run the test:

   ```sh
   node /path/to/lay/dist/cli.js test .
   ```

It exits with an error when a connection is missing, so it works in CI. `optional` allows a connection to be
missing; a name lay cannot find at all still fails.

`lay.ts` is never imported by your app, so a bundler leaves it out. A plain `tsc` build does compile it when
your `tsconfig.json` includes it, so exclude it there:
`"exclude": ["dist", "**/lay.ts", "**/*.lay.ts"]`, with your own output folder in place of `dist`.

The full reference is in
[docs/USER-MAP.md](https://github.com/ShadowsKeep/lay/blob/main/docs/USER-MAP.md).
