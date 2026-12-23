/** The one-line rows the MCP server answers with. */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { changedSince } from '../src/mcp/changed.js';
import { codeRow, entityRow, linkRow, nodeRow } from '../src/mcp/rows.js';
import { field, fit, row } from '../src/mcp/shape.js';
import type { Entity } from '../src/model/types.js';
import type { SystemLink, SystemNode } from '../src/system/types.js';
import type { TouchedCode } from '../src/system/touches.js';

const through = (item: unknown): string => (JSON.parse(fit({ items: [item] })) as { items: string[] }).items[0]!;

const fn = (file: string, name: string, start: number, end: number): Entity => ({
  id: `sym:${file}#${name}`,
  kind: 'function',
  name,
  file,
  range: { start: { line: start, column: 1 }, end: { line: end, column: 2 } },
});

describe('field and row', () => {
  it('quotes what would read as more or less than one field', () => {
    expect(field('src/a.ts')).toBe('src/a.ts');
    expect(field('a b')).toBe('"a b"');
    expect(field('')).toBe('""');
    expect(field('say"so')).toBe('"say\\"so"');
    expect(field('evil\ndeclared at "x:1')).toBe('"evil declared at \\"x:1"');
  });

  it('is not cleaned a second time: a symbol called basic is no credential', () => {
    const made = row('in', 'calls', field('sym:a.ts#basic'), 'L166-178');
    expect(through(made)).toBe('in calls sym:a.ts#basic L166-178');
  });

  it('keeps its end when it is longer than one string may be', () => {
    const made = row(field(`sym:${'a'.repeat(400)}`), field('b'.repeat(400)), 'L3', false, undefined);
    expect(through(made).endsWith(' L3')).toBe(true);
    expect(through(made).length).toBeGreaterThan(700);
  });

  it('still masks a secret that is in a field', () => {
    const key = ['sk', 'live', 'aB3dEfGhIj4KlMnOpQrStU'].join('_');
    expect(through(row(field(`sym:a.ts#${key}`)))).toBe('sym:a.ts#[redacted]');
  });
});

describe('rows for code', () => {
  const use = (over: Partial<TouchedCode>): TouchedCode => ({ direction: 'in', other: 'sym:src/a.ts#f', entity: fn('src/a.ts', 'f', 3, 9), kinds: ['calls'], level: 1, ...over });

  it('writes a caller with its lines and the line of the call', () => {
    expect(codeRow(use({ site: { file: 'src/a.ts', line: 5 } }), 'src/t.ts', false).text).toBe('in calls function sym:src/a.ts#f L3-9 at 5');
  });

  it('gives the path of a site that is not in the obvious file', () => {
    // out: the obvious file is the target's, which at depth 2 is often not where the site is
    expect(codeRow(use({ direction: 'out', site: { file: 'src/b.ts', line: 7 }, level: 2 }), 'src/t.ts', true).text).toBe('out calls function sym:src/a.ts#f L3-9 depth=2 at src/b.ts:7');
    expect(codeRow(use({ direction: 'out', site: { file: 'src/t.ts', line: 7 } }), 'src/t.ts', false).text).toBe('out calls function sym:src/a.ts#f L3-9 at 7');
  });

  it('writes several relations as one field, and what the model does not hold by its ref alone', () => {
    expect(codeRow({ direction: 'out', other: 'ext:gone', kinds: ['imports', 'calls'], level: 1 }, 'src/t.ts', false).text).toBe('out imports,calls ext:gone');
  });

  it('adds a name or a file the ref does not hold', () => {
    expect(entityRow({ id: 'file:src/a.ts', kind: 'file', name: 'a.ts', file: 'src/a.ts' }).text).toBe('file file:src/a.ts');
    expect(entityRow({ id: 'ext:stripe', kind: 'external', name: 'stripe' }).text).toBe('external ext:stripe');
    expect(entityRow({ id: 'chunk:web', kind: 'chunk', name: 'main entry', file: 'web/dist' }).text).toBe('chunk chunk:web name="main entry" file=web/dist');
    expect(entityRow(fn('src/a.ts', 'one', 4, 4)).text).toBe('function sym:src/a.ts#one L4');
  });
});

describe('rows for the system', () => {
  const node: SystemNode = { id: 'twenty:object:parcel', kind: 'object', name: 'Parcel', pack: 'twenty', file: 'apps/s/parcel.ts', line: 4 };
  const link: SystemLink = {
    id: 'x',
    kind: 'http',
    from: 'compose:service:web',
    to: 'http:external:stripe',
    pack: 'http',
    confidence: 'inferred',
    evidence: [1, 2, 3].map((line) => ({ file: 'web/a b.ts', line })),
    attrs: { method: 'POST', path: '/v1/x', other: 'left out' },
  };

  it('writes a node with the name its id does not spell', () => {
    expect(nodeRow(node).text).toBe('object twenty:object:parcel L4 name=Parcel file=apps/s/parcel.ts');
    expect(nodeRow(node, 'system').text).toBe('system object twenty:object:parcel L4 name=Parcel file=apps/s/parcel.ts');
  });

  it('writes a link with two sites, how many there are, and its attributes', () => {
    expect(linkRow(link, 'out', 'other=Stripe').text).toBe(
      'out other=Stripe http compose:service:web http:external:stripe inferred at "web/a b.ts:1" at "web/a b.ts:2" sites=3 method=POST path=/v1/x',
    );
  });
});

describe('changedSince', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'lay-changed-'));
  const root = path.join(base, 'project');
  const scannedAt = '2026-01-02T00:00:00.000Z';
  const put = (file: string, when: string): void => {
    writeFileSync(file, 'x');
    utimesSync(file, new Date(when), new Date(when));
  };
  mkdirSync(path.join(root, 'src'), { recursive: true });
  put(path.join(root, 'src', 'old.ts'), '2026-01-01T00:00:00Z');
  put(path.join(root, 'src', 'new.ts'), '2026-01-03T00:00:00Z');
  put(path.join(base, 'outside.ts'), '2026-01-03T00:00:00Z');
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('lists the files written after the scan, and the ones that are gone', () => {
    expect(changedSince(root, scannedAt, ['src/old.ts', 'src/new.ts', 'src/gone.ts', 'src/new.ts'])).toEqual(['src/gone.ts', 'src/new.ts']);
  });

  it('never looks outside the project, and passes over folders', () => {
    expect(changedSince(root, scannedAt, ['../outside.ts', path.join(base, 'outside.ts'), '//host/share/x.ts', 'src', '.'])).toEqual([]);
  });

  it('says nothing without a project folder or a date to compare with', () => {
    expect(changedSince(path.join(base, 'no-such'), scannedAt, ['src/new.ts'])).toEqual([]);
    expect(changedSince(root, '', ['src/new.ts'])).toEqual([]);
  });
});
