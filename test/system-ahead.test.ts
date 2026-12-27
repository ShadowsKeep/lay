import { describe, expect, it, vi } from 'vitest';
import { ReadAhead } from '../src/analyze/ahead.js';
import { ContextCore, textsMb } from '../src/system/runtime/context.js';
import { definePack } from '../src/system/index.js';
import { mentioned } from '../src/system/packs/env/reads.js';
import { lightModel, runPackOnFixture } from '../src/system/testing.js';
import { folder } from './one-at-a-time.js';

const FILES = {
  'package.json': '{"name":"root"}',
  'one/package.json': '{"name":"one"}',
  'one/a.ts': 'export const a = 1;\n',
  'one/b.ts': 'export const b = 1;\n',
  'one/c.ts': 'export const c = 1;\n',
  'one/.env.js': 'export const secret = 1;\n',
  'one/page.php': '<?php\n',
  'one/server.key': 'x',
  'one/run.sh': 'echo\n',
  'one/skipped.yml': 'a: 1\n',
  'one/db-credentials.yaml': 'a: 1\n',
  'one/settings.json': '{}',
  'one/package-lock.json': '{}',
};

async function core(when: { slowMs: number; first: number }) {
  const root = folder(FILES);
  const sent: string[][] = [];
  let closed = 0;
  const ahead = new ReadAhead(() => ({ send: (names) => sent.push(names), close: () => closed++ }), when);
  const context = new ContextCore(root, await lightModel(root), {}, () => {}, ahead);
  return { context, sent, closed: () => closed, inside: (names: string[]) => names.map((n) => n.slice(context.root.length + 1).replace(/\\/g, '/')) };
}

describe('the files that the packs will ask for', () => {
  it('are opened ahead when files open slowly: those that come next, and no secrets file', async () => {
    const { context, sent, inside, closed } = await core({ slowMs: 0, first: 2 });
    expect(context.sourceFiles).toContain('one/a.ts');
    context.readText('one/a.ts');
    expect(sent).toEqual([]);
    context.readText('one/b.ts');
    expect(inside(sent.flat())).toEqual(['one/c.ts']);
    context.dispose();
    expect(closed()).toBe(1);
  });

  it('are also those that a pack says it will read, before the others, and no secrets file', async () => {
    const { context, sent, inside } = await core({ slowMs: 0, first: 1 });
    const ctx = context.forPack('reads', () => {});
    context.readText('package.json');
    sent.length = 0;
    ctx.readSoon(['one/b.ts', 'one/page.php', 'one/server.key', 'one/.env.js', '../beside.ts', 'one/c.ts']);
    context.readText('one/b.ts');
    expect(inside(sent.flat())).toEqual(['one/page.php', 'one/c.ts']);
    sent.length = 0;
    // and then on with the others
    context.readText('one/package.json');
    context.readText('one/a.ts');
    expect(inside(sent.flat())).toContain('one/b.ts');
  });

  it('are not those whose names alone a pack asks for: nobody may open them', async () => {
    const { context, sent, inside } = await core({ slowMs: 0, first: 1 });
    context.readText('package.json');
    context.glob('**/*');
    for (const file of context.sourceFiles) context.readText(file);
    expect(inside(sent.flat()).filter((name) => !/\.ts$|package\.json$/.test(name))).toEqual([]);
  });

  it('are not the settings files that the env pack leaves alone by their names', async () => {
    const { context, sent, inside } = await core({ slowMs: 0, first: 1 });
    context.readText('package.json');
    mentioned(context.forPack('env', () => {}), new Set(['NOBODY']), new Set(['one/skipped.yml']));
    expect(inside(sent.flat())).toContain('one/run.sh');
    for (const name of ['one/db-credentials.yaml', 'one/skipped.yml', 'one/settings.json', 'one/package-lock.json']) expect(inside(sent.flat())).not.toContain(name);
  });

  it('are left alone when files open quickly', async () => {
    const { context, sent } = await core({ slowMs: 1e9, first: 1 });
    for (const file of context.sourceFiles) context.readText(file);
    expect(sent).toEqual([]);
  });

  it('are not opened any more when the scan is over', async () => {
    const close = vi.spyOn(ReadAhead.prototype, 'close');
    await runPackOnFixture(folder(FILES), [definePack({ name: 'reads', detect: () => true, extract: (ctx) => void ctx.readText('one/a.ts') })]);
    expect(close).toHaveBeenCalled();
    close.mockRestore();
  });
});

describe('the tree of a file', () => {
  it('is kept for the next one who asks, and let go after 1,500 others: all of them do not fit in memory', async () => {
    const { context } = await core({ slowMs: 1e9, first: 1 });
    const tree = context.ast('one/a.ts');
    expect(tree).toBeDefined();
    for (let i = 0; i < 1400; i++) context.ast(`gone${i}.ts`);
    expect(context.ast('one/a.ts')).toBe(tree);
    for (let i = 0; i < 1600; i++) context.ast(`gone${i}.ts`);
    expect(context.ast('one/a.ts')).not.toBe(tree);
  });
});

describe('the texts that are kept for the next pack', () => {
  it('may take a sixteenth of the memory lay has, and never less than before', () => {
    expect(textsMb(8000)).toBe(500);
    expect(textsMb(500)).toBe(96);
  });
});
