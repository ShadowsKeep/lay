/**
 * Behaviour found in the second round of attacks: a root lay.ts that "include" left unread, a saved scan of
 * another scope served as the one asked for, and a tsconfig that makes TypeScript print into --json.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { type CliIO, type ServeSession, main } from '../src/cli.js';
import { defaultOutDir, loadModel, saveModel } from '../src/store/index.js';

const temps: string[] = [];
afterAll(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })));

function project(files: Record<string, string>): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lay-round2-')));
  temps.push(dir);
  put(dir, files);
  return dir;
}

function put(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
}

async function lay(dir: string, args: string[], extra: Partial<CliIO> = {}) {
  const io = { out: '', err: '' };
  const code = await main(args, { cwd: dir, stdout: (t) => void (io.out += t), stderr: (t) => void (io.err += t), ...extra });
  return { code, ...io };
}

const COMPOSE = ['services:', '  api:', '    build: .', '    depends_on:', '      - postgres', '  postgres:', '    image: postgres:16', ''].join('\n');
const map = (body: string) => `import { defineMap } from 'lay-map';\nexport default defineMap(${body});\n`;
const links = (...list: string[]) => map(`{ links: [${list.join(', ')}] }`);
const HOLDS = "{ from: 'api', to: 'postgres' }";
const BROKEN = "{ from: 'postgres', to: 'api' }";
const INCLUDE = '{ "include": ["shop-app"] }';

/** One included app whose own assertion passes, so that only the maps outside it can fail the test. */
const APP = {
  'package.json': '{ "name": "all", "private": true }',
  'lay.config.json': INCLUDE,
  'shop-app/package.json': '{ "name": "shop" }',
  'shop-app/docker-compose.yml': COMPOSE,
  'shop-app/src/a.ts': '// @lay depends-on postgres\nexport const a = 1;\n',
};

