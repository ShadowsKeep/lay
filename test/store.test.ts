import { mkdtempSync, promises as fsp, readFileSync, rmSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Entity, Model, Relation } from '../src/model/types.js';
import {
  LEGACY_MODEL_FILE,
  MODEL_FILE,
  MODEL_FORMAT,
  defaultOutDir,
  existingModelPath,
  legacyModelPath,
  loadModel,
  loadRules,
  modelPath,
  saveModel,
} from '../src/store/index.js';
import { sampleModel, sampleModelChanged } from './helpers/sample-model.js';

const TMP_BASE = process.env.LAY_TEST_TMP || os.tmpdir();
const tmp = mkdtempSync(path.join(TMP_BASE, 'lay store '));

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** A v0.1 model: no issues / typecheck / dependenciesInstalled. */
function legacyModel(): Model {
  const { issues: _i, typecheck: _t, dependenciesInstalled: _d, ...rest } = sampleModel();
  return rest as Model;
}

describe('store', () => {
  it('defaultOutDir is <LAY_HOME>/projects/<name>-<hash>, never inside the project; the model is model.ndjson', () => {
    const root = path.join(tmp, 'some repo');
    mkdirSync(root, { recursive: true });
    const dir = defaultOutDir(root);
    expect(path.dirname(dir)).toBe(path.join(process.env.LAY_HOME!, 'projects'));
    expect(path.basename(dir)).toMatch(/^some repo-[0-9a-f]{12}$/);
    expect(defaultOutDir(path.join(root, 'x', '..'))).toBe(dir);
    if (process.platform === 'win32') expect(defaultOutDir(root.toUpperCase())).toBe(dir);
    expect(modelPath(path.join(root, '.lay'))).toBe(path.join(path.resolve(root), '.lay', 'model.ndjson'));
    expect(legacyModelPath(path.join(root, '.lay'))).toBe(path.join(path.resolve(root), '.lay', 'model.json'));
    expect(MODEL_FILE).toBe('model.ndjson');
    expect(LEGACY_MODEL_FILE).toBe('model.json');
  });

  it('round-trips a model as NDJSON (header line, then one tagged record per line) and writes .gitignore', async () => {
    const out = path.join(tmp, 'roundtrip', '.lay');
    const model = sampleModel();
    const file = await saveModel(out, model);
    expect(file).toBe(path.join(path.resolve(out), 'model.ndjson'));
    const text = readFileSync(file, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    const lines = text.slice(0, -1).split('\n');
    expect(lines).toHaveLength(1 + model.entities.length + model.relations.length + model.issues.length);
    const header = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(header.format).toBe(MODEL_FORMAT);
    expect(Object.keys(header)[0]).toBe('format');
    expect(header).not.toHaveProperty('entities');
    expect(header).not.toHaveProperty('relations');
    expect(header).not.toHaveProperty('issues');
    // Every other Model field lives in the header.
    for (const k of Object.keys(model)) if (k !== 'entities' && k !== 'relations' && k !== 'issues') expect(header[k]).toEqual(model[k as keyof Model]);
    // Records in model order, tag first.
    expect(lines[1]).toBe('{"t":"e",' + JSON.stringify(model.entities[0]).slice(1));
    expect(lines[1 + model.entities.length]).toBe('{"t":"r",' + JSON.stringify(model.relations[0]).slice(1));
    expect(lines[1 + model.entities.length + model.relations.length]).toBe('{"t":"i",' + JSON.stringify(model.issues[0]).slice(1));
    expect(readFileSync(path.join(out, '.gitignore'), 'utf8').trim()).toBe('*');
    const loaded = await loadModel(out);
    expect(loaded).toEqual(model);
    expect(await existingModelPath(out)).toBe(file);
  });

  it('is deterministic: the same model gives byte-identical files', async () => {
    const a = await saveModel(path.join(tmp, 'det-a'), sampleModelChanged());
    const b = await saveModel(path.join(tmp, 'det-b'), sampleModelChanged());
    expect(readFileSync(a, 'utf8')).toBe(readFileSync(b, 'utf8'));
  });

  it('overwrites an existing model atomically and leaves no temp files behind', async () => {
    const out = path.join(tmp, 'overwrite');
    await saveModel(out, sampleModel());
    await saveModel(out, sampleModelChanged());
    const loaded = await loadModel(out);
    expect(loaded?.generatedAt).toBe(sampleModelChanged().generatedAt);
    expect(readdirSync(out).sort()).toEqual(['.gitignore', 'model.ndjson']);
  });

  it('keeps an existing .gitignore untouched', async () => {
    const out = path.join(tmp, 'keep-gitignore');
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, '.gitignore'), 'model.json\n');
    await saveModel(out, sampleModel());
    expect(readFileSync(path.join(out, '.gitignore'), 'utf8')).toBe('model.json\n');
  });

  it('concurrent saves never produce a corrupt file', async () => {
    const out = path.join(tmp, 'concurrent');
    const models = [sampleModel(), sampleModelChanged(), sampleModel(), sampleModelChanged()];
    await Promise.all(models.map((m) => saveModel(out, m)));
    const loaded = await loadModel(out);
    expect(loaded && Array.isArray(loaded.entities)).toBe(true);
    expect([sampleModel().generatedAt, sampleModelChanged().generatedAt]).toContain(loaded?.generatedAt);
    expect(readdirSync(out).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('a failed save keeps the previous model and removes its temp file', async () => {
    const out = path.join(tmp, 'failed-save');
    await saveModel(out, sampleModel());
    const bad = { ...sampleModelChanged(), relations: [{ get id(): string { throw new Error('boom'); } } as unknown as Relation] };
    await expect(saveModel(out, bad as Model)).rejects.toThrow(/boom/);
    expect((await loadModel(out))?.generatedAt).toBe(sampleModel().generatedAt);
    expect(readdirSync(out).sort()).toEqual(['.gitignore', 'model.ndjson']);
  });

  it('loadModel returns undefined when there is no model', async () => {
    expect(await loadModel(path.join(tmp, 'nothing-here'))).toBeUndefined();
    expect(await existingModelPath(path.join(tmp, 'nothing-here'))).toBeUndefined();
  });

  it('loads a legacy model.json and fills the v0.2 defaults', async () => {
    const dir = path.join(tmp, 'legacy');
    await fsp.mkdir(dir, { recursive: true });
    writeFileSync(path.join(dir, 'model.json'), JSON.stringify(legacyModel(), null, 1) + '\n');
    const m = await loadModel(dir);
    expect(m?.rootName).toBe('sample-app');
    expect(m?.entities).toEqual(sampleModel().entities);
    expect(m?.issues).toEqual([]);
    expect(m?.typecheck).toEqual({ enabled: false });
    expect(m?.dependenciesInstalled).toBe(true);
    expect(await existingModelPath(dir)).toBe(path.join(path.resolve(dir), 'model.json'));
    // Saving writes model.ndjson, which then wins over the stale model.json.
    await saveModel(dir, sampleModelChanged());
    expect((await loadModel(dir))?.generatedAt).toBe(sampleModelChanged().generatedAt);
    expect(await existingModelPath(dir)).toBe(path.join(path.resolve(dir), 'model.ndjson'));
  });

  it('legacy model.json: errors name the file for invalid JSON, a non-model, or a newer version', async () => {
    const bad = path.join(tmp, 'bad-legacy');
    await fsp.mkdir(bad, { recursive: true });
    writeFileSync(path.join(bad, 'model.json'), '{ not json');
    await expect(loadModel(bad)).rejects.toThrow(/invalid model file .*model\.json/);
    writeFileSync(path.join(bad, 'model.json'), '{"hello": 1}');
    await expect(loadModel(bad)).rejects.toThrow(/not a lay model/);
    writeFileSync(path.join(bad, 'model.json'), JSON.stringify({ ...sampleModel(), version: 99 }));
    await expect(loadModel(bad)).rejects.toThrow(/unsupported model version 99/);
  });

  it('model.ndjson: errors name the file and the line', async () => {
    const bad = path.join(tmp, 'bad-ndjson');
    await fsp.mkdir(bad, { recursive: true });
    const file = path.join(bad, 'model.ndjson');
    const header = JSON.stringify({ format: MODEL_FORMAT, version: 1, rootName: 'x' });
    writeFileSync(file, `${header}\n{"t":"e","id":"file:a.ts"}\n{ not json\n`);
    await expect(loadModel(bad)).rejects.toThrow(/invalid model file .*model\.ndjson: line 3:/);
    writeFileSync(file, `${header}\n[1,2]\n`);
    await expect(loadModel(bad)).rejects.toThrow(/model\.ndjson: line 2: not a JSON object/);
    writeFileSync(file, `{"version":1}\n`);
    await expect(loadModel(bad)).rejects.toThrow(/not a lay model \(expected a "format":"lay-ndjson-1" header/);
    writeFileSync(file, JSON.stringify({ format: MODEL_FORMAT, version: 99 }) + '\n');
    await expect(loadModel(bad)).rejects.toThrow(/unsupported model version 99/);
    writeFileSync(file, '');
    await expect(loadModel(bad)).rejects.toThrow(/model\.ndjson: empty file/);
  });

  it('model.ndjson: tolerates a BOM, CRLF line ends, blank lines and unknown record tags', async () => {
    const dir = path.join(tmp, 'tolerant');
    const file = await saveModel(dir, sampleModel());
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.splice(2, 0, '{"t":"future","x":1}', '');
    writeFileSync(file, '﻿' + lines.join('\r\n'));
    expect(await loadModel(dir)).toEqual(sampleModel());
  });

  it('saves a 200k-relation model without stringifying the whole model at once', async () => {
    const entities: Entity[] = [{ id: 'project:.', kind: 'project', name: 'big', file: '' }];
    const files = 2000;
    for (let f = 0; f < files; f++) {
      const p = `src/m${Math.floor(f / 100)}/f${f}.ts`;
      entities.push({ id: `file:${p}`, kind: 'file', name: `f${f}.ts`, file: p, parent: 'project:.', hash: `h${f}` });
    }
    const relations: Relation[] = [];
    for (let i = 0; i < 200_000; i++) {
      const a = (i * 7919) % files;
      const b = (i * 104729 + 1) % files;
      const from = entities[1 + a].id;
      const to = entities[1 + b].id;
      relations.push({
        id: `references|${from}|${to}|${i}`,
        kind: 'references',
        from,
        to,
        evidence: [{ file: entities[1 + a].file!, line: 1 + (i % 400), col: 1, text: `use(x${i});` }],
      });
    }
    const model: Model = { ...sampleModel(), entities, relations, issues: [] };
    const realStringify = JSON.stringify.bind(JSON);
    let maxLen = 0;
    let calls = 0;
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, replacer?: never, space?: never) => {
      const s = realStringify(value, replacer, space);
      calls++;
      if (typeof s === 'string' && s.length > maxLen) maxLen = s.length;
      return s;
    }) as typeof JSON.stringify);
    let file: string;
    try {
      file = await saveModel(path.join(tmp, 'big'), model);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBeGreaterThanOrEqual(1 + entities.length + relations.length);
    expect(maxLen).toBeLessThan(1024 * 1024);
    const loaded = await loadModel(path.join(tmp, 'big'));
    expect(loaded?.relations).toHaveLength(200_000);
    expect(loaded?.relations[123_456]).toEqual(relations[123_456]);
    expect(loaded?.entities).toHaveLength(entities.length);
    expect(existsSync(file)).toBe(true);
  }, 60_000);
});

describe('loadRules', () => {
  it('is undefined without lay.rules.json; parses rules; reports problems instead of throwing', async () => {
    const root = path.join(tmp, 'rules root');
    await fsp.mkdir(root, { recursive: true });
    expect(await loadRules(root)).toBeUndefined();
    writeFileSync(path.join(root, 'lay.rules.json'), JSON.stringify({ rules: [{ name: 'no hooks to api', from: 'src/hooks/**', to: 'src/api/**' }] }));
    const ok = await loadRules(root);
    expect(ok?.errors).toEqual([]);
    expect(ok?.rules.map((r) => [r.name, r.from, r.to, r.severity])).toEqual([['no hooks to api', 'src/hooks/**', 'src/api/**', 'error']]);
    writeFileSync(path.join(root, 'lay.rules.json'), '{ nope');
    const bad = await loadRules(root);
    expect(bad?.rules).toEqual([]);
    expect(bad?.errors.length).toBeGreaterThan(0);
    expect(bad?.errors[0]).toMatch(/lay\.rules\.json/);
  });
});
