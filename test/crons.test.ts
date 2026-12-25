import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { compareStrings } from '../src/model/types.js';
import { cronRows, describeCron } from '../src/system/crons.js';
import twenty from '../src/system/packs/twenty/index.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const WORKSPACE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/system-twenty/workspace');

const CASES: Array<[string, string]> = [
  ['* * * * *', 'every minute'],
  ['*/5 * * * *', 'every 5 minutes'],
  ['11-59/15 * * * *', 'every 15 minutes, starting at minute 11'],
  ['30 * * * *', 'every hour at minute 30'],
  ['0 3 * * *', 'every day at 03:00'],
  ['0 9 * * 1-5', 'every Monday to Friday at 09:00'],
  ['0 0 * * 0', 'every Sunday at 00:00'],
  ['0 10 1 * *', 'at 10:00 on day 1 of every month'],
  ['5 4 * * 1,3', 'every Monday and Wednesday at 04:05'],
  ['0 0 1 1 *', '0 0 1 1 *'], // not recognised: raw text, never a guess
  ['not a cron', 'not a cron'],
];

describe('describeCron', () => {
  it.each(CASES)('describes %s', (expr, words) => {
    expect(describeCron(expr)).toBe(words);
  });
});

describe('cronRows', () => {
  let system: SystemModel;
  beforeAll(async () => {
    system = await runPackOnFixture(WORKSPACE, [twenty]);
  });

  it('lists a cron function with its plain-words schedule, app, objects and the line that sets it', () => {
    const rows = cronRows(system);
    const sweep = rows.find((r) => r.name === 'nightly-sweep')!;
    expect(sweep).toMatchObject({
      functionId: 'twenty:function:acme-shipping/nightly-sweep',
      schedule: '0 3 * * *',
      words: 'every day at 03:00',
      reads: [{ name: 'person' }],
      writes: [{ name: 'task' }],
      appId: 'twenty:app:acme-shipping',
    });
    expect(sweep.app).toBe(system.nodes.find((n) => n.id === 'twenty:app:acme-shipping')!.name);
    expect(sweep.site).toMatchObject({ file: 'apps/shipping/src/logic-functions/nightly-sweep.ts', line: 16 });
    expect(rows.find((r) => r.name === 'sync')).toMatchObject({ schedule: '*/5 * * * *', words: 'every 5 minutes' });
  });

  it('sorts by app, name and schedule', () => {
    const keys = cronRows(system).map((r) => `${r.app ?? ''}/${r.name}/${r.schedule}`);
    expect(keys).toEqual([...keys].sort(compareStrings));
  });

  it('gives a function with several schedules one row each', () => {
    const model: SystemModel = {
      version: 1,
      generatedAt: '',
      root: '',
      rootName: 'x',
      packs: [],
      nodes: [
        { id: 'p:scheduler:cron', kind: 'scheduler', name: 'cron', pack: 'p' },
        { id: 'p:app:a', kind: 'app', name: 'App A', pack: 'p' },
        { id: 'p:function:a/job', kind: 'function', name: 'job', pack: 'p', parent: 'p:app:a' },
      ],
      links: [
        {
          id: 'triggers|p:scheduler:cron|p:function:a/job',
          kind: 'triggers',
          from: 'p:scheduler:cron',
          to: 'p:function:a/job',
          pack: 'p',
          confidence: 'declared',
          evidence: [{ file: 'job.ts', line: 4, col: 1, text: 'x' }],
          attrs: { schedule: ['0 9 * * 1-5', '0 3 * * *'] },
        },
      ],
      issues: [],
      styles: { nodes: {}, links: {} },
    };
    expect(cronRows(model).map((r) => [r.name, r.app, r.schedule, r.words])).toEqual([
      ['job', 'App A', '0 3 * * *', 'every day at 03:00'],
      ['job', 'App A', '0 9 * * 1-5', 'every Monday to Friday at 09:00'],
    ]);
  });
});
