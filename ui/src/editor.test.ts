import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorClick } from './editor';

afterEach(() => vi.unstubAllGlobals());

const click = () => ({ stopPropagation: vi.fn(), preventDefault: vi.fn() });

describe('a click on an "open in editor" link', () => {
  it('asks lay inside VS Code, whose browser does not follow the link', () => {
    const fetched = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetched);
    const e = click();
    editorClick(e, { file: 'src/a.ts', line: 3, col: undefined }, true);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(e.stopPropagation).toHaveBeenCalled();
    const [url, init] = fetched.mock.calls[0] as unknown as [string, RequestInit];
    expect([url, init.method, init.body]).toEqual(['/api/open', 'POST', '{"file":"src/a.ts","line":3}']);
  });

  it('is left to the link anywhere else', () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const e = click();
    editorClick(e, { file: 'src/a.ts' }, false);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(e.stopPropagation).toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
  });
});
