import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { summarizeProject, thumbnail } from '../src/projects.js';
import { defaultOutDir } from '../src/store/outdir.js';
import { saveSystem } from '../src/system/persist.js';
import type { SystemModel } from '../src/system/types.js';
import { SYSTEM_VERSION } from '../src/system/types.js';

const node = (id: string, kind: string, parent?: string) => ({ id, kind, name: id, pack: 'test', ...(parent ? { parent } : {}) });
const link = (from: string, to: string, kind: string) => ({ id: `${kind}|${from}|${to}`, kind, from, to, pack: 'test', evidence: [], confidence: 'declared' as const });

let base: string;
let project: string;
let model: SystemModel;

beforeAll(async () => {
  base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'lay-projects-')));
  project = path.join(base, 'shop');
  await fsp.mkdir(project);
  model = {
    version: SYSTEM_VERSION,
    generatedAt: '2026-12-13T10:00:00.000Z',
    root: project,
    rootName: 'shop',
    packs: [],
    nodes: [node('api', 'service'), node('db', 'datastore'), node('fn', 'function', 'api'), node('stripe', 'external')],
    links: [link('fn', 'db', 'writes'), link('api', 'fn', 'contains'), link('api', 'stripe', 'http')],
    issues: [{ id: 'a', kind: 'test/broken', pack: 'test', severity: 'error', message: 'x', file: 'a.ts', line: 1, col: 1, text: '', target: 't', node: 'fn' }],
    styles: { nodes: {}, links: {} },
  } as SystemModel;
  await saveSystem(defaultOutDir(project), model);
});

afterAll(async () => {
  await fsp.rm(base, { recursive: true, force: true });
});

describe('project summaries', () => {
  it('counts what the saved scan holds and draws the big parts', async () => {
    const summary = await summarizeProject(project);
    expect(summary).toMatchObject({ missing: false, scannedAt: model.generatedAt, counts: { nodes: 4, links: 3, errors: 1, warnings: 0 } });
    expect(summary.thumb!.nodes.every((n) => n.x >= 0 && n.x <= 1 && n.y >= 0 && n.y <= 1)).toBe(true);
    // A function's write counts for the service that holds it, and its error marks that service.
    expect(summary.thumb!.links.length).toBeGreaterThan(0);
    expect(summary.thumb!.nodes.some((n) => n.bad)).toBe(true);
  });

  it('gives the same picture for the same scan', () => {
    expect(thumbnail(model)).toEqual(thumbnail(structuredClone(model)));
  });

  it('lists a folder that is gone or was never scanned without a picture', async () => {
    expect(await summarizeProject(path.join(base, 'gone'))).toEqual({ folder: path.join(base, 'gone'), missing: true });
    expect(await summarizeProject(base)).toEqual({ folder: base, missing: false });
  });

  it('prints one JSON line for the desktop app', async () => {
    let out = '';
    expect(await main(['projects', '--json', project], { stdout: (s) => (out += s), stderr: () => {} })).toBe(0);
    expect(JSON.parse(out).projects[0].counts.errors).toBe(1);
    expect(out.trim().split('\n')).toHaveLength(1);
  });
});
