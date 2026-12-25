import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem: () => {} }, addEventListener: () => {}, matchMedia: () => ({ matches: true, addEventListener: () => {} }) });
vi.stubGlobal('location', { hash: '', search: '', pathname: '/' });
vi.stubGlobal('document', { documentElement: { dataset: {}, classList: { toggle: () => {} } }, querySelector: () => null, addEventListener: () => {} });
const { codeMenu } = await import('./code-menu');
const texts = (e: Parameters<typeof codeMenu>[0]) => codeMenu(e).map((i) => (i === '-' ? '-' : i.text));

describe('the menu of something in the code', () => {
  it('opens and copies the place of a file, also where only its id is known', () => {
    const all = ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path'];
    expect(texts({ id: 'sym:src/a.ts#run', name: 'run', file: 'src/a.ts', line: 3 })).toEqual(all);
    expect(texts({ id: 'file:src/a.ts', name: 'a.ts' })).toEqual(all);
  });
  it('copies the path of a folder, which no editor opens', () => {
    expect(texts({ id: 'chunk:src', name: 'src', file: 'src', kind: 'chunk' })).toEqual(['Show on the Code Map', 'Show Calls', 'About This', '-', 'Copy Name', 'Copy Path']);
    expect(texts({ id: 'package:apps/store', name: 'store' })).toContain('Copy Path');
  });
  it('does not lead to the map for what has no box there', () => {
    expect(texts({ id: 'ext:left-pad', name: 'left-pad' })).toEqual(['Show Calls', 'About This', '-', 'Copy Name']);
    expect(texts({ id: 'project:.', name: 'demo' })).not.toContain('Show on the Code Map');
  });
});
