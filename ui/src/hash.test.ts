import { describe, expect, it } from 'vitest';
import { TABS, TAB_LABEL, decodeHash, encodeHash, selectionEquals, type HashState } from './hash';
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
    tab: 'map',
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
    const s = base({ tab: 'table', selection: { type: 'edge', from: nasty[0], to: nasty[1] } });
    const d = decodeHash(encodeHash(s));
    expect(d.tab).toBe('table');
    expect(d.selection).toEqual({ type: 'edge', from: nasty[0], to: nasty[1] });
  });

  it('omits defaults and keeps ids readable', () => {
    const h = encodeHash(base({ selection: { type: 'entity', id: 'sym:src/api/users.ts#fetchUser' } }));
    expect(h).toBe('tab=map&sel=sym:src/api/users.ts%23fetchUser');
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
      const h = encodeHash(base({ tab: 'system', system: id }));
      expect(h).not.toContain('#');
      expect(decodeHash(`#${h}`)).toMatchObject({ tab: 'system', system: id });
    }
    expect(encodeHash(base({ tab: 'system' }))).toBe('tab=system');
  });

  it('has the Broken tab second (keyboard 1-8) and round-trips it', () => {
    expect(TABS).toEqual(['map', 'broken', 'table', 'flow', 'summary', 'diff', 'cycles', 'system']);
    expect(TAB_LABEL.broken).toBe('Broken');
    const h = encodeHash(base({ tab: 'broken', selection: { type: 'entity', id: 'chunk:src/api' } }));
    expect(h).toBe('tab=broken&sel=chunk:src/api');
    expect(decodeHash(`#${h}`).tab).toBe('broken');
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
