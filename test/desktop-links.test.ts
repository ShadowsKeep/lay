import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DESKTOP_ACTIONS, KEPT, keepAddress } from '../ui/src/desktop';
import { GUIDE } from '../ui/src/frame/menus';

it('the desktop app knows the one outside link of the page, which its window would refuse', () => {
  const rust = readFileSync(new URL('../desktop/src-tauri/src/main.rs', import.meta.url), 'utf8');
  expect(/^const GUIDE: &str = "([^"]+)";$/m.exec(rust)?.[1]).toBe(GUIDE);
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
