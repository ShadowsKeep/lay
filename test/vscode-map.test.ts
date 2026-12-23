import { describe, expect, it, vi } from 'vitest';
import { decodeHash } from '../ui/src/hash.js';
import { mapHash, openMap } from '../vscode/src/map.js';

const file = 'app/[id]/a #1&b,c.ts';
const folders = ['dir:app', 'dir:app/[id]'];

const host = (commands: string[]) => ({
  external: vi.fn(async (_url: string) => 'http://127.0.0.1:5000/'),
  commands: vi.fn(async () => commands),
  browser: vi.fn(async (_url: string, _reuse: string) => {}),
  system: vi.fn(async (_url: string) => {}),
});

describe('mapHash', () => {
  it('is read back by the page as the file selected and its folders open', () => {
    // ui/src/hash.ts, so the two cannot drift
    expect(decodeHash(mapHash(file, folders))).toMatchObject({ tab: 'map', selection: { type: 'entity', id: `file:${file}` }, expanded: folders });
  });

  it('is nothing without a file', () => {
    expect(mapHash()).toBe('');
  });
});

describe('openMap', () => {
  it('uses VS Code’s browser when it has one, in the same tab each time', async () => {
    const h = host(['other', 'workbench.action.browser.open']);
    await openMap('http://127.0.0.1:4777', mapHash(file, folders), h);
    expect(h.external).toHaveBeenCalledWith('http://127.0.0.1:4777');
    expect(h.browser).toHaveBeenCalledWith(`http://127.0.0.1:5000/#${mapHash(file, folders)}`, 'http://127.0.0.1:5000/**');
    expect(h.system).not.toHaveBeenCalled();
  });

  it('opens the normal browser when VS Code has none, or it will not open', async () => {
    const without = host([]);
    await openMap('http://127.0.0.1:4777', '', without);
    expect(without.browser).not.toHaveBeenCalled();
    expect(without.system).toHaveBeenCalledWith('http://127.0.0.1:5000/');

    const broken = host(['workbench.action.browser.open']);
    broken.browser.mockRejectedValue(new Error('no'));
    await openMap('http://127.0.0.1:4777', 'tab=map', broken);
    expect(broken.system).toHaveBeenCalledWith('http://127.0.0.1:5000/#tab=map');
  });
});
