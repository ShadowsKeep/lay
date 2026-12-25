import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DESKTOP_ACTIONS, KEPT, keepAddress } from '../ui/src/desktop';
import { OSV_PAGE, PACKAGIST_PAGE, PACKAGIST_RECORD, urlOf } from '../src/security/records';
import { GUIDE } from '../ui/src/commands';
import { PACK_GUIDE } from '../ui/src/util';

/** A list of texts in main.rs. */
const inRust = (name: string): string[] => {
  const rust = readFileSync(new URL('../desktop/src-tauri/src/main.rs', import.meta.url), 'utf8');
  const list = new RegExp(`^const ${name}: \\[&str; \\d+\\] = \\[([^\\]]+)\\];$`, 'm').exec(rust)?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
};

it('the desktop app knows every outside link of the page, which its window would refuse', () => {
  const dir = new URL('../ui/src/', import.meta.url);
  const links = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.tsx'))
    .flatMap((f) => [...readFileSync(new URL(f.replaceAll('\\', '/'), dir), 'utf8').matchAll(/<a\b[^>]*target="_blank"/g)].map((m) => /href=(\S+)/.exec(m[0])?.[1]));
  const written = links.filter((href) => href?.startsWith('"')).map((href) => href!.slice(1, -1));
  expect(inRust('GUIDES')).toEqual([GUIDE, PACK_GUIDE, ...written]);
  expect(written.length).toBe(1);
  // Menu.tsx has the guide, and PackagePage.tsx the records of the next test: a new one has to be let out in main.rs too
  expect(links.filter((href) => !href?.startsWith('"')).sort()).toEqual(['{PACK_GUIDE}', '{href}', '{item.href}']);
});

it('the desktop app knows where a known problem of a package is described', () => {
  expect(inRust('RECORDS')).toEqual([urlOf('GHSA-', [], '').replace('GHSA-', ''), OSV_PAGE, PACKAGIST_RECORD, PACKAGIST_PAGE]);
});

it('the page and the window have one list of what the page may ask for', () => {
  const rust = readFileSync(new URL('../desktop/src-tauri/src/main.rs', import.meta.url), 'utf8');
  const list = /^const ACTIONS: \[&str; \d+\] = \[([^\]]+)\];$/m.exec(rust)?.[1];
  expect(list?.split(',').map((a) => a.trim().replaceAll('"', ''))).toEqual([...DESKTOP_ACTIONS]);
});

it('the page and the window keep the same things for the next start', () => {
  const rust = readFileSync(new URL('../desktop/src-tauri/src/main.rs', import.meta.url), 'utf8');
  const list = /^const KEPT: \[&str; \d+\] = \[([^\]]+)\];$/m.exec(rust)?.[1];
  expect(list?.split(',').map((a) => a.trim().replaceAll('"', ''))).toEqual([...KEPT]);
  // what main.rs reads in its own test
  const saved = new Map([['lay.settings', '{"a":"b & c+d é"}'], ['lay.theme', 'light']]);
  expect(keepAddress((key) => saved.get(key) ?? null)).toBe('lay:keep?%7B%22lay.settings%22%3A%22%7B%5C%22a%5C%22%3A%5C%22b%20%26%20c%2Bd%20%C3%A9%5C%22%7D%22%7D');
});

it('the start page brings no package that the licence notices do not know: they are read from the map page', () => {
  const dir = new URL('../ui/src/start/', import.meta.url);
  const names = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'));
  const from = names.flatMap((f) => [...readFileSync(new URL(f, dir), 'utf8').matchAll(/(?:from|^import) '([^.'][^']*)'/gm)].map((m) => m[1]!));
  expect(names).toContain('main.tsx');
  expect([...new Set(from)].sort()).toEqual(['preact', 'preact/hooks', 'virtual:lay-theme.css']);
});
