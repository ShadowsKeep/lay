import { describe, expect, it } from 'vitest';
import { loadElk, type ScriptHost } from './elk-load';

interface FakeScript {
  src: string;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  remove(): void;
}

function page() {
  const scripts: FakeScript[] = [];
  const host: ScriptHost = {
    createElement: () => ({ src: '', onload: null, onerror: null, remove() {} }),
    head: { appendChild: (s) => void scripts.push(s as FakeScript) },
  };
  return { host, scripts };
}

const global = globalThis as { ELK?: unknown };

describe('loading elkjs from lay', () => {
  it('hands over the constructor the script sets, and asks for each file once', async () => {
    const { host, scripts } = page();
    const first = loadElk('elk-api.js', host);
    const again = loadElk('elk-api.js', host);
    expect(scripts.map((s) => s.src)).toEqual(['/vendor/elkjs/elk-api.js']);
    class Api {}
    global.ELK = Api;
    scripts[0]!.onload!();
    expect(await first).toBe(Api);
    // the other build sets the same global; the one already loaded keeps its own
    const bundled = loadElk('elk.bundled.js', host);
    class Bundled {}
    global.ELK = Bundled;
    scripts[1]!.onload!();
    expect(await bundled).toBe(Bundled);
    expect(await again).toBe(Api);
    delete global.ELK;
  });

  it('can be tried again after a failed load', async () => {
    const { host, scripts } = page();
    const failed = loadElk('elk-worker.min.js', host);
    scripts[0]!.onerror!();
    await expect(failed).rejects.toThrow('elk-worker.min.js');
    void loadElk('elk-worker.min.js', host).catch(() => {});
    expect(scripts).toHaveLength(2);
  });
});
