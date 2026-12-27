import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asItWas, factsOf, writes } from '../src/written.js';

/** A folder as the watcher finds it: when each file was written, in minutes. The watcher starts at minute 100. */
function watched(platform: NodeJS.Platform = 'win32', known: Record<string, number> = {}) {
  const files = new Map<string, { mtimeMs: number; ctimeMs: number; size: number }>();
  const at = (minute: number): number => minute * 60_000;
  let now = at(100);
  for (const [name, minute] of Object.entries(known)) files.set(name, { mtimeMs: at(minute), ctimeMs: at(minute), size: 1 });
  const before = new Map([...files].map(([name, facts]) => [name, factsOf(facts)]));
  const wrote = writes({
    platform,
    before: (name) => before.get(name),
    now: () => now,
    stat: (name) => {
      const facts = files.get(name);
      if (!facts) throw new Error('ENOENT');
      return facts;
    },
  });
  return {
    wrote,
    /** Minute `minute`: the file is saved. */
    save: (name: string, minute: number, size = 1) => {
      now = at(minute);
      files.set(name, { mtimeMs: now, ctimeMs: now, size });
    },
    put: (name: string, written: number, moved = written) => files.set(name, { mtimeMs: at(written), ctimeMs: at(moved), size: 1 }),
    later: (minute: number) => void (now = at(minute)),
    remove: (name: string) => files.delete(name),
  };
}

describe('a file that Windows says changed', () => {
  it('did not when it was only read: nobody wrote to it since lay listens', () => {
    const { wrote, put, later } = watched();
    put('a.ts', 3);
    later(130);
    expect(wrote('change', 'a.ts')).toBe(false);
  });

  it('did when it was saved, each time, and not when it is read after that', () => {
    const { wrote, put, save, later } = watched();
    put('a.ts', 3);
    save('a.ts', 101);
    expect(wrote('change', 'a.ts')).toBe(true);
    later(170);
    expect(wrote('change', 'a.ts')).toBe(false);
    save('a.ts', 171);
    later(172);
    expect(wrote('change', 'a.ts')).toBe(true);
  });

  it('did when it was saved long ago and lay hears of it only now, because it was busy', () => {
    const { wrote, save, later } = watched();
    save('a.ts', 101);
    later(140);
    expect(wrote('change', 'a.ts')).toBe(true);
  });

  it('did when a file from an earlier day was put in its place', () => {
    const { wrote, put, later } = watched();
    put('a.ts', 3, 120);
    later(121);
    expect(wrote('change', 'a.ts')).toBe(true);
  });

  it('may have, when it was written shortly before: the clock of another computer can be a little behind', () => {
    const { wrote, put } = watched();
    put('a.ts', 95);
    expect(wrote('change', 'a.ts')).toBe(true);
  });

  it('is saved twice within a moment: a disk can keep the time in steps of two seconds', () => {
    const { wrote, save } = watched();
    save('a.ts', 101);
    expect(wrote('change', 'a.ts')).toBe(true);
    save('a.ts', 101);
    expect(wrote('change', 'a.ts')).toBe(true);
  });

  it('did when it is gone, is new or has another name', () => {
    const { wrote, put } = watched();
    expect(wrote('change', 'gone.ts')).toBe(true);
    put('moved.ts', 3);
    expect(wrote('rename', 'moved.ts')).toBe(true);
  });

  it('did when an older file was copied over it: Windows gives the copy both times of the older one', () => {
    const { wrote, put, later } = watched('win32', { 'a.ts': 50 });
    put('a.ts', 3);
    later(120);
    expect(wrote('change', 'a.ts')).toBe(true);
    later(180);
    expect(wrote('change', 'a.ts')).toBe(false);
  });

  it('did when the same older file is put back once more, after a save that takes another file for it', () => {
    const { wrote, put, later } = watched('win32', { 'a.ts': 50 });
    put('a.ts', 3);
    expect(wrote('change', 'a.ts')).toBe(true);
    later(110);
    put('a.ts', 110);
    expect(wrote('rename', 'a.ts')).toBe(true);
    later(120);
    put('a.ts', 3);
    expect(wrote('change', 'a.ts')).toBe(true);
  });

  it('did when the clock of the disk is an hour behind, or this one was set back', () => {
    const { wrote, put, later } = watched('win32', { 'a.ts': 3 });
    later(105);
    put('a.ts', 45);
    expect(wrote('change', 'a.ts')).toBe(true);
    later(30);
    put('a.ts', 30);
    expect(wrote('change', 'a.ts')).toBe(true);
  });

  it('did not when it is as it was, also when that was a minute before lay began', () => {
    const { wrote, later } = watched('win32', { 'a.ts': 99 });
    later(101);
    expect(wrote('change', 'a.ts')).toBe(false);
  });

  it('did when it was removed and came back as it was', () => {
    const { wrote, put, remove, later } = watched('win32', { 'a.ts': 3 });
    remove('a.ts');
    expect(wrote('rename', 'a.ts')).toBe(true);
    later(120);
    put('a.ts', 3);
    expect(wrote('rename', 'a.ts')).toBe(true);
  });

  it('is believed on other systems, which say nothing of reading', () => {
    const { wrote, put } = watched('linux');
    put('a.ts', 3);
    expect(wrote('change', 'a.ts')).toBe(true);
  });
});

describe('how the files of a folder were', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(process.env.LAY_TEST_TMP || os.tmpdir(), 'lay-as-it-was-'));
    for (const name of ['a.ts', 'deep/er/B.json', 'node_modules/x/index.js']) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), name);
    }
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const skip = (abs: string): boolean => path.basename(abs) === 'node_modules';

  it('is known for each file, however its name is written, and not for the folders that are left out', async () => {
    const was = asItWas(dir, skip, 'win32');
    await was.done;
    expect(was.get(path.join(dir, 'a.ts'))).toBe(factsOf(statSync(path.join(dir, 'a.ts'))));
    expect(was.get(path.join(dir, 'Deep', 'er', 'b.json'))).toBe(factsOf(statSync(path.join(dir, 'deep/er/B.json'))));
    expect(was.get(path.join(dir, 'node_modules/x/index.js'))).toBeUndefined();
  });

  it('is not looked for on other systems, nor once it is stopped', async () => {
    const other = asItWas(dir, skip, 'linux');
    await other.done;
    expect(other.get(path.join(dir, 'a.ts'))).toBeUndefined();
    const was = asItWas(dir, skip, 'win32');
    was.stop();
    await was.done;
    expect(was.get(path.join(dir, 'deep/er/B.json'))).toBeUndefined();
  });

  it('is nothing for a folder that is not there', async () => {
    const was = asItWas(path.join(dir, 'gone'), skip, 'win32');
    await was.done;
    expect(was.get(path.join(dir, 'gone', 'a.ts'))).toBeUndefined();
  });
});
