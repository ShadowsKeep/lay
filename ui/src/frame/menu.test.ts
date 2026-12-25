import { describe, expect, it } from 'vitest';
import { placeMenu, tidy } from './Menu';

describe('a menu that left things out', () => {
  const a = { text: 'a' };
  it('has no line at an end, and never two together', () => {
    expect(tidy(['-', a, '-', '-', a, '-'])).toEqual([a, '-', a]);
    expect(tidy(['-', '-'])).toEqual([]);
    expect(tidy([])).toEqual([]);
  });
});

describe('where a menu goes', () => {
  const row = { left: 100, right: 160, top: 5, bottom: 29 };
  const small = { width: 200, height: 100 };
  const window = { width: 1000, height: 600 };
  it('is under its button, beside its row, or where the click was', () => {
    expect(placeMenu('under', row, small, window)).toEqual({ left: 100, top: 32 });
    expect(placeMenu('beside', row, small, window)).toEqual({ left: 158, top: 0 + 4 });
    expect(placeMenu('at', { left: 300, right: 300, top: 200, bottom: 200 }, small, window)).toEqual({ left: 300, top: 200 });
    expect(placeMenu('above', { left: 4, right: 40, top: 560, bottom: 596 }, small, window)).toEqual({ left: 44, top: 496 });
  });
  it('goes to the other side where there is no room', () => {
    const far = { left: 900, right: 990, top: 300, bottom: 324 };
    expect(placeMenu('under', far, small, window)).toEqual({ left: 790, top: 327 });
    expect(placeMenu('beside', far, small, window)).toEqual({ left: 702, top: 295 });
    expect(placeMenu('at', { left: 900, right: 900, top: 590, bottom: 590 }, small, window)).toEqual({ left: 700, top: 496 });
  });
  it('never leaves the window, however big it is', () => {
    for (const how of ['under', 'beside', 'at', 'above'] as const) {
      const { left, top } = placeMenu(how, { left: 30, right: 300, top: 60, bottom: 84 }, { width: 392, height: 262 }, { width: 400, height: 270 });
      expect([left, top], how).toEqual([4, 4]);
    }
  });
});
