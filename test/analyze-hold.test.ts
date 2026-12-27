/** When lay stops holding all programs, and when it holds them again. The memory in these tests is made up. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IncrementalAnalyzer } from '../src/analyze/index.js';
import { Programs, SourceFileCache, discoverPrograms } from '../src/analyze/program.js';
import { AWKWARD, comparable, folder, together, write } from './one-at-a-time.js';

/** MB that something holds, MB that nothing holds any more, and how often the second was cleared up. */
const memory = vi.hoisted(() => ({ live: 100, rubbish: 0, free: 8000, cleared: 0 }));
vi.mock('../src/analyze/memory.js', async (original) => ({
  ...(await original<typeof import('../src/analyze/memory.js')>()),
  usedMb: () => memory.live + memory.rubbish,
  limitMb: () => 4000,
  freeMb: () => memory.free,
  clearRubbish: () => {
    memory.cleared++;
    memory.rubbish = 0;
  },
}));
beforeEach(() => void Object.assign(memory, { live: 100, rubbish: 0, free: 8000, cleared: 0 }));

const programsOf = (files?: Record<string, string>) => new Programs(discoverPrograms(folder(files), undefined, []).specs, new SourceFileCache());
const readAll = (programs: Programs) => programs.specs.forEach((_, i) => programs.at(i));

describe('holding the programs of a folder', () => {
  it('goes on when most of the memory in use is rubbish', () => {
    const programs = programsOf();
    memory.rubbish = 1500;
    readAll(programs);
    expect(programs.letGo).toBe(false);
    expect(programs.held).toHaveLength(4);
    expect(memory.cleared).toBe(1);
  });

  it('goes on with little left on the computer, when the programs themselves take little', () => {
    const programs = programsOf();
    Object.assign(memory, { rubbish: 700, free: 900 });
    readAll(programs);
    expect(programs.letGo).toBe(false);
  });

  it('ends when what is in use is needed', () => {
    const programs = programsOf();
    memory.live = 1500;
    readAll(programs);
    expect(programs.held).toEqual([3]);
    expect(programs.letGo).toBe(true);
  });

  it('gives the memory back at once when it ends: what was held is rubbish from then on', () => {
    const programs = programsOf();
    programs.at(0);
    programs.at(1);
    memory.live = 1500;
    programs.at(2);
    expect(programs.held).toEqual([2]);
    // once to see what is needed, and once for the two that went
    expect(memory.cleared).toBe(2);
    programs.at(3);
    programs.at(0);
    expect(memory.cleared).toBe(2);
  });

  it('never ends for a project with one: there is nothing to let go of', () => {
    const programs = programsOf({ 'tsconfig.json': '{"include":["src"]}', 'src/a.ts': 'export const a = 1;\n' });
    expect(programs.specs).toHaveLength(1);
    Object.assign(memory, { live: 3500, free: 300 });
    readAll(programs);
    expect(programs.letGo).toBe(false);
    expect(memory.cleared).toBe(0);
  });

  it('starts again with an edit, once there is room, and still finds what a fresh scan finds', async () => {
    const root = folder();
    const lines: string[] = [];
    const inc = new IncrementalAnalyzer({ root, onProgress: (m) => lines.push(m) });
    const holding = () => (inc as unknown as { programs: Programs }).programs;
    try {
      memory.live = 1500;
      await inc.init();
      expect(holding().letGo).toBe(true);
      memory.live = 200;
      for (const n of [1, 2, 3]) {
        lines.length = 0;
        const { model } = await inc.update(write(root, { 'one/src/index.ts': `${AWKWARD['one/src/index.ts']}export const more${n} = ${n};\n` }));
        expect(comparable(model)).toBe(comparable(await together({ root })));
        expect(holding().letGo).toBe(false);
        expect(lines.some((m) => m.includes('one at a time'))).toBe(false);
      }
      expect(holding().held).toHaveLength(4);
      // now one that needs one program only
      lines.length = 0;
      memory.live = 1500;
      const { model } = await inc.update(write(root, { 'three/src/main.ts': `${AWKWARD['three/src/main.ts']}export const last = 1;\n` }));
      expect(comparable(model)).toBe(comparable(await together({ root })));
      expect(holding().letGo).toBe(true);
    } finally {
      inc.dispose();
    }
  });

  it('keeps what one edit built for the next, in whatever app that is, unless a file is new or gone', async () => {
    const root = folder({ ...AWKWARD, 'shared/alone.ts': 'export const alone = 1;\n' });
    const inc = new IncrementalAnalyzer({ root });
    const programs = () => (inc as unknown as { programs: Programs }).programs;
    const numberOf = (key: string) => programs().specs.findIndex((s) => s.key.startsWith(key));
    try {
      memory.live = 1500;
      await inc.init();
      expect(programs().held).toHaveLength(1);
      memory.live = 200;
      await inc.update(write(root, { 'three/src/main.ts': `${AWKWARD['three/src/main.ts']}export const last = 1;\n` }));
      const three = programs().holding(numberOf('three'));
      expect(three).toBeDefined();
      await inc.update(write(root, { 'shared/alone.ts': 'export const alone = 2;\n' }));
      expect(programs().holding(numberOf('three'))).toBe(three);
      expect(programs().held).toHaveLength(2);
      const { model } = await inc.update(write(root, { 'one/src/not-there.ts': 'export const gone = 1;\n' }));
      expect(programs().holding(numberOf('three'))).not.toBe(three);
      expect(comparable(model)).toBe(comparable(await together({ root })));
      // no room any more: only what the edit needs
      memory.live = 1500;
      await inc.update(write(root, { 'shared/alone.ts': 'export const alone = 3;\n' }));
      expect(programs().held).toEqual([numberOf('(inferred)')]);
    } finally {
      inc.dispose();
    }
  });
});
