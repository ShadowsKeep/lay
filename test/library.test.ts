import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KitError, checkCode, readImport } from '../src/system/kit/format.js';
import { libraryKit, libraryState, readLibrary } from '../src/system/kit/library.js';
import { installKit, readKit } from '../src/system/kit/store.js';

const pack = (name: string, extra = '') => `export default { name: '${name}', version: '1.0.0', description: 'a test pack', ${extra} detect: () => false, extract() {} };\n`;

let dir: string;
let home: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-library-'));
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-library-home-'));
  fs.writeFileSync(path.join(dir, 'zeta.mjs'), pack('zeta'));
  fs.writeFileSync(path.join(dir, 'alpha.mjs'), pack('alpha', "requires: ['parsers'],"));
  fs.writeFileSync(path.join(dir, 'broken.mjs'), 'export default 1;\n');
  fs.writeFileSync(path.join(dir, 'notes.md'), 'not a pack\n');
});

afterAll(() => {
  for (const made of [dir, home]) fs.rmSync(made, { recursive: true, force: true });
});

describe('the library', () => {
  it('lists its packs by name and reports a file it cannot take', () => {
    const { kits, problems } = readLibrary(dir);
    expect(kits.map((k) => k.kit.name)).toEqual(['alpha', 'zeta']);
    expect(kits[0]!.kit.description).toBe('a test pack');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('broken.mjs');
  });

  it('refuses a name it does not have', () => {
    expect(() => libraryKit('nope', dir)).toThrow('the library has no pack named nope');
  });

  it('says whether a pack is added, and whether the copy differs', async () => {
    const entry = libraryKit('alpha', dir);
    expect(libraryState(entry, undefined)).toBe('not-added');
    await installKit(home, entry.kit, entry.text);
    expect(libraryState(entry, readKit(home, 'alpha'))).toBe('added');
    fs.appendFileSync(path.join(dir, 'alpha.mjs'), '// newer\n');
    expect(libraryState(libraryKit('alpha', dir), readKit(home, 'alpha'))).toBe('differs');
  });
});

describe('a pack that needs more of lay than this one has', () => {
  it('is refused in words', () => {
    expect(() => checkCode('pack x', pack('x', "requires: ['time-travel'],"))).toThrow(/needs a newer lay, one with time-travel; this is lay \d+\.\d+\.\d+/);
  });

  it('is refused at import, not stored', () => {
    fs.writeFileSync(path.join(dir, 'later.mjs'), pack('later', "requires: ['parsers', 'time-travel'],"));
    expect(() => readImport(path.join(dir, 'later.mjs'))).toThrow(KitError);
  });
});
