import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IncrementalAnalyzer, analyze } from '../src/analyze/index.js';
import type { Model } from '../src/model/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'sample-app');
const TMP_BASE = process.env.LAY_TEST_TMP ?? os.tmpdir();

let workDir: string;
let root: string;
let inc: IncrementalAnalyzer;
let current: Model;

const comparable = (m: Model) => JSON.stringify({ ...m, generatedAt: '' });
const abs = (rel: string) => path.join(root, ...rel.split('/'));
const read = (rel: string) => fs.readFileSync(abs(rel), 'utf8');
const write = (rel: string, text: string) => fs.writeFileSync(abs(rel), text);
const hasRel = (m: Model, id: string) => m.relations.some((r) => r.id === id);

async function expectMatchesFresh(m: Model): Promise<void> {
  const fresh = await analyze({ root });
  expect(comparable(m)).toBe(comparable(fresh));
}

beforeAll(async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true });
  workDir = fs.mkdtempSync(path.join(TMP_BASE, 'lay-incremental-'));
  root = path.join(workDir, 'sample-app');
  fs.cpSync(FIXTURE, root, { recursive: true });
  inc = new IncrementalAnalyzer({ root });
  current = await inc.init();
});

afterAll(() => {
  inc?.dispose();
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
});

describe('IncrementalAnalyzer', () => {
  it('init() equals a fresh analyze() of the same tree', async () => {
    await expectMatchesFresh(current);
    expect(current.entities.some((e) => e.id === 'sym:src/services/format.ts#formatName')).toBe(true);
  });

  it('isRelevant() accepts source files under the root and rejects the rest', () => {
    expect(inc.isRelevant(abs('src/main.ts'))).toBe(true);
    expect(inc.isRelevant(abs('src/brand-new.tsx'))).toBe(true);
    expect(inc.isRelevant(abs('src/lib/helpers.js'))).toBe(true);
    expect(inc.isRelevant(abs('package.json'))).toBe(false);
    expect(inc.isRelevant(abs('README.md'))).toBe(false);
    expect(inc.isRelevant(path.join(root, 'node_modules', 'react', 'index.d.ts'))).toBe(false);
    expect(inc.isRelevant(path.join(root, '.lay', 'model.ts'))).toBe(false);
    expect(inc.isRelevant(path.join(workDir, 'outside.ts'))).toBe(false);
  });

  it('update() with only irrelevant paths changes nothing', async () => {
    const { model, changedFiles } = await inc.update([abs('README.md')]);
    expect(changedFiles).toEqual([]);
    expect(comparable(model)).toBe(comparable(current));
    current = model;
  });

  it('update() with an unmodified source file reports no changes', async () => {
    const { model, changedFiles } = await inc.update([abs('src/main.ts')]);
    expect(changedFiles).toEqual([]);
    expect(comparable(model)).toBe(comparable(current));
    current = model;
  });

  it('renaming a function and its call site matches a fresh analysis', async () => {
    write('src/services/format.ts', read('src/services/format.ts').replace('export function formatName(', 'export function displayName('));
    const settings = 'app/(tabs)/settings.tsx';
    write(settings, read(settings).replace("import { formatName } from '@/services';", "import { displayName } from '@/services';").replace('const label = formatName(', 'const label = displayName('));

    const { model, changedFiles } = await inc.update([abs('src/services/format.ts'), abs(settings)]);
    await expectMatchesFresh(model);

    // the renamed symbol and its call site
    expect(model.entities.some((e) => e.id === 'sym:src/services/format.ts#formatName')).toBe(false);
    expect(model.entities.find((e) => e.id === 'sym:src/services/format.ts#displayName')?.kind).toBe('function');
    const call = model.relations.find((r) => r.id === 'calls|sym:app/(tabs)/settings.tsx#SettingsScreen|sym:src/services/format.ts#displayName');
    expect(call?.evidence[0]).toMatchObject({ line: 9, col: 17 });
    expect(call?.evidence[0].text.startsWith('const label = displayName({')).toBe(true);
    // the barrel re-export now points at the new name
    expect(hasRel(model, 'exports|file:src/services/index.ts|sym:src/services/format.ts#displayName')).toBe(true);
    // importers that were not edited lost their (now broken) formatName relations
    expect(hasRel(model, 'calls|sym:src/services/api.ts#fetchUser|sym:src/services/format.ts#formatName')).toBe(false);
    expect(hasRel(model, 'calls|sym:app/index.tsx#HomeScreen|sym:src/services/format.ts#formatName')).toBe(false);

    expect(changedFiles).toEqual([
      'app/(tabs)/settings.tsx',
      'app/index.tsx',
      'src/services/api.ts',
      'src/services/format.test.ts',
      'src/services/format.ts',
      'src/services/index.ts',
    ]);
    current = model;
  });

  it('deleting a file drops its entities and re-resolves its importers', async () => {
    fs.rmSync(abs('src/services/cycleB.ts'));
    const { model, changedFiles } = await inc.update([abs('src/services/cycleB.ts')]);
    await expectMatchesFresh(model);

    expect(model.entities.some((e) => e.file === 'src/services/cycleB.ts')).toBe(false);
    expect(model.relations.some((r) => r.from.includes('cycleB.ts') || r.to.includes('cycleB.ts'))).toBe(false);
    expect(model.issues.find((i) => i.file === 'src/services/cycleA.ts')).toMatchObject({
      id: 'unresolved-import|src/services/cycleA.ts|file:src/services/cycleA.ts|./cycleB|0',
      kind: 'unresolved-import',
      line: 1,
      target: './cycleB',
    });
    expect(changedFiles).toEqual(['src/services/cycleA.ts', 'src/services/cycleB.ts']);
    current = model;
  });

  it('adding a file creates its entities and resolves a previously broken import', async () => {
    expect(current.issues.some((i) => i.file === 'src/broken.ts' && i.kind === 'unresolved-import')).toBe(true);
    write('src/does-not-exist.ts', "export const missing: number | undefined = undefined;\n");
    const { model, changedFiles } = await inc.update([abs('src/does-not-exist.ts')]);
    await expectMatchesFresh(model);

    expect(model.entities.find((e) => e.id === 'file:src/does-not-exist.ts')?.parent).toBe('chunk:src');
    expect(model.entities.find((e) => e.id === 'sym:src/does-not-exist.ts#missing')?.kind).toBe('variable');
    expect(model.issues.some((i) => i.file === 'src/broken.ts')).toBe(false);
    const imp = model.relations.find((r) => r.id === 'imports|file:src/broken.ts|file:src/does-not-exist.ts');
    expect(imp?.evidence[0]).toMatchObject({ line: 1, text: "import { missing } from './does-not-exist';" });
    expect(hasRel(model, 'references|sym:src/broken.ts#value|sym:src/does-not-exist.ts#missing')).toBe(true);
    expect(changedFiles).toEqual(['src/broken.ts', 'src/does-not-exist.ts']);
    current = model;
  });

  it('a change to a symbol type propagates to importers through the barrel', async () => {
    // change slugify's return type: importers' facts do not change, but the model must still match fresh
    write('src/services/format.ts', read('src/services/format.ts').replace('export default function slugify(text: string): string {', 'export default function slugify(text: string): string | undefined {'));
    const { model, changedFiles } = await inc.update([abs('src/services/format.ts')]);
    await expectMatchesFresh(model);
    expect(changedFiles).toContain('src/services/format.ts');
    expect(model.entities.find((e) => e.id === 'sym:src/services/format.ts#slugify')?.signature).toBe(
      'export default function slugify(text: string): string | undefined',
    );
    current = model;
  });

  it('accepts several edits in one batch, including a new and a removed file', async () => {
    write('src/hooks/useToggle.ts', "import { useState } from 'react';\n\nexport function useToggle(initial = false) {\n  const [on, setOn] = useState(initial);\n  return { on, toggle: () => setOn((v) => !v) };\n}\n");
    fs.rmSync(abs('src/lib/legacy.js'));
    write('src/main.ts', read('src/main.ts').replace('bootstrap();', 'void bootstrap();'));
    const { model, changedFiles } = await inc.update([abs('src/hooks/useToggle.ts'), abs('src/lib/legacy.js'), abs('src/main.ts')]);
    await expectMatchesFresh(model);
    expect(model.entities.find((e) => e.id === 'sym:src/hooks/useToggle.ts#useToggle')?.kind).toBe('hook');
    expect(model.entities.some((e) => e.file === 'src/lib/legacy.js')).toBe(false);
    expect(changedFiles).toEqual(['src/hooks/useToggle.ts', 'src/lib/legacy.js', 'src/main.ts']);
    expect(model.relations.find((r) => r.id === 'calls|file:src/main.ts|sym:src/main.ts#bootstrap')?.evidence[0]).toMatchObject({
      line: 9,
      col: 6,
      text: 'void bootstrap();',
    });
    current = model;
  });

  it('never writes into the analyzed copy', () => {
    expect(fs.existsSync(path.join(root, '.lay'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'tsconfig.tsbuildinfo'))).toBe(false);
  });
});
