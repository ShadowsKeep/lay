import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDS, twentyModel } from './fixture';
import { editorHref, fetchNodeDetail, normalizeSystemModel, systemApi, SystemApiError } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

const respond = (status: number, body: string) => vi.fn(async (_url: string) => new Response(body, { status }));

describe('normalizeSystemModel', () => {
  it('turns junk into an empty model', () => {
    for (const raw of [undefined, null, 3, 'x', {}]) {
      const m = normalizeSystemModel(raw);
      expect(m.nodes).toEqual([]);
      expect(m.links).toEqual([]);
      expect(m.packs).toEqual([]);
      expect(m.styles).toEqual({ nodes: {}, links: {} });
    }
  });

  it('drops malformed entries and fills missing evidence', () => {
    const m = normalizeSystemModel({ nodes: [null, { id: 'a' }, {}], links: [{ from: 'a', to: 'b' }, { from: 'a' }] });
    expect(m.nodes).toHaveLength(1);
    expect(m.links).toEqual([{ from: 'a', to: 'b', evidence: [] }]);
  });
});

describe('systemApi', () => {
  it('fetches and normalises /api/system', async () => {
    const f = respond(200, JSON.stringify(twentyModel()));
    vi.stubGlobal('fetch', f);
    const m = await systemApi.model();
    expect(f.mock.calls[0][0]).toBe('/api/system?wait=0');
    expect(m.nodes.length).toBe(twentyModel().nodes.length);
  });

  it('reports the status of a failing request', async () => {
    vi.stubGlobal('fetch', respond(404, JSON.stringify({ error: 'no such endpoint' })));
    await expect(systemApi.model()).rejects.toMatchObject({ status: 404, message: 'no such endpoint' });
    vi.stubGlobal('fetch', respond(200, '<!doctype html>'));
    await expect(systemApi.model()).rejects.toBeInstanceOf(SystemApiError);
  });

  it('encodes node ids and falls back to a local detail', async () => {
    const f = respond(404, '{}');
    vi.stubGlobal('fetch', f);
    const r = await fetchNodeDetail(twentyModel(), IDS.F_INTAKE);
    expect(f.mock.calls[0][0]).toBe(`/api/system/node?id=${encodeURIComponent(IDS.F_INTAKE)}`);
    expect(r.local).toBe(true);
    expect(r.detail?.node.id).toBe(IDS.F_INTAKE);
  });
});

describe('editorHref', () => {
  it('builds vscode links from the model root', () => {
    expect(editorHref('C:\\repo\\acme', 'src/a b.ts', 3, 9)).toBe('vscode://file/C:/repo/acme/src/a%20b.ts:3:9');
    expect(editorHref('/home/x/r', 'app/#1.ts', 2)).toBe('vscode://file/home/x/r/app/%231.ts:2');
    expect(editorHref('', 'a.ts', 1)).toBeUndefined();
  });
});
