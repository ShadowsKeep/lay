import { describe, expect, it } from 'vitest';
import { createTyped, typedTo } from './typed';

const names = ['apps', 'cart.ts', 'Client.ts', 'lay.ts', 'website'];

describe('typing a name in a list', () => {
  it('goes to the next row that starts with it, and round the end', () => {
    expect(typedTo(names, 0, 'c')).toBe(1);
    expect(typedTo(names, 1, 'c')).toBe(2);
    expect(typedTo(names, 4, 'l')).toBe(3);
    expect(typedTo(names, -1, 'a')).toBe(0);
  });
  it('stays on a row that still fits when more is typed, whatever the capitals', () => {
    expect(typedTo(names, 1, 'cl')).toBe(2);
    expect(typedTo(names, 2, 'CLI')).toBe(2);
  });
  it('goes on to the next one when the same letter is pressed again', () => {
    expect(typedTo(names, 1, 'cc')).toBe(2);
    expect(typedTo(names, 2, 'ccc')).toBe(1);
  });
  it('finds nothing where nothing fits', () => {
    expect(typedTo(names, 2, 'x')).toBe(-1);
    expect(typedTo([], -1, 'a')).toBe(-1);
  });
  it('puts letters together that come soon after each other', () => {
    const typed = createTyped();
    expect(typed('l', 1000)).toBe('l');
    expect(typed('a', 1400)).toBe('la');
    expect(typed('w', 4000)).toBe('w');
    expect(typed('Enter', 4100)).toBe('');
    // a space only belongs to it when something was typed
    expect(typed(' ', 9000)).toBe('');
    expect(typed('a', 9100)).toBe('a');
    expect(typed(' ', 9200)).toBe('a ');
  });
});
