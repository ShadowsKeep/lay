import { describe, expect, it } from 'vitest';
import { contrast, themeCss } from '../theme/css';
import tokens from '../theme/tokens.json';

const themes = [
  ['dark', tokens.dark],
  ['light', tokens.light],
] as const;
type Name = keyof typeof tokens.dark;

/** [texts or marks, what they stand on, the least contrast] */
const PAIRS: Array<[string, string, number]> = [
  ['text strong', 'bar page field hover picked activeIcon mapBox mapPicked currentLine button2', 4.5],
  ['dim', 'bar page field mapBox', 4.5],
  ['link error warn ok', 'bar page', 4.5],
  ['codePlain codeKeyword codeString codeFunction codeComment codeVariable codeConstant', 'page currentLine', 4.5],
  ['lineNumber', 'page', 4.5],
  ['onButton', 'button badge', 4.5],
  ['iconFunction iconData iconEvent iconType', 'bar page hover picked activeIcon mapBox mapPicked', 3],
  ['dim', 'hover picked activeIcon mapPicked', 3],
  ['accent mapLine checkEdge', 'bar page', 3],
];

describe('colours', () => {
  it('has the same names in both themes, each a full colour or none', () => {
    expect(Object.keys(tokens.light)).toEqual(Object.keys(tokens.dark));
    for (const [, theme] of themes) for (const value of Object.values(theme)) if (value !== null) expect(value).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('measures contrast as WCAG 2 does', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrast('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#FFFFFF')).toBeCloseTo(4.478, 3);
  });

  for (const [name, theme] of themes) {
    it(`can be read on the ${name} theme`, () => {
      const bad: string[] = [];
      for (const [marks, grounds, least] of PAIRS)
        for (const mark of marks.split(' ') as Name[])
          for (const ground of grounds.split(' ') as Name[]) {
            // a clear button shows what is behind it
            const on = theme[ground] ?? theme.page;
            const got = contrast(theme[mark] as string, on as string);
            if (got < least) bad.push(`${mark} on ${ground}: ${got.toFixed(2)}, needs ${least}`);
          }
      expect(bad).toEqual([]);
    });
  }

  it('writes one variable for each name and theme', () => {
    const css = themeCss(tokens);
    const [dark, light] = [css.indexOf("[data-theme='dark']"), css.indexOf("[data-theme='light']")];
    expect(dark).toBeGreaterThan(-1);
    expect(light).toBeGreaterThan(dark);
    expect(css.slice(dark, light)).toContain('--c-accent: #3994BC;');
    expect(css.slice(light)).toContain('--c-accent: #0069CC;');
    expect(css.slice(dark, light)).toContain('--c-button2: transparent;');
    expect(css.slice(dark, light)).toContain('--c-map-box: #202122;');
    expect(css).toContain('--font: ');
    expect(css).toContain('--font-code: ');
    expect(css).toContain('--row: 22px;');
  });
});
