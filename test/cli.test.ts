import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntityDetail, IssuesResponse, MetaResponse, ModelDiff, ModelEvent, RelationGroup, SearchHit, TableResult } from '../src/model/api.js';
import type { AnalyzeOptions } from '../src/analyze/index.js';
import type { Model } from '../src/model/types.js';
import {
  type AnalyzerLike,
  type CliIO,
  type ServeSession,
  USAGE,
  alignRows,
  atOrAbove,
  buildCheckReport,
  changedFilesBetween,
  formatCheck,
  formatDiff,
  formatIssueLine,
  heapRespawnPlan,
  respawnEnv,
  isIgnoredWatchPath,
  main,
  runServe,
  sameFacts,
  scanStats,
  targetHeapMB,
  watchModel,
} from '../src/cli.js';
import { ModelIndex, issueView, parseRules } from '../src/query/index.js';
import { diffModels } from '../src/diff/index.js';
import { isLoopbackBind } from '../src/server/index.js';
import { defaultOutDir, saveModel } from '../src/store/index.js';
import { VERSION } from '../src/version.js';
import { P, fileId, sampleModel, sampleModelChanged, sym } from './helpers/sample-model.js';

const TMP_BASE = process.env.LAY_TEST_TMP || os.tmpdir();
let tmp: string;
let root: string;
let uiDir: string;

interface RunResult {
  code: number;
  out: string;
  err: string;
}

async function run(argv: string[], extra: Partial<CliIO> = {}): Promise<RunResult> {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd: root, ...extra });
  return { code, out, err };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  tmp = mkdtempSync(path.join(TMP_BASE, 'lay cli '));
  root = path.join(tmp, 'my repo');
  mkdirSync(root, { recursive: true });
  await saveModel(defaultOutDir(root), sampleModel());
  uiDir = path.join(tmp, 'ui');
  mkdirSync(uiDir, { recursive: true });
  writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><title>lay</title>');
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('basics', () => {
  it('--version / help / unknown command', async () => {
    expect(await run(['--version'])).toEqual({ code: 0, out: `${VERSION}\n`, err: '' });
    expect((await run(['-v'])).out).toBe(`${VERSION}\n`);
    const help = await run(['help']);
    expect(help.code).toBe(0);
    expect(help.out).toBe(USAGE);
    expect(help.out).toMatch(/lay scan \[dir\]/);
    expect(help.out).toMatch(/lay query <cmd>/);
    expect((await run([])).out).toBe(USAGE);
    expect((await run(['query', '--help'])).out).toBe(USAGE);
    const bad = await run(['frobnicate']);
    expect(bad.code).toBe(2);
    expect(bad.err).toBe('lay: unknown command: frobnicate (run "lay help")\n');
  });

  it('unknown options and bad arguments are one-line errors with exit code 2', async () => {
    const r = await run(['query', 'cycles', '--bogus']);
    expect(r.code).toBe(2);
    expect(r.err.trim().split('\n')).toHaveLength(1);
    expect(r.err).toMatch(/^lay: .*bogus/);
    const tooMany = await run(['query', 'path', 'a']);
    expect(tooMany.code).toBe(2);
    expect(tooMany.err).toMatch(/usage: lay query path <a> <b>/);
    const notDir = await run(['query', 'cycles', path.join(tmp, 'nope')]);
    expect(notDir.code).toBe(2);
    expect(notDir.err).toMatch(/not a directory/);
    const badQuery = await run(['query', 'explode']);
    expect(badQuery.code).toBe(2);
    expect(badQuery.err).toMatch(/unknown query command: explode/);
  });

  it('query without a model tells you to scan', async () => {
    const empty = path.join(tmp, 'empty repo');
    mkdirSync(empty, { recursive: true });
    const r = await run(['query', 'cycles', empty]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/no model at .*model\.ndjson: run "lay scan '.*empty repo'" first/);
  });

  it('alignRows pads all but the last column and right-aligns on request', () => {
    expect(alignRows([['a', 'bbb', 'c'], ['aaa', 'b', 'cc']], { indent: '  ', right: [1] })).toEqual(['  a    bbb  c', '  aaa    b  cc']);
  });
});

