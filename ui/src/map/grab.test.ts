import { describe, expect, it } from 'vitest';
import { followed, gripOf } from './grab';

const at = (x: number, y: number) => ({ x, y });

describe('moving a map by hand', () => {
  it('one pointer moves it at the same zoom', () => {
    expect(followed({ x: 10, y: 20, k: 2 }, gripOf([at(100, 100)]), gripOf([at(130, 90)]), 0.1, 4)).toEqual({ x: 40, y: 10, k: 2 });
  });
  it('two fingers that part make it larger, and what was between them stays there', () => {
    const before = { x: 10, y: 20, k: 1 };
    const next = followed(before, gripOf([at(90, 100), at(110, 100)]), gripOf([at(70, 100), at(130, 100)]), 0.1, 4);
    expect(next.k).toBe(3);
    // the place of the map under the middle of the fingers
    expect((100 - next.x) / next.k).toBeCloseTo((100 - before.x) / before.k);
    expect((100 - next.y) / next.k).toBeCloseTo((100 - before.y) / before.k);
  });
  it('stops at the largest and the smallest', () => {
    const from = gripOf([at(90, 0), at(110, 0)]);
    expect(followed({ x: 0, y: 0, k: 1 }, from, gripOf([at(0, 0), at(400, 0)]), 0.5, 4).k).toBe(4);
    expect(followed({ x: 0, y: 0, k: 1 }, from, gripOf([at(99, 0), at(100, 0)]), 0.5, 4).k).toBe(0.5);
  });
});
