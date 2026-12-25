import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TouchGroup, TouchesResponse } from '../src/model/api.js';
import { modelEvents, nextFile, relativeFile, touchRows } from '../vscode/src/view.js';

const at = { file: 'src/orders/api.ts', line: 14 };
const group = (name: string, items = 1): TouchGroup => ({
  key: name,
  name,
  kind: 'file',
  relation: 'calls',
  at,
  items: Array.from({ length: items }, (_, i) => ({ name: `f${i}`, relation: 'calls', at: { file: at.file, line: 20 + i } })),
});
const response = (more: Partial<TouchesResponse> = {}): TouchesResponse => ({
  file: 'src/orders/api.ts',
  system: 'ready',
  uses: [],
  usesTotal: 0,
  usedBy: [],
  usedByTotal: 0,
  issues: [],
  issueTotal: 0,
  ancestors: [],
  ...more,
});

describe('touchRows', () => {
  it('shows both sides, and problems only when there are some', () => {
    expect(touchRows(response()).map((r) => r.label)).toEqual(['Uses (0)', 'Used by (0)']);
    const rows = touchRows(response({ issues: [{ severity: 'error', kind: 'missing-export', message: 'db has no export "x"', line: 2 }], issueTotal: 1 }));
    expect(rows.map((r) => r.label)).toEqual(['Uses (0)', 'Used by (0)', 'Problems (1)']);
    expect(rows[2]!.children).toEqual([{ label: 'db has no export "x"', detail: 'api.ts:2', at: { file: 'src/orders/api.ts', line: 2 } }]);
  });

  it('makes a row per group, with where it happens, which opens only when there is more than one thing in it', () => {
    const [uses] = touchRows(response({ uses: [group('orders table'), group('src/db.ts', 2)], usesTotal: 2 }));
    expect(uses!.children![0]).toEqual({ label: 'orders table', detail: 'calls  api.ts:14', at });
    expect(uses!.children![1]!.children).toEqual([
      { label: 'f0', detail: 'calls  api.ts:20', at: { file: at.file, line: 20 } },
      { label: 'f1', detail: 'calls  api.ts:21', at: { file: at.file, line: 21 } },
    ]);
  });

  it('says how many more there are past the cut', () => {
    const [, usedBy] = touchRows(response({ usedBy: [group('a.ts')], usedByTotal: 101 }));
    expect(usedBy!.label).toBe('Used by (101)');
    expect(usedBy!.children!.at(-1)).toEqual({ label: '… and 100 more, on the map', command: 'lay.showOnMap' });
  });

  it('says when the list is from an old scan and why, and offers a restart', () => {
    expect(touchRows(response({ refreshFailed: 'boom' })).at(-1)).toEqual({ label: 'Out of date: reading the files again failed. Restart lay', detail: 'boom', command: 'lay.restart' });
  });

  it('does not offer a restart that would run out of memory again', () => {
    const reason = 'lay stopped reading the code because it used more than the 16000 MB it may use.';
    expect(touchRows(response({ refreshFailed: reason })).at(-1)).toEqual({
      label: 'Out of date: too big for VS Code’s Node. This is the saved scan',
      detail: reason,
      command: 'lay.showLog',
    });
  });

  it('says when database and service links are not in the list', () => {
    expect(touchRows(response({ system: 'pending' })).at(-1)).toEqual({ label: 'Database and service links: still scanning' });
    expect(touchRows(response({ system: 'failed' })).at(-1)).toEqual({ label: 'Database and service links: the scan failed', command: 'lay.showLog' });
  });
});

describe('relativeFile', () => {
  it('gives the path the scan uses, whatever the case of the drive letter', () => {
    expect(relativeFile('c:\\Work\\shop', 'C:\\work\\shop\\src\\a b.ts', path.win32)).toBe('src/a b.ts');
    expect(relativeFile('/w/shop', '/w/shop/..notes/ü.ts', path.posix)).toBe('..notes/ü.ts');
  });

  it('knows a file outside the folder', () => {
    expect(relativeFile('/w/shop', '/w/other/a.ts', path.posix)).toBeUndefined();
    expect(relativeFile('/w/shop', '/w/shop', path.posix)).toBeUndefined();
    expect(relativeFile('/w/shop', '/w', path.posix)).toBeUndefined();
    expect(relativeFile('c:\\w', 'd:\\w\\a.ts', path.win32)).toBeUndefined();
  });
});

describe('nextFile', () => {
  it('follows files and keeps the last one when focus goes elsewhere', () => {
    expect(nextFile('/w/a.ts', { scheme: 'file', fsPath: '/w/b.ts' })).toBe('/w/b.ts');
    expect(nextFile('/w/a.ts', undefined)).toBe('/w/a.ts');
    expect(nextFile('/w/a.ts', { scheme: 'output', fsPath: 'x' })).toBe('/w/a.ts');
  });
});

describe('modelEvents', () => {
  it('sees a changed scan in whole events only', () => {
    expect(modelEvents('event: model\ndata: {}\n\n: pi')).toEqual({ changed: true, rest: ': pi' });
    expect(modelEvents('retry: 3000\n: connected r0\n\n: ping\n\n')).toEqual({ changed: false, rest: '' });
    expect(modelEvents('event: model\ndata: {')).toEqual({ changed: false, rest: 'event: model\ndata: {' });
  });
});
