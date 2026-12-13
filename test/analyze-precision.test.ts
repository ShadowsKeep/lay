/**
 * Precision harness for real repositories (opt-in; skipped unless LAY_PRECISION is set).
 *
 *   LAY_PRECISION="C:/path/repo-a;C:/path/repo-b" npx vitest run test/analyze-precision.test.ts
 *
 * For each repo: analyze with typecheck 'auto' and 'off', record wall time and issue counts by
 * kind/severity, and write the error issues (with evidence) to <tmp>/lay-precision-<name>.json.
 * Repos are only read. With LAY_PRECISION_INC=1 the repo (minus node_modules/.git) is copied to the
 * temp dir with node_modules linked back, and an incremental edit is checked against a fresh analyze().
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IncrementalAnalyzer, analyze } from '../src/analyze/index.js';
import type { Model } from '../src/model/types.js';

const TMP_BASE = process.env.LAY_TEST_TMP ?? os.tmpdir();
const REPOS = (process.env.LAY_PRECISION ?? '')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);

function counts(m: Model): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of m.issues) out[`${i.kind}/${i.severity}`] = (out[`${i.kind}/${i.severity}`] ?? 0) + 1;
  return out;
}

const comparable = (m: Model) => JSON.stringify({ ...m, generatedAt: '' });

describe.runIf(REPOS.length > 0)('precision on real repositories', () => {
  for (const repo of REPOS) {
    const name = path.basename(repo);
    it(`${name}: issue counts and timings`, async () => {
      let t = Date.now();
      const on = await analyze({ root: repo, typecheck: 'auto' });
      const msAuto = Date.now() - t;
      t = Date.now();
      const off = await analyze({ root: repo, typecheck: 'off' });
      const msOff = Date.now() - t;
      const summary = {
        repo,
        files: on.entities.filter((e) => e.kind === 'file').length,
        dependenciesInstalled: on.dependenciesInstalled,
        typecheck: on.typecheck,
        msAuto,
        msOff,
        countsAuto: counts(on),
        countsOff: counts(off),
        errors: on.issues.filter((i) => i.severity === 'error'),
        warnings: on.issues.filter((i) => i.severity !== 'error'),
      };
      fs.mkdirSync(TMP_BASE, { recursive: true });
      fs.writeFileSync(path.join(TMP_BASE, `lay-precision-${name}.json`), JSON.stringify(summary, null, 1));
      console.log(JSON.stringify({ ...summary, errors: summary.errors.length, warnings: summary.warnings.length }));
      if (process.env.LAY_PRECISION_STRICT) expect(summary.errors).toEqual([]);
    }, 900_000);

    it.runIf(!!process.env.LAY_PRECISION_INC)(`${name}: incremental edits equal a fresh analyze()`, async () => {
      const work = fs.mkdtempSync(path.join(TMP_BASE, 'lay-precision-inc-'));
      const root = path.join(work, name);
      try {
        fs.cpSync(repo, root, {
          recursive: true,
          filter: (src) => {
            const b = path.basename(src);
            return b !== 'node_modules' && b !== '.git';
          },
        });
        const nm = path.join(repo, 'node_modules');
        if (fs.existsSync(nm)) fs.symlinkSync(nm, path.join(root, 'node_modules'), 'junction');
        const inc = new IncrementalAnalyzer({ root, typecheck: 'auto' });
        const base = await inc.init();
        // the most-imported file (a hub) and a file nothing imports (a leaf)
        const indeg = new Map<string, number>();
        for (const r of base.relations) if (r.kind === 'imports' && r.to.startsWith('file:')) indeg.set(r.to, (indeg.get(r.to) ?? 0) + 1);
        const tsFiles = base.entities.filter((e) => e.kind === 'file' && /\.tsx?$/.test(e.file ?? '') && !(e.file ?? '').endsWith('.d.ts'));
        const hub = tsFiles.slice().sort((a, b) => (indeg.get(b.id) ?? 0) - (indeg.get(a.id) ?? 0) || (a.id < b.id ? -1 : 1))[0];
        const leaf = tsFiles.find((e) => !indeg.has(e.id))!;
        const timings: Record<string, number> = {};
        for (const target of [leaf, hub]) {
          const abs = path.join(root, ...(target.file as string).split('/'));
          const orig = fs.readFileSync(abs, 'utf8');
          fs.writeFileSync(abs, `${orig}\nexport const __layProbe = 1;\n`);
          let t = Date.now();
          const { model } = await inc.update([abs]);
          timings[`edit ${target.file} (${indeg.get(target.id) ?? 0} importers)`] = Date.now() - t;
          expect(comparable(model)).toBe(comparable(await analyze({ root, typecheck: 'auto' })));
          fs.writeFileSync(abs, orig);
          t = Date.now();
          const restored = await inc.update([abs]);
          timings[`restore ${target.file}`] = Date.now() - t;
          expect(comparable(restored.model)).toBe(comparable(base));
        }
        inc.dispose();
        console.log(JSON.stringify({ repo, timings }));
        fs.writeFileSync(path.join(TMP_BASE, `lay-precision-inc-${name}.json`), JSON.stringify({ repo, timings }, null, 1));
      } finally {
        // Remove the node_modules link itself first (never recurse through it into the real repo).
        const link = path.join(root, 'node_modules');
        let linkGone = true;
        try {
          if (fs.lstatSync(link).isSymbolicLink()) fs.rmdirSync(link);
          else linkGone = false;
        } catch (e) {
          linkGone = (e as NodeJS.ErrnoException).code === 'ENOENT';
        }
        if (linkGone) fs.rmSync(work, { recursive: true, force: true });
      }
    }, 1_800_000);
  }
});
