/**
 * Opt-in run of the twenty pack on real folders (read only):
 *   LAY_TWENTY_REAL="C:/path/a;C:/path/b" LAY_TWENTY_OUT="C:/tmp/out" npx vitest run test/system-twenty-real.test.ts
 * Writes one <folder name>.json per root to LAY_TWENTY_OUT and checks two runs agree.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import compose from '../src/system/packs/compose/index.js';
import http from '../src/system/packs/http/index.js';
import twenty from '../src/system/packs/twenty/index.js';
import { runSystem } from '../src/system/runtime/run.js';
import { lightModel } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const roots = (process.env.LAY_TWENTY_REAL ?? '').split(';').filter(Boolean);
const outDir = process.env.LAY_TWENTY_OUT;
const stable = (s: SystemModel) => JSON.stringify({ ...s, generatedAt: '', packs: s.packs.map((p) => ({ ...p, ms: 0 })) }, null, 1);

describe.skipIf(!roots.length)('twenty pack on real folders', () => {
  it.each(roots)('%s', { timeout: 600_000 }, async (root) => {
    const log: string[] = [];
    const run = async () => {
      const t0 = Date.now();
      const trace = (m: string) => outDir && fs.appendFileSync(path.join(outDir, 'trace.log'), `${Date.now() - t0} ${path.basename(root)} ${m}\n`);
      trace('model');
      const model = await lightModel(root, { config: {} });
      const t1 = Date.now();
      trace(`system (${model.entities.length} entities)`);
      const system = await runSystem({ root, model, config: {}, builtins: false, localPacks: false, extraPacks: [compose, http, twenty], onProgress: (m) => (log.push(m), trace(m)) });
      return { system, ms: { model: t1 - t0, system: Date.now() - t1 } };
    };
    const first = await run();
    const second = await run();
    expect(first.system.packs.filter((p) => p.error)).toEqual([]);
    expect(stable(second.system)).toBe(stable(first.system));
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true });
      const name = path.basename(root);
      fs.writeFileSync(path.join(outDir, `${name}.json`), stable(first.system));
      fs.writeFileSync(path.join(outDir, `${name}.log`), [...new Set(log)].join('\n') + `\n${JSON.stringify(first.ms)}\n`);
    }
  });
});