describe('query', () => {
  it('search: aligned text, deterministic, --json and --kinds/--limit', async () => {
    const a = await run(['query', 'search', 'fetch']);
    expect(a.code).toBe(0);
    const lines = a.out.trim().split('\n');
    expect(lines[0]).toMatch(/fetch/);
    expect(a.out).toMatch(/function\s+fetchUser\s+src\/api\/users\.ts:20/);
    expect((await run(['query', 'search', 'fetch'])).out).toBe(a.out);
    const j = await run(['query', 'search', 'fetch', '--json', '--kinds', 'function', '--limit', '2']);
    const hits = JSON.parse(j.out) as SearchHit[];
    expect(hits.length).toBeLessThanOrEqual(2);
    expect(hits.every((h) => h.entity.kind === 'function')).toBe(true);
    expect((await run(['query', 'search', 'zzzqqq'])).out).toBe('no matches\n');
    expect((await run(['query', 'search', 'x', '--kinds', 'nope'])).code).toBe(2);
  });

  it('show by name prints which entity was chosen, then the detail with evidence', async () => {
    const r = await run(['query', 'show', 'fetchUser']);
    expect(r.code).toBe(0);
    const lines = r.out.split('\n');
    expect(lines[0]).toBe(`# "fetchUser" -> ${sym(P.USERS, 'fetchUser')}`);
    expect(lines[1]).toBe('function fetchUser  exported');
    expect(r.out).toMatch(/signature\s+.*fetchUser\(id: string\)/);
    expect(r.out).toMatch(/at\s+src\/api\/users\.ts:20-27/);
    expect(r.out).toMatch(/<- calls \(\d+\)/);
    expect(r.out).toMatch(/src\/index\.ts:8 {2}.*fetchUser/);
  });

  it('show --json with an exact id prints only the projection JSON', async () => {
    const r = await run(['query', 'show', sym(P.USERS, 'fetchUser'), '--json']);
    expect(r.err).toBe('');
    const d = JSON.parse(r.out) as EntityDetail;
    expect(d.entity.id).toBe(sym(P.USERS, 'fetchUser'));
    // by name: stdout stays pure JSON, the choice goes to stderr
    const byName = await run(['query', 'show', 'fetchUser', '--json']);
    expect((JSON.parse(byName.out) as EntityDetail).entity.id).toBe(sym(P.USERS, 'fetchUser'));
    expect(byName.err).toMatch(/"fetchUser" -> sym:src\/api\/users\.ts#fetchUser/);
  });

  it('show: unknown name is an error', async () => {
    const r = await run(['query', 'show', 'zzzqqq']);
    expect(r.code).toBe(2);
    expect(r.err).toBe('lay: no entity matches "zzzqqq"\n');
  });

  it('deps / callers with evidence lines, --kinds and --json', async () => {
    const deps = await run(['query', 'deps', sym(P.INDEX, 'main')]);
    expect(deps.code).toBe(0);
    expect(deps.out).toMatch(/^function main {2}src\/index\.ts:6/);
    expect(deps.out).toMatch(/calls -> \(3\)/);
    expect(deps.out).toMatch(/function\s+fetchUser\s+src\/api\/users\.ts:20\s+1 site/);
    expect(deps.out).toMatch(/ {6}src\/index\.ts:8 {2}/);
    const callers = await run(['query', 'callers', sym(P.USERS, 'fetchUser'), '--kinds', 'calls']);
    expect(callers.out).toMatch(/<- calls/);
    expect(callers.out).not.toMatch(/<- references/);
    expect(callers.out).toMatch(/main/);
    const j = JSON.parse((await run(['query', 'callers', sym(P.USERS, 'fetchUser'), '--json'])).out) as RelationGroup[];
    expect(j.every((g) => g.direction === 'in' && g.kind !== 'exports')).toBe(true);
    expect(j.length).toBeGreaterThan(0);
  });

  it('deps of a chunk are lifted to sibling level', async () => {
    const r = await run(['query', 'deps', 'chunk:src/hooks']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/chunk src\/hooks {2}depends on \(\d+, lifted to sibling level\)/);
    expect(r.out).toMatch(/chunk\s+src\/api/);
  });

  it('flow (callees, callers with --in, depth)', async () => {
    const out = await run(['query', 'flow', sym(P.INDEX, 'main'), '--depth', '2']);
    expect(out.code).toBe(0);
    expect(out.out.split('\n')[0]).toBe('function main  src/index.ts:6');
    expect(out.out).toMatch(/^ {2}-> calls {2}function fetchUser {2}src\/api\/users\.ts:20 {2}@ src\/index\.ts:8/m);
    expect(out.out).toMatch(/^ {4}-> calls/m);
    const inn = await run(['query', 'flow', sym(P.USERS, 'fetchUser'), '--in', '--depth', '1']);
    expect(inn.out).toMatch(/<- calls {2}function main/);
    expect((await run(['query', 'flow', 'main', '--depth', 'x'])).code).toBe(2);
  });

  it('path', async () => {
    const r = await run(['query', 'path', sym(P.INDEX, 'main'), sym(P.CLIENT, 'fetchJson')]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^path 1\/\d+ \(2 steps\)/m);
    expect(r.out).toMatch(/-calls->\s+function\s+fetchJson/);
    expect(r.out).toMatch(/@ src\/api\/users\.ts:22 {2}return await fetchJson/);
  });

  it('summary', async () => {
    const r = await run(['query', 'summary', 'chunk:src/api']);
    expect(r.code).toBe(0);
    expect(r.out.split('\n')[0]).toMatch(/^chunk src\/api {2}\(2 files, \d+ loc\)/);
    expect(r.out).toMatch(/public surface \(\d+\)/);
    expect(r.out).toMatch(/depended on by/);
  });

  it('cycles shows each loop edge with evidence', async () => {
    const r = await run(['query', 'cycles']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^cycle 1\/1 \(2 files\): src\/state\/events\.ts, src\/state\/store\.ts/);
    expect(r.out).toMatch(/src\/state\/events\.ts\s+->\s+src\/state\/store\.ts\s+@ src\/state\/events\.ts:\d+ {2}import/);
  });

  it('table with kind/sort/limit, --json, validation', async () => {
    const r = await run(['query', 'table', '--kind', 'function', '--sort', 'fanIn', '--limit', '3']);
    expect(r.code).toBe(0);
    const lines = r.out.trim().split('\n');
    expect(lines[0]).toMatch(/^kind\s+name\s+loc\s+fanIn\s+fanOut\s+where$/);
    expect(lines).toHaveLength(5);
    expect(lines[4]).toMatch(/^rows 1-3 of \d+ \(sort fanIn desc\)$/);
    const j = JSON.parse((await run(['query', 'table', '--kind', 'symbol', '--parent', 'chunk:src/api', '--json'])).out) as TableResult;
    expect(j.rows.length).toBeGreaterThan(0);
    expect(j.rows.every((x) => x.entity.file?.startsWith('src/api/'))).toBe(true);
    expect((await run(['query', 'table', '--kind', 'bogus'])).code).toBe(2);
    expect((await run(['query', 'table', '--sort', 'size'])).code).toBe(2);
    expect((await run(['query', 'table', '--dir', 'up'])).code).toBe(2);
  });

  it('dir positional and --out work from another cwd', async () => {
    const elsewhere = path.join(tmp, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    const viaDir = await run(['query', 'cycles', root], { cwd: elsewhere });
    expect(viaDir.code).toBe(0);
    const out2 = path.join(tmp, 'custom out');
    await saveModel(out2, sampleModelChanged());
    const viaOut = await run(['query', 'show', sym(P.USERS, 'deleteUser'), '--out', out2], { cwd: elsewhere });
    expect(viaOut.code).toBe(0);
    expect(viaOut.out).toMatch(/function deleteUser/);
  });
});

describe('diff formatting', () => {
  const d: ModelDiff = diffModels(sampleModel(), sampleModelChanged());

  it('text: stats, structure edges, entities grouped by file, relations with evidence', () => {
    const t = formatDiff(d, 'text');
    expect(t.split('\n')[0]).toBe('diff git:main -> working tree');
    expect(t).toMatch(/^entities \+\d+ -\d+ ~\d+ · relations \+\d+ -\d+ · \d+ files touched$/m);
    expect(t).toMatch(/structure edges \(\d+\)/);
    expect(t).toMatch(/src\/hooks\s+->\s+src\/state\s+0\s+->\s+\d+\s+\+\d+/);
    expect(t).toMatch(/^ {2}src\/api\/client\.ts$/m);
    expect(t).toMatch(/^ {4}-\s+function\s+loadToken\s+:\d+/m);
    expect(t).toMatch(/^ {4}\+\s+function\s+deleteUser\s+:\d+/m);
    expect(t).toMatch(/^ {4}~\s+function\s+fetchUser\s+:20\s+signature,hash$/m);
    expect(t).toMatch(/^ {8}- .*fetchUser\(id: string\): Promise<User>/m);
    expect(t).toMatch(/^ {8}\+ .*fetchUser\(id: string, opts\?/m);
    expect(t).toMatch(/^ {2}\+\s+calls\s+useUser\s+->\s+Store\.setUser$/m);
    expect(t).toMatch(/^ {6}src\/hooks\/useUser\.ts:\d+ {2}store\.setUser\(u\);$/m);
    expect(formatDiff(d, 'text')).toBe(t);
  });

  it('md and json', () => {
    const md = formatDiff(d, 'md');
    expect(md).toMatch(/^# lay diff: `git:main` → `working tree`/);
    expect(md).toMatch(/## Structure edges/);
    expect(md).toMatch(/### `src\/api\/users\.ts`/);
    expect(md).toMatch(/- \*\*removed\*\* function `loadToken`/);
    expect(md).toMatch(/- \*\*added\*\* calls `useUser` → `Store\.setUser`/);
    expect(JSON.parse(formatDiff(d, 'json'))).toEqual(d);
    const none = diffModels(sampleModel(), sampleModel());
    expect(formatDiff(none, 'text')).toMatch(/no changes/);
    expect(formatDiff(none, 'md')).toMatch(/No changes\./);
  });

  it('diff command validates its arguments before analyzing', async () => {
    expect((await run(['diff'])).err).toMatch(/usage: lay diff <git-ref>/);
    expect((await run(['diff', 'main', '--format', 'xml'])).err).toMatch(/--format must be text, md or json/);
  });
});

describe('watcher', () => {
  function fakeTarget(opts: { delayMs?: number; fail?: () => boolean; changed?: (paths: string[]) => string[] } = {}) {
    const calls: string[][] = [];
    let active = 0;
    let maxActive = 0;
    return {
      calls,
      maxActive: () => maxActive,
      isRelevant: (abs: string) => /\.(ts|tsx)$/.test(abs),
      async update(paths: string[]) {
        active++;
        maxActive = Math.max(maxActive, active);
        calls.push(paths);
        try {
          if (opts.delayMs) await sleep(opts.delayMs);
          if (opts.fail?.()) throw new Error('analysis exploded');
          return { model: sampleModelChanged(), changedFiles: opts.changed ? opts.changed(paths) : paths.map((p) => path.relative(root, p).replace(/\\/g, '/')) };
        } finally {
          active--;
        }
      },
    };
  }

  it('ignores node_modules/.git/.lay/dist and non-source files; coalesces a burst into one sorted update', async () => {
    const target = fakeTarget();
    const updates: string[][] = [];
    const w = watchModel({ root, analyzer: target, debounceMs: 40, watchFs: false, onUpdate: (r) => void updates.push(r.changedFiles) });
    w.push(path.join(root, 'src', 'b.ts'));
    w.push(path.join(root, 'node_modules', 'x', 'index.ts'));
    w.push(path.join(root, '.git', 'index.ts'));
    w.push(path.join(root, '.lay', 'model.ts'));
    w.push(path.join(root, 'dist', 'cli.ts'));
    w.push(path.join(root, 'README.md'));
    w.push(path.join(root, 'src', 'a.ts'));
    w.push(path.join(root, 'src', 'b.ts'));
    await sleep(10);
    w.push(path.join(root, 'src', 'c.tsx'));
    await w.idle();
    expect(target.calls).toEqual([[path.join(root, 'src', 'a.ts'), path.join(root, 'src', 'b.ts'), path.join(root, 'src', 'c.tsx')]]);
    expect(updates).toEqual([['src/a.ts', 'src/b.ts', 'src/c.tsx']]);
    await w.close();
  });

  it('never runs two updates at once; changes during an update are batched into the next one', async () => {
    // long enough that a busy machine's late timers still push both while the first update runs
    const target = fakeTarget({ delayMs: 500 });
    const w = watchModel({ root, analyzer: target, debounceMs: 20, watchFs: false, onUpdate: () => undefined });
    w.push(path.join(root, 'a.ts'));
    await sleep(40); // first update running
    w.push(path.join(root, 'b.ts'));
    await sleep(30);
    w.push(path.join(root, 'c.ts'));
    await w.idle();
    expect(target.maxActive()).toBe(1);
    expect(target.calls).toEqual([[path.join(root, 'a.ts')], [path.join(root, 'b.ts'), path.join(root, 'c.ts')]]);
    await w.close();
  });

  it('reports errors and keeps going; empty changedFiles goes to onNoChange', async () => {
    let failNext = true;
    const target = fakeTarget({ fail: () => (failNext ? ((failNext = false), true) : false), changed: (p) => (p.some((x) => x.endsWith('same.ts')) ? [] : ['x.ts']) });
    const errors: unknown[] = [];
    const nochange: string[][] = [];
    const updates: string[][] = [];
    const w = watchModel({
      root,
      analyzer: target,
      debounceMs: 10,
      watchFs: false,
      onUpdate: (r) => void updates.push(r.changedFiles),
      onNoChange: (p) => void nochange.push(p),
      onError: (e) => void errors.push(e),
    });
    w.push(path.join(root, 'a.ts'));
    await w.idle();
    w.push(path.join(root, 'same.ts'));
    await w.idle();
    w.push(path.join(root, 'b.ts'));
    await w.idle();
    expect(errors.map((e) => (e as Error).message)).toEqual(['analysis exploded']);
    expect(nochange).toEqual([[path.join(root, 'same.ts')]]);
    expect(updates).toEqual([['x.ts']]);
    await w.close();
  });

  it('expands a directory event (folder renamed/deleted) to the known files under it', async () => {
    const target = fakeTarget();
    const w = watchModel({
      root,
      analyzer: target,
      debounceMs: 10,
      watchFs: false,
      knownFiles: () => ['src/old/a.ts', 'src/old/deep/b.tsx', 'src/other.ts'],
      onUpdate: () => undefined,
    });
    w.push(path.join(root, 'src', 'old'));
    await w.idle();
    expect(target.calls).toEqual([[path.join(root, 'src', 'old', 'a.ts'), path.join(root, 'src', 'old', 'deep', 'b.tsx')]]);
    // a folder that exists on disk but has no files in the model (moved in / new) is walked
    const moved = path.join(root, 'moved in');
    mkdirSync(path.join(moved, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(path.join(moved, 'x.ts'), '');
    writeFileSync(path.join(moved, 'notes.md'), '');
    writeFileSync(path.join(moved, 'node_modules', 'dep', 'y.ts'), '');
    w.push(moved);
    await w.idle();
    expect(target.calls[1]).toEqual([path.join(moved, 'x.ts')]);
    await w.close();
    rmSync(moved, { recursive: true, force: true });
  });

  it('real fs.watch: saving one file (in place, or temp file + rename) re-analyzes only that file', async () => {
    const wroot = path.join(tmp, 'save root');
    const files = ['src/sub/a.ts', 'src/sub/b.ts', 'src/c.ts'];
    for (const f of files) {
      mkdirSync(path.dirname(path.join(wroot, f)), { recursive: true });
      writeFileSync(path.join(wroot, f), `export const x = 1; // ${f}\n`);
    }
    await sleep(100);
    const target = fakeTarget();
    const w = watchModel({ root: wroot, analyzer: target, debounceMs: 60, knownFiles: () => files, onUpdate: () => undefined });
    try {
      await sleep(200);
      const a = path.join(wroot, 'src', 'sub', 'a.ts');
      writeFileSync(a, 'export const x = 2;\n');
      await sleep(400);
      await w.idle();
      const tmpFile = path.join(wroot, 'src', 'sub', 'a.ts.tmp~');
      writeFileSync(tmpFile, 'export const x = 3;\n');
      const { renameSync } = await import('node:fs');
      renameSync(tmpFile, a);
      await sleep(400);
      await w.idle();
      expect(target.calls.length).toBeGreaterThan(0);
      expect([...new Set(target.calls.flat())]).toEqual([a]);
    } finally {
      await w.close();
    }
  });

  it('reports a folder that cannot be watched instead of throwing', async () => {
    const errors: unknown[] = [];
    const w = watchModel({ root: path.join(tmp, 'no such folder'), analyzer: fakeTarget(), onUpdate: () => undefined, onError: (e) => void errors.push(e) });
    expect(errors.map((e) => (e as Error).message)).toEqual([expect.stringMatching(/^file watching could not start.*ENOENT/)]);
    await w.close();
  });

  it('isIgnoredWatchPath', () => {
    expect(isIgnoredWatchPath(root, path.join(root, 'src', 'a.ts'))).toBe(false);
    expect(isIgnoredWatchPath(root, path.join(root, 'node_modules', 'a.ts'))).toBe(true);
    expect(isIgnoredWatchPath(root, path.join(root, 'ios', 'Pods', 'x.ts'))).toBe(true);
    expect(isIgnoredWatchPath(root, path.join(root, 'ios', 'App.ts'))).toBe(false);
    expect(isIgnoredWatchPath(root, path.join(tmp, 'outside.ts'))).toBe(true);
    expect(isIgnoredWatchPath(root, root)).toBe(true);
  });

  it('changedFilesBetween compares file hashes', () => {
    expect(changedFilesBetween(sampleModel(), sampleModel())).toEqual([]);
    expect(changedFilesBetween(sampleModel(), sampleModelChanged())).toEqual(expect.arrayContaining([P.CLIENT, P.USERS, P.USE_USER]));
  });

  it('sameFacts compares all that a map says, and not when it was made', () => {
    const same = (change: (m: Model) => void): boolean => {
      const other = structuredClone(sampleModel());
      change(other);
      return sameFacts(sampleModel(), other);
    };
    expect(same((m) => (m.generatedAt = 'later'))).toBe(true);
    expect(same((m) => m.relations.pop())).toBe(false);
    expect(same((m) => (m.relations[0].evidence[0].line += 1))).toBe(false);
    expect(same((m) => (m.entities[1].name = 'other'))).toBe(false);
    expect(same((m) => m.tsconfigs.push('other/tsconfig.json'))).toBe(false);
    expect(same((m) => m.diagnostics.push({ level: 'info', message: 'one more' }))).toBe(false);
    expect(same((m) => (m.dependenciesInstalled = !(m.dependenciesInstalled ?? true)))).toBe(false);
  });

  it('sameFacts makes no text of a whole map: that of a large one is longer than a string can be', () => {
    const large = sampleModel();
    large.relations = Array.from({ length: 5000 }, () => large.relations[0]);
    const whole = JSON.stringify(large.relations).length;
    const real = JSON.stringify;
    let longest = 0;
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((...args: Parameters<typeof real>) => {
      const text = real(...args);
      longest = Math.max(longest, text?.length ?? 0);
      return text;
    }) as typeof real);
    try {
      expect(sameFacts(large, structuredClone(large))).toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(longest).toBeLessThan(whole / 100);
  });
});

describe('serve', () => {
  it('serve via main: loads the saved model, answers the API, stops on abort', async () => {
    const ac = new AbortController();
    let session: ServeSession | undefined;
    const started = new Promise<void>((resolve) => {
      void run(['serve', '--port', '0'], {
        signal: ac.signal,
        uiDir,
        onServe: (s) => {
          session = s;
          resolve();
        },
      }).then((r) => {
        result = r;
      });
    });
    let result: RunResult | undefined;
    await started;
    expect(session!.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const meta = (await (await fetch(session!.url + '/api/meta')).json()) as MetaResponse;
    expect(meta.rootName).toBe('sample-app');
    expect(meta.watching).toBe(false);
    expect(await (await fetch(session!.url + '/')).text()).toBe('<!doctype html><title>lay</title>');
    ac.abort();
    for (let i = 0; i < 100 && !result; i++) await sleep(20);
    expect(result?.code).toBe(0);
    expect(result?.out).toMatch(new RegExp(`^lay ${VERSION.replace(/\./g, '\\.')} · serving sample-app at http://127\\.0\\.0\\.1:\\d+\\n$`));
    await expect(fetch(session!.url + '/api/meta')).rejects.toThrow();
  });

  it('LAY_EXIT_WITH_PARENT=1: serve stops when its input ends', async () => {
    vi.stubEnv('LAY_EXIT_WITH_PARENT', '1');
    try {
      const stdin = new PassThrough();
      let url = '';
      const r = await run(['serve', '--port', '0'], {
        stdin,
        signal: new AbortController().signal, // never aborted: only the input stops it
        uiDir,
        onServe: (s) => {
          url = s.url;
          stdin.end();
        },
      });
      expect(r.code).toBe(0);
      await expect(fetch(url + '/api/meta')).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('without LAY_EXIT_WITH_PARENT an ended input stops nothing', async () => {
    vi.stubEnv('LAY_EXIT_WITH_PARENT', '');
    try {
      const stdin = new PassThrough();
      stdin.end();
      const ac = new AbortController();
      let served: (url: string) => void;
      const url = new Promise<string>((resolve) => (served = resolve));
      const done = run(['serve', '--port', '0'], { stdin, signal: ac.signal, uiDir, onServe: (s) => served(s.url) });
      const at = await url;
      await sleep(100);
      expect((await fetch(at + '/api/meta')).ok).toBe(true);
      ac.abort();
      expect((await done).code).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('serve --host warns on stderr when other computers could reach it, and not otherwise', async () => {
    const warning = /^lay: warning: --host (\S+) is not a loopback address: .*project's source.*no password$/m;
    // reserved for documentation: nothing can listen on it, so the test opens no port to a network
    const beyond = await run(['serve', '--host', '192.0.2.1', '--port', '0'], { uiDir });
    expect(beyond.code).toBe(2);
    expect(beyond.err.match(warning)?.[1]).toBe('192.0.2.1');
    expect(beyond.out).toBe('');
    for (const host of [[], ['--host', '127.0.0.1'], ['--host', 'localhost']]) {
      const ac = new AbortController();
      const r = await run(['serve', ...host, '--port', '0'], { signal: ac.signal, uiDir, onServe: () => ac.abort() });
      expect(r.code, r.err).toBe(0);
      expect(r.err).not.toContain('loopback');
    }
    for (const host of ['0.0.0.0', '::', '', '192.168.1.5', 'example.com']) expect(isLoopbackBind(host), host).toBe(false);
    for (const host of ['127.0.0.1', '127.9.9.9', 'localhost', 'LocalHost', '::1', 'app.localhost']) expect(isLoopbackBind(host), host).toBe(true);
  });

  it('serve --open calls the opener with the URL', async () => {
    const ac = new AbortController();
    const opened: string[] = [];
    const p = run(['serve', '--port', '0', '--open'], { signal: ac.signal, uiDir, openUrl: (u) => opened.push(u), onServe: () => ac.abort() });
    const r = await p;
    expect(r.code).toBe(0);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('watch pipeline (fake analyzer): fs change -> update -> save -> swap -> SSE notify', async () => {
    const wroot = path.join(tmp, 'watch root');
    mkdirSync(path.join(wroot, 'src'), { recursive: true });
    writeFileSync(path.join(wroot, 'src', 'a.ts'), 'export const a = 1;\n');
    const outDir = path.join(tmp, 'watch out');
    const updates: string[][] = [];
    class FakeIncremental {
      constructor(readonly options: AnalyzeOptions) {}
      async init(): Promise<Model> {
        return sampleModel();
      }
      isRelevant(abs: string): boolean {
        return abs.endsWith('.ts') && !abs.includes(`${path.sep}.lay${path.sep}`);
      }
      async update(paths: string[]): Promise<{ model: Model; changedFiles: string[] }> {
        updates.push(paths);
        return { model: sampleModelChanged(), changedFiles: [P.USERS] };
      }
      dispose(): void {}
    }
    const analyzer: AnalyzerLike = { analyze: async () => sampleModel(), IncrementalAnalyzer: FakeIncremental };
    const logs: string[] = [];
    const session = await runServe({ root: wroot, outDir, uiDir, port: 0, watch: true, debounceMs: 50, log: (l) => logs.push(l), analyzer });
    try {
      const ac = new AbortController();
      const res = await fetch(session.url + '/api/events', { signal: ac.signal });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes(': connected')) text += decoder.decode((await reader.read()).value, { stream: true });
      expect(((await (await fetch(session.url + '/api/meta')).json()) as MetaResponse).watching).toBe(true);

      writeFileSync(path.join(wroot, 'src', 'a.ts'), 'export const a = 2;\n');
      const deadline = Date.now() + 8000;
      let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined; // never abandon a read()
      while (!/event: model\ndata: .*\n\n/.test(text)) {
        if (Date.now() > deadline) throw new Error('no model event; logs: ' + logs.join(' | '));
        pending ??= reader.read();
        const chunk = await Promise.race([pending, sleep(200).then(() => null)]);
        if (!chunk) continue;
        pending = undefined;
        if (chunk.done) throw new Error('SSE stream ended');
        text += decoder.decode(chunk.value, { stream: true });
      }
      const ev = JSON.parse(/event: model\ndata: (.*)\n\n/.exec(text)![1]) as ModelEvent;
      expect(ev).toEqual({ revision: 1, changedFiles: [P.USERS], generatedAt: sampleModelChanged().generatedAt });
      expect(updates.flat().some((p) => p.endsWith(`src${path.sep}a.ts`))).toBe(true);
      const meta = (await (await fetch(session.url + '/api/meta')).json()) as MetaResponse;
      expect(meta.revision).toBe(1);
      expect(session.revision()).toBe(1);
      expect((await fetch(session.url + `/api/entity?id=${encodeURIComponent(sym(P.USERS, 'deleteUser'))}`)).status).toBe(200);
      await session.idle(); // the save follows the swap
      const saved = (await import('../src/store/index.js')).loadModel(outDir);
      expect((await saved)?.generatedAt).toBe(sampleModelChanged().generatedAt);
      expect(logs.some((l) => /r1 · 1 file changed \(src\/api\/users\.ts\) · \d+/.test(l))).toBe(true);
      ac.abort();
      await reader.cancel().catch(() => undefined);
    } finally {
      await session.stop();
    }
  });

  it('watch: a file that is saved while the folder is read for the first time is read again after it', async () => {
    const wroot = path.join(tmp, 'watch first');
    mkdirSync(path.join(wroot, 'src'), { recursive: true });
    writeFileSync(path.join(wroot, 'src', 'a.ts'), 'export const a = 1;\n');
    const updates: string[][] = [];
    class BusyIncremental {
      constructor(readonly options: AnalyzeOptions) {}
      async init(): Promise<Model> {
        await sleep(200); // a Mac starts to listen a moment later
        writeFileSync(path.join(wroot, 'src', 'a.ts'), 'export const a = 2;\n');
        await sleep(200);
        return sampleModel();
      }
      isRelevant(abs: string): boolean {
        return abs.endsWith('.ts');
      }
      async update(paths: string[]): Promise<{ model: Model; changedFiles: string[] }> {
        updates.push(paths);
        return { model: sampleModelChanged(), changedFiles: [P.USERS] };
      }
      dispose(): void {}
    }
    const session = await runServe({
      root: wroot,
      outDir: defaultOutDir(wroot),
      uiDir,
      port: 0,
      watch: true,
      debounceMs: 30,
      log: () => undefined,
      analyzer: { analyze: async () => sampleModel(), IncrementalAnalyzer: BusyIncremental },
    });
    try {
      for (const end = Date.now() + 8000; !updates.length && Date.now() < end; ) await sleep(50);
      expect(updates.flat().map((p) => path.relative(wroot, p))).toContain(path.join('src', 'a.ts'));
    } finally {
      await session.stop();
    }
  });

  it('watch with a saved model serves it at once and swaps after the background analysis', async () => {
    const wroot = path.join(tmp, 'watch bg');
    mkdirSync(wroot, { recursive: true });
    const outDir = defaultOutDir(wroot);
    await saveModel(outDir, sampleModel());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    class SlowIncremental {
      constructor(readonly options: AnalyzeOptions) {}
      async init(): Promise<Model> {
        await gate;
        return sampleModelChanged();
      }
      isRelevant(): boolean {
        return false;
      }
      async update(): Promise<{ model: Model; changedFiles: string[] }> {
        return { model: sampleModelChanged(), changedFiles: [] };
      }
      dispose(): void {}
    }
    const session = await runServe({
      root: wroot,
      outDir,
      uiDir,
      port: 0,
      watch: true,
      log: () => undefined,
      analyzer: { analyze: async () => sampleModel(), IncrementalAnalyzer: SlowIncremental },
    });
    try {
      let meta = (await (await fetch(session.url + '/api/meta')).json()) as MetaResponse;
      expect(meta.revision).toBe(0);
      expect(meta.generatedAt).toBe(sampleModel().generatedAt);
      expect(meta.refreshing).toBe(true);
      release();
      await session.ready;
      meta = (await (await fetch(session.url + '/api/meta')).json()) as MetaResponse;
      expect(meta.revision).toBe(1);
      expect(meta.generatedAt).toBe(sampleModelChanged().generatedAt);
      expect(meta.refreshing).toBe(false);
      expect(fileId(P.USERS)).toBeTruthy();
    } finally {
      await session.stop();
    }
  });

  it('watch with a saved model: a refresh that fails leaves the saved map up and says it was not updated', async () => {
    const wroot = path.join(tmp, 'watch bg fails');
    mkdirSync(wroot, { recursive: true });
    const outDir = defaultOutDir(wroot);
    await saveModel(outDir, sampleModel());
    class FailingIncremental {
      constructor(readonly options: AnalyzeOptions) {}
      async init(): Promise<Model> {
        throw new Error('lay ran out of memory reading the code');
      }
      isRelevant(): boolean {
        return false;
      }
      async update(): Promise<{ model: Model; changedFiles: string[] }> {
        return { model: sampleModel(), changedFiles: [] };
      }
      dispose(): void {}
    }
    const session = await runServe({
      root: wroot,
      outDir,
      uiDir,
      port: 0,
      watch: true,
      log: () => undefined,
      analyzer: { analyze: async () => sampleModel(), IncrementalAnalyzer: FailingIncremental },
    });
    try {
      await session.ready.catch(() => undefined);
      const meta = (await (await fetch(session.url + '/api/meta')).json()) as MetaResponse;
      expect(meta.refreshing).toBe(false);
      expect(meta.refreshFailed).toBe('lay ran out of memory reading the code');
      expect(meta.generatedAt).toBe(sampleModel().generatedAt); // the saved map is still what is served
      expect((await fetch(session.url + `/api/entity?id=${encodeURIComponent(sym(P.CLIENT, 'fetchJson'))}`)).status).toBe(200);
    } finally {
      await session.stop();
    }
  });

  it.each([
    ['the project cannot be read', { fails: true }],
    ['what it is compared with is not there', { diffRef: 'no-such-ref' }],
    ['the address is not one of this computer', { host: '203.0.113.7' }],
  ])('watch: an error at the start lets go of the thread that reads the code, or lay would never end: %s', async (_, { fails, ...options }: { fails?: boolean; diffRef?: string; host?: string }) => {
    const wroot = mkdtempSync(path.join(tmp, 'watch fails '));
    let disposed = 0;
    class Incremental {
      constructor(readonly options: AnalyzeOptions) {}
      async init(): Promise<Model> {
        if (fails) throw new Error('too many files');
        return sampleModel();
      }
      isRelevant(): boolean {
        return false;
      }
      async update(): Promise<{ model: Model; changedFiles: string[] }> {
        return { model: sampleModel(), changedFiles: [] };
      }
      dispose(): void {
        disposed++;
      }
    }
    await expect(
      runServe({ root: wroot, outDir: defaultOutDir(wroot), uiDir, port: 0, watch: true, log: () => undefined, analyzer: { analyze: async () => sampleModel(), IncrementalAnalyzer: Incremental }, ...options }),
    ).rejects.toThrow();
    expect(disposed).toBe(1);
  });

  it('watch with a saved model: the page is told when the background analysis ends, even if nothing changed', async () => {
    const wroot = path.join(tmp, 'watch bg same');
    mkdirSync(wroot, { recursive: true });
    const outDir = defaultOutDir(wroot);
    await saveModel(outDir, sampleModel());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    class SameIncremental {
      constructor(readonly options: AnalyzeOptions) {}
      async init(): Promise<Model> {
        await gate;
        return sampleModel();
      }
      isRelevant(): boolean {
        return false;
      }
      async update(): Promise<{ model: Model; changedFiles: string[] }> {
        return { model: sampleModel(), changedFiles: [] };
      }
      dispose(): void {}
    }
    const session = await runServe({
      root: wroot,
      outDir,
      uiDir,
      port: 0,
      watch: true,
      log: () => undefined,
      analyzer: { analyze: async () => sampleModel(), IncrementalAnalyzer: SameIncremental },
    });
    const ac = new AbortController();
    try {
      const reader = (await fetch(session.url + '/api/events', { signal: ac.signal })).body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes(': connected')) text += decoder.decode((await reader.read()).value, { stream: true });
      const metaNow = async () => (await (await fetch(session.url + '/api/meta')).json()) as MetaResponse;
      expect((await metaNow()).refreshing).toBe(true);
      release();
      await session.ready;
      const deadline = Date.now() + 4000;
      let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined; // never abandon a read()
      while (!text.includes('event: model')) {
        if (Date.now() > deadline) throw new Error('the page was not told that the analysis ended');
        pending ??= reader.read();
        const chunk = await Promise.race([pending, sleep(100).then(() => null)]);
        if (!chunk) continue;
        pending = undefined;
        if (chunk.done) throw new Error('SSE stream ended');
        text += decoder.decode(chunk.value, { stream: true });
      }
      const after = await metaNow();
      expect(after.refreshing).toBe(false);
      expect(after.revision).toBe(0);
    } finally {
      ac.abort();
      await session.stop();
    }
  });
});

describe('check: report and formatting', () => {
  const ix = new ModelIndex(sampleModel());
  const views = ix.allIssues().map((i) => issueView(ix, i));
  const base = { rootName: 'sample-app', typecheck: { enabled: true, files: 10, ms: 120 }, dependenciesInstalled: true, hasRules: false };

  it('formatIssueLine is file:line:col  severity  kind  message', () => {
    const i = views.find((v) => v.kind === 'unresolved-import')!;
    expect(formatIssueLine(i)).toBe(`${P.USER_CARD}:4:${i.col}  error  unresolved-import  ${i.message}`);
    expect(formatIssueLine({ ...i, message: 'two\n  lines' })).toMatch(/ {2}two lines$/);
    expect(atOrAbove('error', 'warn')).toBe(true);
    expect(atOrAbove('info', 'warn')).toBe(false);
    expect(atOrAbove('warn', 'warn')).toBe(true);
  });

  it('text: grouped by file (sorted by file, line, col), --severity filter, summary, fail-on', () => {
    const r = buildCheckReport(views, { ...base, severity: 'warn', failOn: 'error' });
    expect(r.counts).toEqual({ error: 6, warn: 3, info: 2 });
    expect(r.failing).toBe(6);
    expect(r.issues.map((i) => i.severity)).not.toContain('info');
    expect(r.issues.map((i) => `${i.file}:${i.line}`)).toEqual([...r.issues].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line)).map((i) => `${i.file}:${i.line}`));
    const t = formatCheck(r, 'text');
    const lines = t.trimEnd().split('\n');
    // Blank line between files, none within a file.
    const blocks = t.trimEnd().split('\n\n');
    const files = new Set(r.issues.map((i) => i.file));
    expect(blocks).toHaveLength(files.size + 1);
    for (const b of blocks.slice(0, -1)) expect(new Set(b.split('\n').map((l) => l.split(':')[0])).size).toBe(1);
    for (const l of lines.slice(0, -1)) if (l) expect(l).toMatch(/^[^ ]+:\d+:\d+ {2}(error|warn) {2}[a-z-]+ {2}\S/);
    expect(lines[lines.length - 1]).toBe(
      `11 issues: 6 error · 3 warn · 2 info · 9 shown in ${files.size} files (2 below --severity warn) · typecheck on (10 files, 120 ms) · FAIL: 6 at/above error`,
    );
    expect(formatCheck(buildCheckReport(views, { ...base, severity: 'warn', failOn: 'error' }), 'text')).toBe(t);

    const none = buildCheckReport(views, { ...base, severity: 'error', failOn: 'none' });
    expect(none.failing).toBe(0);
    expect(formatCheck(none).trimEnd().split('\n').pop()).toMatch(/· fail-on none$/);
    const warnOnly = buildCheckReport(views.filter((v) => v.severity !== 'error'), { ...base, severity: 'info', failOn: 'error' });
    expect(warnOnly.failing).toBe(0);
    expect(formatCheck(warnOnly).trimEnd().split('\n').pop()).toMatch(/ok: nothing at\/above error$/);
    const empty = buildCheckReport([], { ...base, typecheck: { enabled: false, reason: 'node_modules missing' }, dependenciesInstalled: false, severity: 'warn', failOn: 'error' });
    expect(formatCheck(empty)).toBe('no issues · typecheck off (node_modules missing) · dependencies not installed · ok: nothing at/above error\n');
  });

  it('--since report: new issues, fixed count; md and json', () => {
    const r = buildCheckReport(views.slice(0, 2), { ...base, severity: 'info', failOn: 'warn', since: 'main', fixed: 3, hasRules: true, rulesErrors: ['lay.rules.json: rules[0]: bad'] });
    expect(r.since).toBe('main');
    expect(r.fixed).toBe(3);
    const t = formatCheck(r);
    expect(t.split('\n')[0]).toBe('lay.rules.json: rules[0]: bad');
    expect(t.trimEnd().split('\n').pop()).toMatch(/^2 new since main: .* · 3 fixed · typecheck on .* · rules \(1 error\) · FAIL: 1 at\/above warn$/);
    const md = formatCheck(r, 'md');
    expect(md).toMatch(/^# lay check: `sample-app` \(new since `main`\)/);
    expect(md).toMatch(/^## `[^`]+` \(\d+\)$/m);
    expect(md).toMatch(/^- `[^`]+:\d+:\d+` \*\*(error|warn|info)\*\* [a-z-]+: /m);
    const j = JSON.parse(formatCheck(r, 'json')) as typeof r;
    expect(j).toEqual(r);
    expect(Object.keys(j).pop()).toBe('issues');
  });

  it('check validates its arguments before analyzing (one-line error, exit 2 = could not run, nothing on stdout)', async () => {
    for (const [args, re] of [
      [['check', '--severity', 'fatal'], /--severity must be error, warn or info/],
      [['check', '--fail-on', 'sometimes'], /--fail-on must be error, warn, info or none/],
      [['check', '--format', 'xml'], /--format must be text, md or json/],
      [['check', '--typecheck', 'maybe'], /--typecheck must be auto, on or off/],
      [['check', 'a', 'b'], /check takes at most one directory/],
      [['check', path.join(tmp, 'nope')], /not a directory/],
    ] as Array<[string[], RegExp]>) {
      const r = await run(args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err.trim().split('\n')).toHaveLength(1);
      expect(r.err).toMatch(re);
      expect(r.out).toBe('');
    }
    expect((await run(['scan', '--typecheck', 'maybe'])).err).toMatch(/--typecheck must be auto, on or off/);
    expect((await run(['serve', '--typecheck', 'maybe'])).code).toBe(2);
  });
});

describe('query broken', () => {
  it('text (summary + one issue per line, worst first), --json, filters and paging', async () => {
    const t = await run(['query', 'broken']);
    expect(t.code, t.err).toBe(0);
    const lines = t.out.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^11 issues · 6 error · 3 warn · 2 info · unresolved-import 1, .* · typecheck on \(10 files, 120 ms\)$/);
    expect(lines.slice(1).map((l) => l.split('  ')[1])).toEqual([...Array(6).fill('error'), ...Array(3).fill('warn'), ...Array(2).fill('info')]);
    expect((await run(['query', 'broken'])).out).toBe(t.out);

    const j = await run(['query', 'broken', '--json', '--severity', 'warn', '--limit', '2']);
    const r = JSON.parse(j.out) as IssuesResponse;
    expect(r.total).toBe(9);
    expect(r.issues).toHaveLength(2);
    const paged = await run(['query', 'broken', '--severity', 'warn', '--limit', '2', '--offset', '2']);
    expect(paged.out).toMatch(/\.\.\. 5 more \(--offset 4\)\n$/);
    const exact = JSON.parse((await run(['query', 'broken', '--json', '--severity', 'error,info'])).out) as IssuesResponse;
    expect(new Set(exact.issues.map((i) => i.severity))).toEqual(new Set(['error', 'info']));
    const kinds = JSON.parse((await run(['query', 'broken', '--json', '--kind', 'import-cycle,unused-export'])).out) as IssuesResponse;
    expect(kinds.issues.map((i) => i.kind).sort()).toEqual(['import-cycle', 'unused-export', 'unused-export']);
    const scoped = JSON.parse((await run(['query', 'broken', '--json', '--scope', 'chunk:test'])).out) as IssuesResponse;
    expect(scoped.issues.map((i) => i.kind)).toEqual(['undeclared-dependency']);
    const q = JSON.parse((await run(['query', 'broken', '--json', '--filter', 'location'])).out) as IssuesResponse;
    expect(q.issues.map((i) => i.target)).toEqual(['location']);
    expect((await run(['query', 'broken', '--kind', 'bogus'])).err).toMatch(/unknown issue kind "bogus"/);
    expect((await run(['query', 'broken', '--severity', 'fatal'])).err).toMatch(/--severity must be error, warn or info/);
  });

  it('applies <root>/lay.rules.json', async () => {
    const rules = path.join(root, 'lay.rules.json');
    writeFileSync(rules, JSON.stringify({ rules: [{ name: 'no hooks to api', from: 'src/hooks/**', to: 'src/api/**' }] }));
    try {
      const r = JSON.parse((await run(['query', 'broken', '--json', '--kind', 'rule-violation'])).out) as IssuesResponse;
      expect(r.total).toBe(4);
      expect(r.issues.every((i) => i.target === 'no hooks to api')).toBe(true);
      writeFileSync(rules, '{ broken');
      const bad = await run(['query', 'broken']);
      expect(bad.code).toBe(0);
      expect(bad.out.split('\n')[1]).toMatch(/^lay\.rules\.json: /);
    } finally {
      rmSync(rules, { force: true });
    }
  });
});

describe('scan stats and diff issues', () => {
  it('scanStats carries issue counts, typecheck and dependenciesInstalled (rules included)', () => {
    const rules = parseRules(JSON.stringify({ rules: [{ name: 'r', from: 'src/hooks/**', to: 'src/api/**' }] }));
    const s = scanStats(sampleModel(), '/x/model.ndjson', 12, new ModelIndex(sampleModel(), { rules }));
    expect(s.issues).toEqual({ error: 10, warn: 3, info: 2 });
    expect(s.typecheck).toEqual({ enabled: true, files: 10, ms: 120 });
    expect(s.dependenciesInstalled).toBe(true);
    expect(scanStats(sampleModel(), '/x/model.ndjson', 12).issues).toEqual({ error: 6, warn: 3, info: 2 });
  });

  it('formatDiff lists newly broken and fixed issues', () => {
    const d = diffModels(sampleModel(), sampleModelChanged());
    const t = formatDiff(d, 'text');
    expect(t).toMatch(/^issues \+2 -2$/m);
    expect(t).toMatch(/^newly broken \(2\)\n {2}src\/api\/users\.ts:35:\d+ {2}error {2}call-mismatch {2}/m);
    expect(t).toMatch(/^fixed \(2\)\n {2}src\/api\/client\.ts:24:\d+ {2}error {2}missing-member {2}/m);
    const md = formatDiff(d, 'md');
    expect(md).toMatch(/^\| issues \| 2 \| 2 \| \|$/m);
    expect(md).toMatch(/^## Newly broken \(2\)$/m);
    expect(md).toMatch(/^## Fixed \(2\)$/m);
    const same = diffModels(sampleModel(), sampleModel());
    expect(formatDiff(same, 'text')).toMatch(/^issues \+0 -0$/m);
  });
});

describe('heap respawn', () => {
  const GB = 1024 * 1024 * 1024;
  const argv = ['C:/node.exe', 'C:/lay/dist/cli.js', 'check', '.', '--since', 'main'];
  it('targets min(16384 MB, 60% of RAM or of the container limit)', () => {
    expect(targetHeapMB(16 * GB)).toBe(Math.floor(0.6 * 16 * 1024));
    expect(targetHeapMB(64 * GB)).toBe(16384);
    expect(targetHeapMB(64 * GB, 4 * GB)).toBe(Math.floor(0.6 * 4 * 1024));
    expect(targetHeapMB(8 * GB, 0)).toBe(Math.floor(0.6 * 8 * 1024));
    expect(targetHeapMB(8 * GB, 2 ** 62)).toBe(Math.floor(0.6 * 8 * 1024));
  });

  it('respawns with --max-old-space-size, preserving execArgv and argv', () => {
    const plan = heapRespawnPlan({ env: {}, heapLimitBytes: 4 * GB, totalMemBytes: 16 * GB, execArgv: ['--enable-source-maps'], argv });
    expect(plan).toEqual({ maxOldSpaceMB: 9830, args: ['--enable-source-maps', '--max-old-space-size=9830', 'C:/lay/dist/cli.js', 'check', '.', '--since', 'main'] });
  });

  it('has many files open at once itself, and leaves the program of `lay live run` as it is', () => {
    const cli = ['node', 'cli.js'];
    expect(respawnEnv({ KEEP: 'me' }, [...cli, 'serve', '.'])).toEqual({ KEEP: 'me', UV_THREADPOOL_SIZE: '16', LAY_NO_RESPAWN: '1' });
    expect(respawnEnv({ KEEP: 'me' }, [...cli, 'live', 'run', '--', 'npm', 'start'])).toEqual({ KEEP: 'me', LAY_NO_RESPAWN: '1' });
    expect(respawnEnv({ UV_THREADPOOL_SIZE: '6' }, [...cli, 'live', 'run', '--', 'npm', 'start']).UV_THREADPOOL_SIZE).toBe('6');
  });

  it('does not respawn when disabled, already large enough, or set explicitly', () => {
    const base = { heapLimitBytes: 4 * GB, totalMemBytes: 16 * GB, execArgv: [] as string[], argv };
    expect(heapRespawnPlan({ ...base, env: { LAY_NO_RESPAWN: '1' } })).toBeUndefined();
    expect(heapRespawnPlan({ ...base, env: {}, heapLimitBytes: 10 * GB })).toBeUndefined();
    expect(heapRespawnPlan({ ...base, env: {}, execArgv: ['--max-old-space-size=2048'] })).toBeUndefined();
    expect(heapRespawnPlan({ ...base, env: { NODE_OPTIONS: '--max_old_space_size=3000' } })).toBeUndefined();
    expect(heapRespawnPlan({ ...base, env: {}, argv: ['node'] })).toBeUndefined();
    expect(heapRespawnPlan({ ...base, env: {}, totalMemBytes: 1024 })).toBeUndefined();
    expect(heapRespawnPlan({ ...base, env: { LAY_NO_RESPAWN: '0' } })).toBeDefined();
  });
});

describe('serve/watch apply lay.rules.json', () => {
  const ruleFile = (dir: string, rules: unknown): void => writeFileSync(path.join(dir, 'lay.rules.json'), JSON.stringify({ rules }));
  const fetchJson = async <T>(url: string): Promise<T> => (await (await fetch(url)).json()) as T;

  it('serve reads the rules at start', async () => {
    const sroot = path.join(tmp, 'rules serve');
    mkdirSync(sroot, { recursive: true });
    ruleFile(sroot, [{ name: 'no hooks to api', from: 'src/hooks/**', to: 'src/api/**' }]);
    const session = await runServe({ root: sroot, outDir: defaultOutDir(sroot), uiDir, port: 0, log: () => undefined, analyzer: { analyze: async () => sampleModel(), IncrementalAnalyzer: class {} as never } });
    try {
      expect((await fetchJson<MetaResponse>(session.url + '/api/meta')).hasRules).toBe(true);
      expect((await fetchJson<IssuesResponse>(session.url + '/api/issues?kind=rule-violation')).total).toBe(4);
    } finally {
      await session.stop();
    }
  });

  it('watch re-applies the rules when lay.rules.json changes or disappears (no re-analysis)', async () => {
    const wroot = path.join(tmp, 'rules watch');
    mkdirSync(wroot, { recursive: true });
    ruleFile(wroot, [{ name: 'no hooks to api', from: 'src/hooks/**', to: 'src/api/**' }]);
    let updates = 0;
    class Incremental {
      constructor(readonly options: AnalyzeOptions) {}
      async init(): Promise<Model> {
        return sampleModel();
      }
      isRelevant(abs: string): boolean {
        return abs.endsWith('.ts');
      }
      async update(): Promise<{ model: Model; changedFiles: string[] }> {
        updates++;
        return { model: sampleModel(), changedFiles: [] };
      }
      dispose(): void {}
    }
    const logs: string[] = [];
    const session = await runServe({ root: wroot, outDir: defaultOutDir(wroot), uiDir, port: 0, watch: true, debounceMs: 30, log: (l) => logs.push(l), analyzer: { analyze: async () => sampleModel(), IncrementalAnalyzer: Incremental } });
    const waitRevision = async (rev: number): Promise<MetaResponse> => {
      const deadline = Date.now() + 8000;
      for (;;) {
        const meta = await fetchJson<MetaResponse>(session.url + '/api/meta');
        if (meta.revision >= rev) return meta;
        if (Date.now() > deadline) throw new Error(`revision ${rev} not reached; logs: ${logs.join(' | ')}`);
        await sleep(50);
      }
    };
    try {
      expect((await fetchJson<IssuesResponse>(session.url + '/api/issues?kind=rule-violation')).total).toBe(4);
      await sleep(200); // let the watcher settle
      ruleFile(wroot, [{ name: 'no hooks to state', from: 'src/hooks/**', to: 'src/state/**' }]);
      const m1 = await waitRevision(1);
      expect(m1.hasRules).toBe(true);
      const r1 = await fetchJson<IssuesResponse>(session.url + '/api/issues?kind=rule-violation');
      expect(r1.issues.every((i) => i.target === 'no hooks to state')).toBe(true);
      expect(logs.some((l) => /lay\.rules\.json applied \(1 rule\)/.test(l))).toBe(true);
      rmSync(path.join(wroot, 'lay.rules.json'));
      const m2 = await waitRevision(2);
      expect(m2.hasRules).toBe(false);
      expect((await fetchJson<IssuesResponse>(session.url + '/api/issues?kind=rule-violation')).total).toBe(0);
      expect(updates).toBe(0);
    } finally {
      await session.stop();
    }
  });
});
