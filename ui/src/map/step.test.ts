import { describe, expect, it } from 'vitest';
import { nextBox } from './step';

const box = (id: string, x: number, y: number) => ({ id, x, y, w: 100, h: 30 });
/*  a   b
    c   d   e */
const boxes = [box('a', 0, 0), box('b', 200, 0), box('c', 0, 100), box('d', 200, 100), box('e', 400, 100)];

describe('the arrow keys on a map', () => {
  it('go to the nearest box on that side', () => {
    expect(nextBox(boxes, 'a', 'ArrowRight')).toBe('b');
    expect(nextBox(boxes, 'a', 'ArrowDown')).toBe('c');
    expect(nextBox(boxes, 'e', 'ArrowLeft')).toBe('d');
    expect(nextBox(boxes, 'd', 'ArrowUp')).toBe('b');
  });
  it('stay where they are at the edge', () => {
    expect(nextBox(boxes, 'a', 'ArrowUp')).toBe('a');
    expect(nextBox(boxes, 'e', 'ArrowRight')).toBe('e');
  });
  it('begin at the top left when nothing is picked, or what is picked has no box', () => {
    expect(nextBox(boxes, null, 'ArrowDown')).toBe('a');
    expect(nextBox(boxes, 'gone', 'ArrowLeft')).toBe('a');
    expect(nextBox([], null, 'ArrowDown')).toBeUndefined();
  });
  it('go from an open box to what is in it, and back', () => {
    const open = [{ id: 'folder', x: 0, y: 0, w: 400, h: 300 }, box('one', 20, 60), box('two', 20, 120)];
    expect(nextBox(open, 'folder', 'ArrowDown')).toBe('one');
    expect(nextBox(open, 'one', 'ArrowDown')).toBe('two');
    expect(nextBox(open, 'one', 'ArrowUp')).toBe('folder');
  });
});
