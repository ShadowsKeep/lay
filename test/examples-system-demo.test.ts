import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyze } from '../src/analyze/index.js';
import { main } from '../src/cli.js';

const DEMO = fileURLToPath(new URL('../examples/system-demo', import.meta.url));

/** The first project a new user opens: nothing in it looks broken except the one assertion that fails on purpose. */
describe('example project: system-demo', () => {
  it('has no broken links in its code', async () => {
    const model = await analyze({ root: DEMO });
    expect(model.issues.filter((i) => i.severity !== 'info').map((i) => `${i.kind} ${i.file} ${i.target}`)).toEqual([]);
    // "src/..." is the shipping app's tsconfig alias, not a package
    const constants = 'file:apps/shipping/src/constants/universal-identifiers.ts';
    expect(model.relations.filter((r) => r.kind === 'imports' && r.to === constants).map((r) => r.from).sort()).toEqual([
      'file:apps/shipping/src/application-config.ts',
      'file:apps/shipping/src/objects/parcel.object.ts',
    ]);
  });

  it('fails only the assertion for the link that was never built', async () => {
    let out = '';
    const code = await main(['test', DEMO], { cwd: DEMO, stdout: (t) => void (out += t), stderr: () => undefined });
    expect(code).toBe(1);
    expect(out).toContain('nightly-sweep -> hooks.slack.com (http)');
    expect(out).toContain('1 passed · 1 failed');
  });
});
