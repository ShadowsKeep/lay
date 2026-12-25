import { describe, expect, it } from 'vitest';
import { DEFAULT_SIZES, clampSize, gridOf, panelHeight, readSizes, widthOf } from './sizes';

describe('how wide the window is', () => {
  it('is wide from 1100, middle from 720', () => {
    expect([1100, 1099, 720, 719, 0].map(widthOf)).toEqual(['wide', 'middle', 'middle', 'narrow', 'narrow']);
  });
});

describe('the columns', () => {
  const s = { ...DEFAULT_SIZES, side: 300, second: 410 };
  it('are the icon bar, the side bar, the page and, when there is room and need, the second one', () => {
    expect(gridOf('wide', s, true)).toEqual({ columns: '44px min(300px, 33vw) minmax(0, 1fr) min(410px, 33vw)', overlay: false });
    expect(gridOf('wide', s, false)).toEqual({ columns: '44px min(300px, 33vw) minmax(0, 1fr)', overlay: false });
    expect(gridOf('wide', { ...s, sideOpen: false }, true).columns).toBe('44px minmax(0, 1fr) min(410px, 33vw)');
  });
  it('have a side bar that can be dragged in the middle width too, and no second column', () => {
    expect(gridOf('middle', s, true)).toEqual({ columns: '44px min(300px, 33vw) minmax(0, 1fr)', overlay: false });
    expect(gridOf('middle', { ...s, sideOpen: false }, true).columns).toBe('44px minmax(0, 1fr)');
  });
  it('have no icon bar inside VS Code', () => {
    expect(gridOf('wide', s, false, false).columns).toBe('min(300px, 33vw) minmax(0, 1fr)');
    expect(gridOf('narrow', s, false, false).columns).toBe('minmax(0, 1fr)');
  });
  it('leave the side bar over the page when it is narrow', () => {
    expect(gridOf('narrow', s, true)).toEqual({ columns: '44px minmax(0, 1fr)', overlay: true });
  });
});

describe('a drag', () => {
  it('stops at a third of the window and at a size that can still be read', () => {
    expect(clampSize('side', 900, 1200)).toBe(400);
    expect(clampSize('side', 20, 1200)).toBe(170);
    expect(clampSize('second', 20, 1200)).toBe(240);
    expect(clampSize('panel', 900, 900)).toBe(630);
    expect(clampSize('side', 301.6, 1200)).toBe(302);
    // the page over the panel keeps room for its tabs, its path and its buttons
    expect(clampSize('panel', 900, 420)).toBe(220);
    expect(clampSize('panel', 280, 270)).toBe(90);
    // a window so small that a third of it is under the least size
    expect(clampSize('second', 500, 600)).toBe(240);
  });
});

describe('the height of the panel', () => {
  it('follows the window as a drag does', () => {
    expect(panelHeight({ ...DEFAULT_SIZES, panel: 300 })).toBe('max(90px, min(300px, 70vh, 100vh - 200px - var(--under, 0px)))');
  });
});

describe('the saved sizes', () => {
  it('are read back', () => {
    const s = { side: 320, second: 500, panel: 180, sideOpen: false, secondOpen: false, panelOpen: true };
    expect(readSizes(JSON.stringify(s), null)).toEqual(s);
  });
  it('are taken over from 0.5.1 until there are new ones', () => {
    const old = '{"left":310,"right":420}';
    expect(readSizes(null, old)).toEqual({ ...DEFAULT_SIZES, side: 310, second: 420 });
    expect(readSizes('{"side":200}', old)).toEqual({ ...DEFAULT_SIZES, side: 200 });
  });
  it('are the defaults where they make no sense', () => {
    for (const bad of [null, '', '{', 'null', '[]', '"x"', '{"side":"300","second":-4,"panel":null,"sideOpen":1}']) expect(readSizes(bad, null)).toEqual(DEFAULT_SIZES);
    for (const bad of ['{', 'null', '{"left":5}']) expect(readSizes(null, bad)).toEqual(DEFAULT_SIZES);
    expect(DEFAULT_SIZES).toEqual({ side: 292, second: 400, panel: 280, sideOpen: true, secondOpen: true, panelOpen: false });
  });
});
