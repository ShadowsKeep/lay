import { describe, expect, it } from 'vitest';
import { writes } from '../src/written.js';

/** A folder as the watcher finds it: when each file was written, in minutes. The watcher starts at minute 100. */
function watched(platform: NodeJS.Platform = 'win32') {
  const files = new Map<string, { mtimeMs: number; ctimeMs: number; size: number }>();
  const at = (minute: number): number => minute * 60_000;
  let now = at(100);
  const wrote = writes({
    platform,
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

  it('is believed on other systems, which say nothing of reading', () => {
    const { wrote, put } = watched('linux');
    put('a.ts', 3);
    expect(wrote('change', 'a.ts')).toBe(true);
  });
});
