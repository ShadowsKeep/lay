/**
 * End-to-end CLI tests with the real analyzer: scan the shared fixture, query the result,
 * live watch updates over SSE, and `lay diff` against a temporary git repository.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityDetail, MetaResponse, ModelDiff, ModelEvent, SourceExcerpt } from '../src/model/api.js';
import type { Model } from '../src/model/types.js';
import { type CliIO, type ScanStats, type ServeSession, main } from '../src/cli.js';
import { loadModel } from '../src/store/index.js';

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'sample-app');
const TMP_BASE = process.env.LAY_TEST_TMP || os.tmpdir();
let tmp: string;

async function run(argv: string[], extra: Partial<CliIO> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd: tmp, ...extra });
  return { code, out, err };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function withoutTime(m: Model): Omit<Model, 'generatedAt'> {
  const { generatedAt: _ignored, ...rest } = m;
  return rest;
}

function gitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

beforeAll(() => {
  tmp = mkdtempSync(path.join(TMP_BASE, 'lay e2e '));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('scan + query on the fixture', () => {
  it('scan --json writes model.ndjson + .gitignore, never writes into the analyzed root, and is deterministic', async () => {
    const out1 = path.join(tmp, 'out one');
    const out2 = path.join(tmp, 'out two');
    const r1 = await run(['scan', FIXTURE, '--out', out1, '--json']);
    expect(r1.code, r1.err).toBe(0);
    const stats = JSON.parse(r1.out) as ScanStats;
    expect(stats.rootName).toBe('sample-app');
    expect(stats.files).toBeGreaterThan(10);
    expect(stats.relations).toBeGreaterThan(0);
    // lay reports where it really wrote: the temp folder may be spelled as a Windows short name (LONGNA~1).
    expect(stats.model).toBe(realpathSync.native(path.join(out1, 'model.ndjson')).replace(/\\/g, '/'));
    expect(stats.issues.error + stats.issues.warn + stats.issues.info).toBeGreaterThanOrEqual(0);
    expect(typeof stats.typecheck.enabled).toBe('boolean');
    expect(readFileSync(path.join(out1, '.gitignore'), 'utf8').trim()).toBe('*');
    expect(existsSync(path.join(FIXTURE, '.lay'))).toBe(false);
    expect(r1.err).toMatch(/analysis done/); // progress goes to stderr

    const r2 = await run(['scan', FIXTURE, '--out', out2]);
    expect(r2.code, r2.err).toBe(0);
    expect(r2.out).toMatch(/^scanned sample-app in /);
    expect(r2.out).toMatch(/wrote .*model\.ndjson\n$/);
    const m1 = (await loadModel(out1))!;
    const m2 = (await loadModel(out2))!;
    expect(withoutTime(m2)).toEqual(withoutTime(m1));
    // Byte-identical apart from generatedAt.
    const strip = (t: string): string => t.replace(/"generatedAt":"[^"]*"/, '');
    expect(strip(readFileSync(path.join(out2, 'model.ndjson'), 'utf8'))).toBe(strip(readFileSync(path.join(out1, 'model.ndjson'), 'utf8')));
    for (const r of m1.relations) expect(r.evidence.length, r.id).toBeGreaterThan(0);
  });

  it('query commands answer from the scanned model', async () => {
    const out = path.join(tmp, 'out one');
    const cycles = await run(['query', 'cycles', FIXTURE, '--out', out]);
    expect(cycles.code, cycles.err).toBe(0);
    expect(cycles.out).toMatch(/cycle 1\/\d+ .*cycleA\.ts.*cycleB\.ts/);
    const show = await run(['query', 'show', 'fetchUser', FIXTURE, '--out', out, '--json']);
    expect(show.code, show.err).toBe(0);
    const d = JSON.parse(show.out) as EntityDetail;
    expect(d.entity.id).toMatch(/^sym:src\/services\/api\.ts#fetchUser$/);
    const callers = await run(['query', 'callers', d.entity.id, FIXTURE, '--out', out]);
    expect(callers.out).toMatch(/<- calls/);
    expect(callers.out).toMatch(/src\/main\.ts:\d+ {2}/);
  });
});

describe('watch (real analyzer, real fs.watch)', () => {
  it('pushes a model event with changedFiles after an edit, then after a delete', async () => {
    const repo = path.join(tmp, 'watch repo');
    cpSync(FIXTURE, repo, { recursive: true });
    const outDir = path.join(tmp, 'watch out');
    const ac = new AbortController();
    let session: ServeSession | undefined;
    let errText = '';
    const started = new Promise<void>((resolve, reject) => {
      void main(['watch', repo, '--port', '0', '--out', outDir], {
        stdout: () => undefined,
        stderr: (t) => (errText += t),
        cwd: tmp,
        signal: ac.signal,
        uiDir: path.join(tmp, 'no-ui'),
        onServe: (s) => {
          session = s;
          resolve();
        },
      }).then((code) => {
        if (!session) reject(new Error(`watch exited with ${code}: ${errText}`));
      });
    });
    await started;
    const s = session!;
    try {
      const res = await fetch(s.url + '/api/events');
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      // One read in flight at a time: an abandoned read() would swallow the next chunk.
      let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
      const waitFor = async (re: RegExp, ms = 15000): Promise<RegExpExecArray> => {
        const deadline = Date.now() + ms;
        for (;;) {
          const m = re.exec(text);
          if (m) return m;
          if (Date.now() > deadline) throw new Error(`timeout waiting for ${re}; got ${JSON.stringify(text)}; log: ${errText}`);
          pending ??= reader.read();
          const chunk = await Promise.race([pending, sleep(250).then(() => null)]);
          if (!chunk) continue;
          pending = undefined;
          if (chunk.done) throw new Error(`SSE stream ended; got ${JSON.stringify(text)}`);
          text += decoder.decode(chunk.value, { stream: true });
        }
      };
      await waitFor(/: connected/);
      await sleep(300); // let the OS watcher settle

      const format = path.join(repo, 'src', 'services', 'format.ts');
      writeFileSync(format, readFileSync(format, 'utf8') + '\nexport function shout(s: string): string {\n  return s.toUpperCase();\n}\n');
      const m1 = await waitFor(/event: model\ndata: (.*)\n\n/);
      const ev1 = JSON.parse(m1[1]) as ModelEvent;
      expect(ev1.revision).toBe(1);
      expect(ev1.changedFiles).toContain('src/services/format.ts');
      const shout = await fetch(s.url + `/api/entity?id=${encodeURIComponent('sym:src/services/format.ts#shout')}`);
      expect(shout.status).toBe(200);
      const meta = (await (await fetch(s.url + '/api/meta')).json()) as MetaResponse;
      expect(meta.revision).toBe(1);
      expect(meta.watching).toBe(true);
      const src = (await (await fetch(s.url + `/api/source?file=${encodeURIComponent('src/services/format.ts')}&line=1`)).json()) as SourceExcerpt;
      expect(src.lines.length).toBeGreaterThan(0);
      await s.idle(); // the save follows the swap
      const saved = (await loadModel(outDir))!;
      expect(saved.entities.some((e) => e.id === 'sym:src/services/format.ts#shout')).toBe(true);

      text = text.slice(m1.index + m1[0].length);
      unlinkSync(path.join(repo, 'src', 'lib', 'legacy.js'));
      const m2 = await waitFor(/event: model\ndata: (.*)\n\n/);
      const ev2 = JSON.parse(m2[1]) as ModelEvent;
      expect(ev2.revision).toBe(2);
      expect(ev2.changedFiles).toContain('src/lib/legacy.js');
      expect((await fetch(s.url + `/api/entity?id=${encodeURIComponent('file:src/lib/legacy.js')}`)).status).toBe(404);
      expect(errText).toMatch(/r1 · .*src\/services\/format\.ts.* · \d+/);
      await reader.cancel().catch(() => undefined);
    } finally {
      ac.abort();
      await s.stop();
    }
  });
});

describe('diff against a git ref', () => {
  it('lay diff HEAD reports the working-tree changes with evidence', async () => {
    if (!gitAvailable()) return;
    const repo = path.join(tmp, 'git repo');
    cpSync(FIXTURE, repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=lay', '-c', 'user.email=lay@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'pipe' });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const format = path.join(repo, 'src', 'services', 'format.ts');
    writeFileSync(format, readFileSync(format, 'utf8') + '\nexport function shout(s: string): string {\n  return s.toUpperCase();\n}\n');

    const json = await run(['diff', 'HEAD', repo, '--format', 'json', '--out', path.join(tmp, 'diff out')]);
    expect(json.code, json.err).toBe(0);
    const d = JSON.parse(json.out) as ModelDiff;
    expect(d.base.source).toBe('git:HEAD');
    expect(d.entities.added.map((e) => e.id)).toContain('sym:src/services/format.ts#shout');
    expect(d.relations.added.some((r) => r.to.id === 'sym:src/services/format.ts#shout' && r.evidence[0].file === 'src/services/format.ts')).toBe(true);
    expect(existsSync(path.join(tmp, 'diff out', 'model.ndjson'))).toBe(true);
    expect(d.stats.issuesAdded).toBe(d.issues.added.length);

    const text = await run(['diff', 'HEAD', repo, '--out', path.join(tmp, 'diff out')]);
    expect(text.code, text.err).toBe(0);
    expect(text.out).toMatch(/^diff git:HEAD -> working tree/);
    expect(text.out).toMatch(/\+\s+function\s+shout\s+:\d+/);
    expect(text.out).toMatch(/src\/services\/format\.ts:\d+ {2}export function shout/);

    const bad = await run(['diff', 'no-such-ref-xyz', repo, '--out', path.join(tmp, 'diff out')]);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/^lay: .*no-such-ref-xyz/m);

    // serve --diff HEAD: the diff is served at /api/diff and announced by meta.hasDiff.
    const ac = new AbortController();
    let session: ServeSession | undefined;
    const done = main(['serve', repo, '--port', '0', '--diff', 'HEAD', '--out', path.join(tmp, 'diff out')], {
      stdout: () => undefined,
      stderr: () => undefined,
      cwd: tmp,
      signal: ac.signal,
      uiDir: path.join(tmp, 'no-ui'),
      onServe: (s) => {
        session = s;
      },
    });
    for (let i = 0; i < 600 && !session; i++) await sleep(50);
    try {
      expect(session).toBeDefined();
      const meta = (await (await fetch(session!.url + '/api/meta')).json()) as MetaResponse;
      expect(meta.hasDiff).toBe(true);
      const served = (await (await fetch(session!.url + '/api/diff')).json()) as ModelDiff;
      expect(served.base.source).toBe('git:HEAD');
      expect(served.entities.added.map((e) => e.id)).toContain('sym:src/services/format.ts#shout');
    } finally {
      ac.abort();
      expect(await done).toBe(0);
    }
  });
});

interface CheckJson {
  rootName: string;
  since?: string;
  severity: string;
  failOn: string;
  counts: { error: number; warn: number; info: number };
  fixed?: number;
  failing: number;
  typecheck: { enabled: boolean; reason?: string };
  issues: Array<{ id: string; kind: string; severity: string; file: string; line: number; col: number; message: string }>;
}

describe('lay check (real analyzer)', () => {
  it('prints file:line:col  severity  kind  message grouped by file, a summary, and exits 1 on errors', async () => {
    const out = path.join(tmp, 'check out');
    const r = await run(['check', FIXTURE, '--out', out]);
    expect(r.code, r.err).toBe(1);
    expect(r.out).toMatch(/^src\/broken\.ts:1:\d+ {2}error {2}unresolved-import {2}Cannot find module '\.\/does-not-exist'$/m);
    expect(r.out).toMatch(/^src\/services\/cycle[AB]\.ts:\d+:\d+ {2}warn {2}import-cycle {2}/m);
    expect(r.out).toMatch(/^src\/[^ ]+:1:1 {2}info {2}orphan-file {2}/m); // default --severity info: everything
    const last = r.out.trimEnd().split('\n').pop()!;
    expect(last).toMatch(/^\d+ issues: \d+ error · \d+ warn · \d+ info · .*typecheck (on|off).*FAIL: \d+ at\/above error$/);
    expect(existsSync(path.join(out, 'model.ndjson'))).toBe(true);
    expect(existsSync(path.join(FIXTURE, '.lay'))).toBe(false);
    // Deterministic.
    expect((await run(['check', FIXTURE, '--out', out])).out).toBe(r.out);

    const none = await run(['check', FIXTURE, '--out', out, '--fail-on', 'none', '--severity', 'warn']);
    expect(none.code).toBe(0);
    expect(none.out).not.toMatch(/ {2}info {2}/);
    expect(none.out.trimEnd().split('\n').pop()).toMatch(/\(\d+ below --severity warn\) · .*fail-on none$/);

    const json = await run(['check', FIXTURE, '--out', out, '--format', 'json', '--severity', 'error']);
    expect(json.code).toBe(1);
    const rep = JSON.parse(json.out) as CheckJson;
    expect(rep.rootName).toBe('sample-app');
    expect(rep.failing).toBeGreaterThan(0);
    expect(rep.issues.length).toBeGreaterThan(0);
    expect(rep.issues.every((i) => i.severity === 'error')).toBe(true);
    expect(rep.counts.error).toBe(rep.issues.length);

    // query broken answers from the model check saved.
    const q = await run(['query', 'broken', FIXTURE, '--out', out, '--severity', 'error']);
    expect(q.code).toBe(0);
    expect(q.out).toMatch(/^src\/broken\.ts:1:\d+ {2}error {2}unresolved-import/m);
  });

  it('--since <ref> shows only newly broken links (throwaway git repo)', async () => {
    if (!gitAvailable()) return;
    const repo = path.join(tmp, 'check git repo');
    cpSync(FIXTURE, repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=lay', '-c', 'user.email=lay@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'pipe' });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const out = path.join(tmp, 'check git out');

    const clean = await run(['check', repo, '--since', 'HEAD', '--out', out]);
    expect(clean.code, clean.err).toBe(0);
    expect(clean.out.trim()).toMatch(/^no new issues since HEAD · 0 fixed · typecheck/);

    // A new broken import (the existing src/broken.ts one is old news), shifted lines elsewhere.
    const main = path.join(repo, 'src', 'main.ts');
    writeFileSync(main, "import { gone } from './gone';\n\n" + readFileSync(main, 'utf8') + '\nvoid gone;\n');
    const api = path.join(repo, 'src', 'services', 'api.ts');
    writeFileSync(api, '// shifted\n// shifted\n' + readFileSync(api, 'utf8'));
    const r = await run(['check', repo, '--since', 'HEAD', '--out', out, '--format', 'json', '--severity', 'info']);
    expect(r.code, r.err).toBe(1);
    const rep = JSON.parse(r.out) as CheckJson;
    expect(rep.since).toBe('HEAD');
    expect(rep.issues.map((i) => [i.kind, i.file, i.line])).toEqual([['unresolved-import', 'src/main.ts', 1]]);
    expect(rep.issues[0].message).toMatch(/\.\/gone/);
    expect(rep.fixed).toBe(0);

    const text = await run(['check', repo, '--since', 'HEAD', '--out', out]);
    expect(text.code).toBe(1);
    expect(text.out).toMatch(/^src\/main\.ts:1:\d+ {2}error {2}unresolved-import {2}Cannot find module '\.\/gone'$/m);
    expect(text.out).not.toMatch(/broken\.ts/);
    expect(text.out.trimEnd().split('\n').pop()).toMatch(/^1 new since HEAD: 1 error · 0 warn · 0 info · in 1 file · 0 fixed · .*FAIL: 1 at\/above error$/);

    // A rules file is applied to both sides: existing violations are not "new".
    writeFileSync(path.join(repo, 'lay.rules.json'), JSON.stringify({ rules: [{ name: 'no services to models', from: 'src/services/**', to: 'src/models/**' }] }));
    const withRules = await run(['check', repo, '--since', 'HEAD', '--out', out, '--format', 'json', '--severity', 'info']);
    const rr = JSON.parse(withRules.out) as CheckJson;
    expect(rr.issues.map((i) => i.kind)).toEqual(['unresolved-import']);
    const now = await run(['check', repo, '--out', out, '--format', 'json', '--severity', 'info', '--fail-on', 'none']);
    expect(now.code).toBe(0);
    expect((JSON.parse(now.out) as CheckJson).issues.some((i) => i.kind === 'rule-violation')).toBe(true);

    const bad = await run(['check', repo, '--since', 'no-such-ref-xyz', '--out', out]);
    expect(bad.code).toBe(2); // could not run, which is not "found problems"
    expect(bad.err).toMatch(/^lay: .*no-such-ref-xyz/m);
  });
});
