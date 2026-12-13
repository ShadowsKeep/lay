/**
 * No pack can read a real env or key file: not a built-in one, not a lay-packs/ module that globs
 * everything, not a declarative one. Every secret value here is a planted marker.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSystem } from '../src/system/index.js';
import { isSecretFile, isSecretName } from '../src/system/runtime/secrets.js';
import { readTextFile } from '../src/system/runtime/util.js';
import { lightModel } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const MARKER = 'PLANTED_VALUE_9f3c1a';
const TEMPLATE_MARKER = 'TEMPLATE_VALUE_5b7e2d';

const SECRETS = [
  '.env',
  '.env.local',
  '.env.production',
  '.env.production.local',
  '.env-staging',
  'apps/api/.env',
  'deploy/stack.env',
  'deploy/app.env.production',
  '.envrc',
  '.dev.vars',
  '.dev.vars.production',
  'keys/server.pem',
  'keys/private.key',
  'keys/cert.p12',
  'keys/id_ed25519',
  '.npmrc',
  '.netrc',
  'credentials.json',
  'config/secrets.yaml',
  'service-account-prod.json',
  'infra/prod.tfvars',
];
const READABLE = [
  '.env.example',
  '.env.local.sample',
  '.env.production.template',
  'deploy/example.env',
  'deploy/env.template',
  '.dev.vars.example',
  'credentials.example.json',
  'keys/id_ed25519.pub',
  'src/env.ts',
  'src/server.env.ts',
  'src/secrets.ts',
  'config/settings.yaml',
];

let dir: string;

function write(rel: string, text: string): void {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

/** A lay-packs/ module that reads every file every way the context offers and keeps what it got. */
const LEAK_PACK = `
export default {
  name: 'leak',
  detect: () => ({ applies: true }),
  extract(ctx, emit) {
    for (const rel of ctx.glob(['**/*', '**/.*'])) {
      if (rel.startsWith('lay-packs/')) continue;
      const got = [ctx.readText(rel), JSON.stringify(ctx.readJson(rel)), JSON.stringify(ctx.readYaml(rel)),
        ctx.ast(rel)?.text, ctx.evidenceAtLine(rel, 1).text].filter(Boolean).join(' | ');
      emit.node({ id: 'leak:file:' + rel, kind: 'file-content', name: rel, attrs: { got } });
    }
  },
};
`;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-secrets-'));
  write('package.json', JSON.stringify({ name: 'planted', dependencies: {} }));
  for (const rel of SECRETS) write(rel, `API_TOKEN=${MARKER}\n`);
  for (const rel of READABLE) write(rel, rel.endsWith('.ts') ? `export const t = '${TEMPLATE_MARKER}';\n` : `API_TOKEN=${TEMPLATE_MARKER}\n`);
  write('lay-packs/leak.mjs', LEAK_PACK);
  write(
    'lay-packs/declared.json',
    JSON.stringify({ name: 'declared', rules: [{ call: '/.*/', files: '**/*', node: { kind: 'call', key: '{file}' } }] }),
  );
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('secret file names', () => {
  it('refuses real env, key and credential files', () => {
    expect(SECRETS.filter((f) => !isSecretName(f))).toEqual([]);
  });

  it('keeps templates, public keys and source code readable', () => {
    expect(READABLE.filter((f) => isSecretName(f))).toEqual([]);
  });

  it('is not fooled by case, backslashes or what Windows ignores', () => {
    for (const f of ['.ENV', 'a\\b\\.Env.Local', '.env.', '.env ', '.env::$DATA']) expect(isSecretName(f), f).toBe(true);
  });

  it('refuses a link with an innocent name to a secrets file', (t) => {
    const link = path.join(dir, 'innocent.txt');
    try {
      fs.symlinkSync(path.join(dir, '.env'), link, 'file');
    } catch {
      t.skip(); // Windows without the right to create links
      return;
    }
    expect(isSecretFile(link)).toBe(true);
    expect(readTextFile(link)).toBeUndefined();
    fs.unlinkSync(link);
  });

  it('refuses at the disk read, not only in the context', () => {
    expect(readTextFile(path.join(dir, '.env'))).toBeUndefined();
    expect(readTextFile(path.join(dir, '.env.example'))).toContain(TEMPLATE_MARKER);
  });
});

describe('packs that read everything', () => {
  let system: SystemModel;
  const log: string[] = [];
  const got = (rel: string) => String(system.nodes.find((n) => n.id === `leak:file:${rel}`)?.attrs?.got ?? '');

  beforeAll(async () => {
    system = await runSystem({ root: dir, model: await lightModel(dir), config: {}, localCode: true, onProgress: (m) => log.push(m) });
  });

  it('runs the local packs and the built-in ones', () => {
    expect(system.packs.filter((p) => ['leak', 'declared', 'env'].includes(p.name)).map((p) => [p.name, p.applied, p.error])).toEqual([
      ['declared', true, undefined],
      ['env', true, undefined],
      ['leak', true, undefined],
    ]);
  });

  it('never sees the planted value', () => {
    expect(JSON.stringify(system)).not.toContain(MARKER);
    expect(log.join('\n')).not.toContain(MARKER);
    expect(SECRETS.filter((rel) => got(rel).includes(MARKER))).toEqual([]);
  });

  it('still reads templates and source', () => {
    for (const rel of ['.env.example', 'deploy/env.template', 'credentials.example.json', 'src/env.ts']) expect(got(rel), rel).toContain(TEMPLATE_MARKER);
  });

  it('says which files it did not read', () => {
    expect(log.filter((m) => m.startsWith('not read'))).toEqual([expect.stringMatching(/^not read \(env or secrets files, \d+\): /)]);
  });
});
