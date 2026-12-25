import { describe, expect, it } from 'vitest';
import { decodeHash, encodeHash, pageIn, selectionEquals, type HashState } from './hash';
import { DEFAULT_MAP_KINDS } from './util';

const nasty = [
  'sym:src/a b/(tabs)/x,y.ts#Foo~2',
  'ext:@scope/pkg',
  'file:app/[id]/index.tsx',
  'chunk:app/(tabs)',
  'sym:src/q&a=1.ts#a%b',
  'file:weird#name?.ts',
  'project:.',
];

function base(extra: Partial<HashState> = {}): HashState {
  return {
    page: { kind: 'map' },
    selection: null,
    expanded: [],
    kinds: [...DEFAULT_MAP_KINDS],
    externals: false,
    hideTests: false,
    ...extra,
  };
}

describe('hash encode/decode', () => {
  it('round-trips hostile entity ids in selection and expanded set', () => {
    for (const id of nasty) {
      const s = base({ selection: { type: 'entity', id }, expanded: nasty });
      const h = encodeHash(s);
      expect(h).not.toContain('#');
      const d = decodeHash(`#${h}`);
      expect(d.selection).toEqual({ type: 'entity', id });
      expect([...(d.expanded ?? [])].sort()).toEqual([...nasty].sort());
    }
  });

  it('round-trips edge selections', () => {
    const s = base({ page: { kind: 'table' }, selection: { type: 'edge', from: nasty[0], to: nasty[1] } });
    const d = decodeHash(encodeHash(s));
    expect(d.page).toEqual({ kind: 'table' });
    expect(d.selection).toEqual({ type: 'edge', from: nasty[0], to: nasty[1] });
  });

  it('omits defaults and keeps ids readable', () => {
    const h = encodeHash(base({ selection: { type: 'entity', id: 'sym:src/api/users.ts#fetchUser' } }));
    expect(h).toBe('tab=map&sel=sym:src/api/users.ts%23fetchUser');
  });

  it('says that something is off when the settings start with it', () => {
    const start = { externals: true, hideTests: true };
    expect(encodeHash(base(), start)).toBe('tab=map&ext=0&nt=0');
    expect(encodeHash(base(start), start)).toBe('tab=map&ext=1&nt=1');
    expect(decodeHash('#tab=map&ext=0&nt=0')).toMatchObject({ externals: false, hideTests: false });
  });

  it('encodes filters', () => {
    const h = encodeHash(base({ kinds: ['calls', 'imports'], externals: true, hideTests: true }));
    expect(h).toBe('tab=map&k=imports,calls&ext=1&nt=1');
    const d = decodeHash(h);
    expect(d.kinds).toEqual(['imports', 'calls']);
    expect(d.externals).toBe(true);
    expect(d.hideTests).toBe(true);
    const none = encodeHash(base({ kinds: [] }));
    expect(decodeHash(none).kinds).toEqual([]);
  });

  it('sorts and dedupes the expanded set deterministically', () => {
    const a = encodeHash(base({ expanded: ['chunk:b', 'chunk:a', 'chunk:b'] }));
    const b = encodeHash(base({ expanded: ['chunk:a', 'chunk:b'] }));
    expect(a).toBe(b);
  });

  it('ignores junk', () => {
    expect(decodeHash('')).toEqual({});
    expect(decodeHash('#tab=nope&sel=%E0%A4%A&k=bogus,calls&zzz=1')).toEqual({ kinds: ['calls'] });
  });

  it('round-trips the System tab selection', () => {
    for (const id of ['compose:service:api', 'depends-on|compose:service:api|compose:datastore:db', 'http:endpoint:a b/GET /x?y=1&z=#']) {
      const h = encodeHash(base({ page: { kind: 'system' }, system: id }));
      expect(h).not.toContain('#');
      expect(decodeHash(`#${h}`)).toMatchObject({ page: { kind: 'system' }, system: id });
    }
    expect(encodeHash(base({ page: { kind: 'system' } }))).toBe('tab=system');
  });

  // what a link made in 0.5.1 looks like, for each of its eight tabs
  it('opens every address of 0.5.1 as it was', () => {
    const rest = 'sel=chunk:src/api&x=chunk:src&k=imports,calls&ext=1&nt=1&iss=1';
    for (const kind of ['map', 'broken', 'table', 'flow', 'summary', 'diff', 'cycles'] as const) {
      expect(decodeHash(`#tab=${kind}&${rest}`)).toEqual({
        page: { kind },
        selection: { type: 'entity', id: 'chunk:src/api' },
        expanded: ['chunk:src'],
        kinds: ['imports', 'calls'],
        externals: true,
        hideTests: true,
        issuesOnly: true,
      });
    }
    expect(decodeHash('#tab=flow&edge=chunk:a,chunk:b')).toEqual({ page: { kind: 'flow' }, selection: { type: 'edge', from: 'chunk:a', to: 'chunk:b' } });
    expect(decodeHash('#tab=system&sys=compose:service:api')).toEqual({ page: { kind: 'system' }, system: 'compose:service:api' });
  });

  it('round-trips the new pages', () => {
    for (const kind of ['timers', 'checks', 'packs', 'ai', 'settings', 'function'] as const) {
      expect(encodeHash(base({ page: { kind } }))).toBe(`tab=${kind}`);
      expect(decodeHash(`#tab=${kind}`)).toEqual({ page: { kind } });
    }
  });

  it('round-trips a page about one part, whatever its id holds', () => {
    for (const id of ['twenty:function:a&b,c#d', 'http:endpoint:a b/GET /x?y=1&z=#', 'part%20']) {
      for (const kind of ['function', 'fields'] as const) {
        const h = encodeHash(base({ page: { kind, id }, system: 'something else' }));
        expect(h).not.toContain('#');
        expect(decodeHash(`#${h}`)).toEqual({ page: { kind, id }, system: id });
      }
    }
    // the list is not the page of what was picked last
    expect(encodeHash(base({ page: { kind: 'function' }, system: 'a' }))).toBe('tab=function');
    // a field table is always about one record
    expect(decodeHash('#tab=fields')).toEqual({ page: { kind: 'function' } });
  });

  it('keeps how many steps away the map shows', () => {
    expect(encodeHash(base({ page: { kind: 'system' }, system: 'a', near: 2 }))).toBe('tab=system&sys=a&near=2');
    expect(decodeHash('#tab=system&sys=a&near=3')).toMatchObject({ near: 3 });
    for (const bad of ['1', '4', 'x', '']) expect(decodeHash(`#tab=system&near=${bad}`).near).toBeUndefined();
  });

  it('names the pack of a page about one', () => {
    expect(encodeHash(base({ page: { kind: 'packs', id: 'expo-router' } }))).toBe('tab=packs&pack=expo-router');
    expect(decodeHash('#tab=packs&pack=expo-router').page).toEqual({ kind: 'packs', id: 'expo-router' });
    expect(decodeHash('#tab=packs').page).toEqual({ kind: 'packs' });
    expect(decodeHash('#tab=map&pack=x').page).toEqual({ kind: 'map' });
  });

  it('names the package of a Security page', () => {
    for (const id of ['npm/axios@1.13.0', 'npm/@acme/x@1.0.0', 'php/a&b=c#d%/e@1,2']) {
      const h = encodeHash(base({ page: { kind: 'security', id } }));
      expect(h).not.toContain('#');
      expect(decodeHash(`#${h}`).page).toEqual({ kind: 'security', id });
    }
    expect(encodeHash(base({ page: { kind: 'security', id: 'npm/@acme/x@1.0.0' } }))).toBe('tab=security&row=npm/@acme/x@1.0.0');
    expect(encodeHash(base({ page: { kind: 'security' } }))).toBe('tab=security');
    expect(decodeHash('#tab=security').page).toEqual({ kind: 'security' });
    expect(decodeHash('#tab=security&row=').page).toEqual({ kind: 'security' });
    expect(decodeHash('#tab=map&row=x').page).toEqual({ kind: 'map' });
  });

  it('gives a page that comes later the nearest one there is', () => {
    expect(decodeHash('#tab=source&sel=file:a%20b.ts&line=12')).toEqual({ page: { kind: 'map' }, selection: { type: 'entity', id: 'file:a b.ts' } });
  });

  it('knows the page of an address that names none', () => {
    const page = (h: string) => pageIn(decodeHash(h));
    // 0.5.1 opened these on the map
    for (const h of ['#sel=file:a.ts', '#edge=a,b', '#x=chunk:a', '#k=calls', '#ext=1', '#tab=nope&sel=file:a.ts']) expect(page(h)).toEqual({ kind: 'map' });
    expect(page('#sys=compose:service:api')).toEqual({ kind: 'system' });
    expect(page('#tab=table&sel=file:a.ts')).toEqual({ kind: 'table' });
    for (const h of ['', '#', '#zzz=1', '#tab=nope']) expect(page(h)).toBeUndefined();
  });

  it('encodes the Map "only issues" toggle', () => {
    const h = encodeHash(base({ issuesOnly: true }));
    expect(h).toBe('tab=map&iss=1');
    expect(decodeHash(h).issuesOnly).toBe(true);
    expect(encodeHash(base({ issuesOnly: false }))).toBe('tab=map');
    expect(decodeHash('tab=map').issuesOnly).toBeUndefined();
  });

  it('compares selections', () => {
    expect(selectionEquals({ type: 'entity', id: 'a' }, { type: 'entity', id: 'a' })).toBe(true);
    expect(selectionEquals({ type: 'entity', id: 'a' }, { type: 'edge', from: 'a', to: 'b' })).toBe(false);
    expect(selectionEquals(null, null)).toBe(true);
  });
});
