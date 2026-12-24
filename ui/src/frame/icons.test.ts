import { describe, expect, it } from 'vitest';
import { ICON_NAMES, Icon } from './icons';

describe('the icons', () => {
  it('stay inside their 16 px and are all different', () => {
    const paths = ICON_NAMES.map((name) => (Icon({ name }).props as { children: { props: { d: string } } }).children.props.d);
    expect(new Set(paths).size).toBe(ICON_NAMES.length);
    for (const [i, d] of paths.entries()) {
      // where the pen is at the end of every command, and at the control points of curves
      let [x, y, sx, sy] = [0, 0, 0, 0];
      for (const [, c, rest] of d.matchAll(/([a-z])([^a-z]*)/gi)) {
        const n = (rest.match(/-?(\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
        const rel = c === c.toLowerCase();
        const at = (dx: number, dy: number) => [rel ? x + dx : dx, rel ? y + dy : dy];
        const step = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, a: 7, z: 0 }[c.toLowerCase()]!;
        if (step === 0) [x, y] = [sx, sy];
        else expect(n.length % step, `${ICON_NAMES[i]} ${c}${rest}`).toBe(0);
        for (let k = 0; k < n.length; k += step) {
          const a = n.slice(k, k + step);
          if (c.toLowerCase() === 'h') x = at(a[0], 0)[0];
          else if (c.toLowerCase() === 'v') y = at(0, a[0])[1];
          else [x, y] = at(a[step - 2], a[step - 1]);
          if (c.toLowerCase() === 'm' && k === 0) [sx, sy] = [x, y];
          for (const v of [x, y]) expect(v >= 1 && v <= 15, `${ICON_NAMES[i]}: ${x} ${y}`).toBe(true);
        }
      }
    }
  });
});
