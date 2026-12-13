import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runPackOnFixture } from '../src/system/testing.js';
import { definePack, type LayPack } from '../src/system/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, 'fixtures/system-generic/cron');

/** The pack shown in docs/PACKS.md; if this fails, the documentation is wrong. */
describe('example pack: node-cron', () => {
  it('links each schedule to its job, and the job owns the work it does', async () => {
    const example = ((await import(path.join(here, '../examples/packs/node-cron.mjs'))) as { default: LayPack }).default;
    const calls = definePack({
      name: 'calls',
      detect: () => true,
      extract(ctx, emit) {
        const api = emit.node({ kind: 'external', key: 'api.example.com', name: 'api.example.com' });
        const site = ctx.evidenceAtLine('src/jobs.ts', 6);
        emit.linkFromSite({ kind: 'http', to: api, site, evidence: [site] });
      },
    });
    const s = await runPackOnFixture(root, [example, calls]);
    expect(s.packs.map((p) => [p.name, p.error])).toEqual([
      ['calls', undefined],
      ['node-cron', undefined],
    ]);
    expect(s.nodes.map((n) => [n.id, n.name])).toEqual([
      ['calls:external:api.example.com', 'api.example.com'],
      ['node-cron:function:src/jobs.ts#inline-1', 'inline-1'],
      ['node-cron:function:src/jobs.ts#purgeSessions', 'purgeSessions'],
      ['node-cron:scheduler:src/jobs.ts#inline-1', '*/5 * * * *'],
      ['node-cron:scheduler:src/jobs.ts#purgeSessions', '0 2 * * *'],
    ]);
    expect(s.links.map((l) => `${l.kind} ${l.from} ${l.to}`)).toEqual([
      'http node-cron:function:src/jobs.ts#purgeSessions calls:external:api.example.com',
      'triggers node-cron:scheduler:src/jobs.ts#inline-1 node-cron:function:src/jobs.ts#inline-1',
      'triggers node-cron:scheduler:src/jobs.ts#purgeSessions node-cron:function:src/jobs.ts#purgeSessions',
    ]);
  });
});
