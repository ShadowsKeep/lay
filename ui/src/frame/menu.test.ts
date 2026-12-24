import { describe, expect, it } from 'vitest';
import { tidy } from './Menu';

describe('a menu that left things out', () => {
  const a = { text: 'a' };
  it('has no line at an end, and never two together', () => {
    expect(tidy(['-', a, '-', '-', a, '-'])).toEqual([a, '-', a]);
    expect(tidy(['-', '-'])).toEqual([]);
    expect(tidy([])).toEqual([]);
  });
});
