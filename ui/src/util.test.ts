import { describe, expect, it } from 'vitest';
import { qs } from './api';
import {
  countSymbols,
  dominantKind,
  edgeStrokeWidth,
  fmtCompact,
  fmtNum,
  idTouchesFiles,
  joinRoot,
  kindGlyph,
  kindsSummary,
  parseRelationId,
  relationLabel,
  vscodeLink,
} from './util';

describe('vscodeLink', () => {
  it('encodes a Windows root with spaces', () => {
    const abs = joinRoot('C:\\Users\\Some One\\Dev\\app', 'src/api/users.ts');
    expect(abs).toBe('C:/Users/Some One/Dev/app/src/api/users.ts');
    expect(vscodeLink(abs, 12, 5)).toBe('vscode://file/C:/Users/Some%20One/Dev/app/src/api/users.ts:12:5');
  });
  it('does not double the slash for POSIX roots', () => {
    expect(vscodeLink(joinRoot('/home/me/app/', 'a.ts'), 3)).toBe('vscode://file/home/me/app/a.ts:3');
  });
  it('escapes # and ? which encodeURI leaves alone', () => {
    expect(vscodeLink('C:/x/we#ird?.ts', 1, 1)).toBe('vscode://file/C:/x/we%23ird%3F.ts:1:1');
  });
  it('keeps route-ish characters intact', () => {
    expect(vscodeLink('C:/app/(tabs)/[id].tsx')).toBe('vscode://file/C:/app/(tabs)/%5Bid%5D.tsx');
  });
});

describe('qs', () => {
  it('skips empty values, joins arrays, encodes ids', () => {
    expect(qs({ id: 'sym:src/a b.ts#Foo', kinds: ['calls', 'renders'], depth: 3, x: undefined, y: null, z: '', e: [] })).toBe(
      '?id=sym%3Asrc%2Fa%20b.ts%23Foo&kinds=calls%2Crenders&depth=3',
    );
    expect(qs({ externals: false, hideTests: true })).toBe('?externals=false&hideTests=true');
    expect(qs({})).toBe('');
  });
});

describe('idTouchesFiles', () => {
  const changed = ['src/ui/Button.tsx', 'app/(tabs)/index.tsx'];
  it('matches files, symbols and containing chunks', () => {
    expect(idTouchesFiles('file:src/ui/Button.tsx', changed)).toBe(true);
    expect(idTouchesFiles('sym:src/ui/Button.tsx#Button', changed)).toBe(true);
    expect(idTouchesFiles('chunk:src/ui', changed)).toBe(true);
    expect(idTouchesFiles('chunk:src', changed)).toBe(true);
    expect(idTouchesFiles('chunk:app/(tabs)', changed)).toBe(true);
    expect(idTouchesFiles('project:.', changed)).toBe(true);
  });
  it('does not match siblings or prefixes of names', () => {
    expect(idTouchesFiles('chunk:src/u', changed)).toBe(false);
    expect(idTouchesFiles('file:src/ui/List.tsx', changed)).toBe(false);
    expect(idTouchesFiles('ext:react', changed)).toBe(false);
    expect(idTouchesFiles('chunk:src', [])).toBe(false);
  });
});

describe('parseRelationId', () => {
  it('splits kind|from|to', () => {
    expect(parseRelationId('imports|file:a.ts|file:b.ts')).toEqual({ kind: 'imports', from: 'file:a.ts', to: 'file:b.ts' });
  });
  it('uses known ids to disambiguate pipes inside ids', () => {
    const known = new Set(['file:a|b.ts', 'file:c.ts']);
    expect(parseRelationId('imports|file:a|b.ts|file:c.ts', known)).toEqual({
      kind: 'imports',
      from: 'file:a|b.ts',
      to: 'file:c.ts',
    });
  });
  it('rejects malformed ids', () => {
    expect(parseRelationId('nope')).toBeNull();
    expect(parseRelationId('imports|only')).toBeNull();
  });
});

describe('formatting and tables', () => {
  it('formats numbers', () => {
    expect(fmtNum(2113)).toBe('2,113');
    expect(fmtNum(1234567)).toBe('1,234,567');
    expect(fmtNum(undefined)).toBe('–');
    expect(fmtCompact(980)).toBe('980');
    expect(fmtCompact(1234)).toBe('1.2k');
    expect(fmtCompact(34567)).toBe('35k');
  });
  it('maps glyphs and labels', () => {
    expect(kindGlyph('component')).toBe('cmp');
    expect(kindGlyph('chunk')).toBe('dir');
    expect(kindGlyph('external')).toBe('ext');
    expect(relationLabel('calls', 'in')).toBe('called by');
    expect(relationLabel('imports', 'out')).toBe('imports');
  });
  it('sums symbol kinds from meta counts', () => {
    expect(countSymbols({ file: 10, function: 3, component: 2, method: 1, external: 4 })).toBe(6);
    expect(countSymbols(undefined)).toBe(0);
  });
  it('picks the dominant kind deterministically', () => {
    expect(dominantKind({ calls: 2, imports: 2, renders: 1 })).toBe('imports');
    expect(dominantKind({})).toBeUndefined();
    expect(kindsSummary({ calls: 2, imports: 1 })).toBe('imports 1 · calls 2');
  });
  it('scales edge width with log(weight)', () => {
    expect(edgeStrokeWidth(1)).toBe(1);
    expect(edgeStrokeWidth(2)).toBeCloseTo(1.75);
    expect(edgeStrokeWidth(4)).toBeGreaterThan(edgeStrokeWidth(2));
    expect(edgeStrokeWidth(1e9)).toBe(5.5);
    expect(edgeStrokeWidth(0)).toBe(1);
  });
});
