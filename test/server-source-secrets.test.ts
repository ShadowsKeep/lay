import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSourceExcerpt } from '../src/server/index.js';

// Every value here is made up. No real env or key file is ever read by this test.
const SECRETS = ['.env', 'app/.env.production', '.dev.vars', 'prod.env', 'key.pem'];
const SPELLINGS = ['.ENV', '.env.', '.env::$DATA', 'app/../.env'];

describe('/api/source never shows secret files', () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'lay-source-'));
    await mkdir(path.join(root, 'app'));
    for (const file of SECRETS) await writeFile(path.join(root, file), 'DUMMY=not-a-secret\n');
    await writeFile(path.join(root, '.env.example'), 'DUMMY=\n');
    await writeFile(path.join(root, 'env.ts'), 'export const a = 1;\n');
  });

  afterAll(() => rm(root, { recursive: true, force: true }));

  it.each([...SECRETS, ...SPELLINGS])('refuses %s', async (file) => {
    await expect(readSourceExcerpt(root, file)).rejects.toMatchObject({ status: 403 });
  });

  it.each(['.env.example', 'env.ts'])('still shows %s', async (file) => {
    await expect(readSourceExcerpt(root, file)).resolves.toMatchObject({ file });
  });
});
