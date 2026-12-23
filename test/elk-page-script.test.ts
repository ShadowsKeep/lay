import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

// what ui/src/elk-load.ts relies on: run as a plain page script, each build leaves its constructor on window
describe('elkjs served to the page', () => {
  it.each(['elk-api.js', 'elk.bundled.js'])('%s sets a global constructor', (file) => {
    const window: { ELK?: unknown } = {};
    const code = readFileSync(createRequire(import.meta.url).resolve(`elkjs/lib/${file}`), 'utf8');
    vm.runInNewContext(code, { window, setTimeout, clearTimeout, console });
    expect(typeof window.ELK).toBe('function');
  });
});
