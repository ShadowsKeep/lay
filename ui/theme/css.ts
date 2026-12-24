/**
 * The page's colours and sizes as CSS, made from tokens.json while Vite builds. The desktop app reads the
 * same file. The values are those of VS Code's default themes: NOTICE-vscode.txt.
 */
import type tokens from './tokens.json';

export type Tokens = typeof tokens;

const kebab = (name: string): string => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function colours(theme: 'dark' | 'light', values: Record<string, string | null>): string {
  const lines = Object.entries(values).map(([name, value]) => `  --c-${kebab(name)}: ${value ?? 'transparent'};`);
  return `:root[data-theme='${theme}'] {\n  color-scheme: ${theme};\n${lines.join('\n')}\n}\n`;
}

/** `--c-<name>` for each colour, `--font`, `--font-code`, and the sizes. */
export function themeCss(t: Tokens): string {
  const { text, small, title, line, row, panelCorner, controlCorner, gap } = t.size;
  const sizes = { fs: text, 'fs-small': small, 'fs-title': title, lh: line, row, 'corner-panel': panelCorner, corner: controlCorner, gap };
  const shared = [`  --font: ${t.font.text};`, `  --font-code: ${t.font.code};`, ...Object.entries(sizes).map(([name, px]) => `  --${name}: ${px}px;`)];
  return `:root {\n${shared.join('\n')}\n}\n${colours('dark', t.dark)}${colours('light', t.light)}`;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** From 1 to 21, as WCAG 2 defines it. */
export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}