describe('lay test with "include"', () => {
  it.each(['lay.ts', 'billing.lay.ts'])('checks %s at the scan root', async (name) => {
    const dir = project({ ...APP, [name]: links(BROKEN) });
    const run = await lay(dir, ['test', dir]);
    expect(run.code, run.out + run.err).toBe(1);
    expect(run.out).toContain(`\n${name}\n`);
    expect(run.out).toContain('1 passed · 1 failed');
  });

  it('checks a map in a folder above the included one, and passes what holds', async () => {
    const dir = project({ ...APP, 'lay.config.json': '{ "include": ["apps/shop"] }', 'apps/shop/docker-compose.yml': COMPOSE, 'apps/lay.ts': links(HOLDS), 'lay.ts': links(HOLDS) });
    const run = await lay(dir, ['test', dir]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(run.out).toContain('apps/lay.ts');
    expect(run.out).toContain('\nlay.ts\n');
  });

  it('reads the root map with --config, and never runs it', async () => {
    const tripwire = "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./RAN', import.meta.url), 'x');\n";
    const { 'lay.config.json': _unused, ...rest } = APP;
    const dir = project({ ...rest, 'lay.ts': tripwire + links(BROKEN) });
    const elsewhere = project({ 'scoped.json': INCLUDE });
    const run = await lay(dir, ['test', dir, '--config', path.join(elsewhere, 'scoped.json')]);
    expect(run.code, run.out + run.err).toBe(1);
    expect(run.out).toContain('\nlay.ts\n');
    expect(fs.existsSync(path.join(dir, 'RAN'))).toBe(false);
  });

  it('leaves out a root map that "exclude" names', async () => {
    const dir = project({ ...APP, 'lay.config.json': '{ "include": ["shop-app"], "exclude": ["lay.ts"] }', 'lay.ts': links(BROKEN) });
    const run = await lay(dir, ['test', dir]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(run.out).not.toContain('\nlay.ts\n');
  });

  it('reads nothing else from the root', async () => {
    const dir = project({ ...APP, 'other.ts': '// @lay depends-on nowhere\nexport const o = 1;\n', 'other-app/lay.ts': links(BROKEN) });
    const run = await lay(dir, ['test', dir]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(run.out).toContain('1 passed · 0 failed');
  });
});

/** Starts serve, waits until it listens, stops it, and returns what it said. */
async function served(dir: string, ...flags: string[]) {
  const ac = new AbortController();
  let session: ServeSession | undefined;
  let files: string[] = [];
  const run = await lay(dir, ['serve', dir, '--port', '0', ...flags], {
    signal: ac.signal,
    uiDir: dir,
    onServe: (s) => {
      session = s;
      files = s.model().entities.flatMap((e) => (e.kind === 'file' && e.file ? [e.file] : [])).sort();
      void s.ready.finally(() => ac.abort());
    },
  });
  expect(session, run.err).toBeDefined();
  expect(run.code, run.err).toBe(0);
  return { err: run.err, files };
}

const TWO_APPS = {
  'package.json': '{ "name": "two", "private": true }',
  'one/a.ts': 'export const a = 1;\n',
  'two/b.ts': 'export const b = 2;\n',
  'only-one.json': '{ "include": ["one"] }',
};

describe('a saved scan is used only for what it covered', () => {
  it('rescans when include or exclude differ, and says how old a reused scan is', async () => {
    const dir = project(TWO_APPS);
    expect((await lay(dir, ['scan', dir])).code).toBe(0);

    const same = await served(dir);
    expect(same.err).toMatch(/^using the scan saved less than a minute ago; --rescan refreshes it$/m);
    expect(same.files).toEqual(['one/a.ts', 'two/b.ts']);

    const scoped = await served(dir, '--config', 'only-one.json');
    expect(scoped.err).toContain('the saved scan was made with a different include; scanning ');
    expect(scoped.err).not.toContain('no model at');
    expect(scoped.files).toEqual(['one/a.ts']);

    // what that scan saved is reused for the same request, and not for the whole folder
    expect((await served(dir, '--config', 'only-one.json')).err).toContain('using the scan saved');
    const whole = await served(dir);
    expect(whole.err).toContain('the saved scan was made with a different include; scanning ');
    expect(whole.files).toEqual(['one/a.ts', 'two/b.ts']);

    const excluded = await served(dir, '--exclude', 'two');
    expect(excluded.err).toContain('a different exclude');
    expect(excluded.files).toEqual(['one/a.ts']);
  });

  it('serve --watch does not show the other scan while it re-analyzes', async () => {
    const dir = project(TWO_APPS);
    expect((await lay(dir, ['scan', dir])).code).toBe(0);
    const scoped = await served(dir, '--watch', '--config', 'only-one.json');
    expect(scoped.err).toContain('a different include');
    expect(scoped.files).toEqual(['one/a.ts']);
    expect((await served(dir, '--watch', '--config', 'only-one.json')).err).toContain('serving the scan saved less than a minute ago and re-analyzing');
  });

  it('rescans for another --tsconfig', async () => {
    const dir = project({ ...TWO_APPS, 'tsconfig.one.json': '{ "include": ["one"] }' });
    expect((await lay(dir, ['scan', dir])).code).toBe(0);
    const run = await served(dir, '--tsconfig', 'tsconfig.one.json');
    expect(run.err).toContain('the saved scan was made with a different tsconfig; scanning ');
  });

  it('does not trust a scan with no record when the command narrows the scan', async () => {
    const dir = project(TWO_APPS);
    const out = defaultOutDir(dir);
    expect((await lay(dir, ['scan', dir])).code).toBe(0);
    const { scanScope: _record, ...old } = (await loadModel(out)) as unknown as Record<string, unknown>;
    await saveModel(out, old as unknown as Parameters<typeof saveModel>[1]);
    expect((await served(dir)).err).toContain('using the scan saved');
    const scoped = await served(dir, '--config', 'only-one.json');
    expect(scoped.err).toContain('the saved scan does not say which include it was made with');
    expect(scoped.files).toEqual(['one/a.ts']);
  });

  it('query says which scan it answers from, on stderr', async () => {
    const dir = project({ ...TWO_APPS, 'lay.config.json': '{ "include": ["one"] }' });
    expect((await lay(dir, ['scan', dir])).code).toBe(0);
    const run = await lay(dir, ['query', 'search', 'a', '--json']);
    expect(run.code, run.err).toBe(0);
    expect(run.err).toBe('lay: from the scan saved less than a minute ago (include one); "lay scan" refreshes it\n');
    expect(() => JSON.parse(run.out)).not.toThrow();
  });
});

describe('a tsconfig with traceResolution', () => {
  it('does not print into --json output', async () => {
    const dir = project({
      'package.json': '{ "name": "traced", "private": true }',
      'tsconfig.json': '{ "compilerOptions": { "traceResolution": true, "module": "esnext", "moduleResolution": "bundler" }, "include": ["src"] }',
      'src/a.ts': "import { b } from './b';\nimport 'left-pad';\nexport const a = b;\n",
      'src/b.ts': 'export const b = 1;\n',
    });
    // TypeScript's trace does not go through lay's stdout: it goes to the process's own
    let direct = '';
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      direct += String(chunk);
      return true;
    });
    let run: Awaited<ReturnType<typeof lay>>;
    try {
      run = await lay(dir, ['scan', dir, '--json']);
    } finally {
      spy.mockRestore();
    }
    expect(run.code, run.err).toBe(0);
    expect(direct).not.toMatch(/Resolving module|Module resolution/);
    expect(() => JSON.parse(run.out)).not.toThrow();
  });
});
