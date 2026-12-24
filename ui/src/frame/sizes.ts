/** How the window is divided. Pure (unit tested). */

export interface Sizes {
  side: number;
  second: number;
  panel: number;
  sideOpen: boolean;
  secondOpen: boolean;
  panelOpen: boolean;
}

export const DEFAULT_SIZES: Sizes = { side: 292, second: 400, panel: 280, sideOpen: true, secondOpen: true, panelOpen: false };

export const ICON_BAR = 44;
const SIDE_IN_MIDDLE = 240;
/** The least that can still be read. */
const LEAST = { side: 170, second: 240, panel: 90 };

export type Width = 'wide' | 'middle' | 'narrow';

export function widthOf(px: number): Width {
  return px >= 1100 ? 'wide' : px >= 720 ? 'middle' : 'narrow';
}

/** What a drag to `px` gives in a window of that width (for the panel: height, of which it may have most). */
export function clampSize(which: keyof typeof LEAST, px: number, window: number): number {
  return Math.max(LEAST[which], Math.round(Math.min(px, which === 'panel' ? window * 0.7 : window / 3)));
}

/** The columns of the window. `overlay`: the side bar lies over the page and has no column. `icons`: false inside VS Code. */
export function gridOf(w: Width, s: Sizes, second: boolean, icons = true): { columns: string; overlay: boolean } {
  const side = w === 'narrow' || !s.sideOpen ? '' : w === 'middle' ? `${SIDE_IN_MIDDLE}px ` : `min(${s.side}px, 33vw) `;
  return {
    columns: `${icons ? `${ICON_BAR}px ` : ''}${side}minmax(0, 1fr)${second && w === 'wide' ? ` min(${s.second}px, 33vw)` : ''}`,
    overlay: w === 'narrow',
  };
}

function parse(text: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? 'null');
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** `old` is what 0.5.1 saved (`lay.panes`); it counts until something new is saved. */
export function readSizes(saved: string | null, old: string | null): Sizes {
  const now = parse(saved);
  const before = saved === null ? parse(old) : {};
  const size = (which: keyof typeof LEAST, value: unknown) =>
    typeof value === 'number' && value >= LEAST[which] - 10 && value < 10_000 ? value : DEFAULT_SIZES[which];
  const flag = (which: 'sideOpen' | 'secondOpen' | 'panelOpen') => (typeof now[which] === 'boolean' ? now[which] : DEFAULT_SIZES[which]);
  return {
    side: size('side', now.side ?? before.left),
    second: size('second', now.second ?? before.right),
    panel: size('panel', now.panel),
    sideOpen: flag('sideOpen'),
    secondOpen: flag('secondOpen'),
    panelOpen: flag('panelOpen'),
  };
}
