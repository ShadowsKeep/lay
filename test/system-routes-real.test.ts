/**
 * Opt-in run of the routing packs on real repositories (read only). Skipped unless LAY_REAL is set:
 *   LAY_REAL="expo-router=C:/path/app;next=C:/path/site" LAY_REAL_OUT=C:/tmp/out npx vitest run test/system-routes-real.test.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import astro from '../src/system/packs/astro/index.js';
import expoRouter from '../src/system/packs/expo-router/index.js';
import next from '../src/system/packs/next/index.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { LayPack } from '../src/system/types.js';

const packs: Record<string, LayPack> = { 'expo-router': expoRouter, next, astro };
const runs = (process.env.LAY_REAL ?? '')
  .split(';')
  .filter(Boolean)
  .map((spec) => ({ pack: spec.slice(0, spec.indexOf('=')), root: spec.slice(spec.indexOf('=') + 1) }));

it.skipIf(!runs.length)(
  'runs the routing packs on real repositories',
  async () => {
    for (const run of runs) {
      const started = Date.now();
      const system = await runPackOnFixture(run.root, [packs[run.pack]]);
      expect(system.packs[0].error).toBeUndefined();
      const out = process.env.LAY_REAL_OUT;
      if (out) fs.writeFileSync(path.join(out, `${run.pack}-${path.basename(run.root)}.json`), JSON.stringify({ ms: Date.now() - started, ...system }, null, 1));
    }
  },
  600000,
);
