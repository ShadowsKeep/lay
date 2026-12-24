/** Which home the page is in: a browser (also the desktop app's window) or VS Code's own browser tab. Pure (unit tested). */
export type Theme = 'dark' | 'light';

export interface Host {
  /** VS Code draws its own bars, so the page leaves its own out. */
  inEditor: boolean;
  /** The editor's, for this window only. */
  theme?: Theme;
}

/** `?host=vscode&theme=dark`, which lay's extension adds. Anything else is a browser. */
export function readHost(search: string): Host {
  const q = new URLSearchParams(search);
  if (q.get('host') !== 'vscode') return { inEditor: false };
  const theme = q.get('theme');
  return theme === 'dark' || theme === 'light' ? { inEditor: true, theme } : { inEditor: true };
}

/** public/theme.js does the same before the first paint. */
export function pickTheme(saved: string | null, host: { theme?: Theme }, computerDark: boolean): Theme {
  if (host.theme) return host.theme;
  if (saved === 'dark' || saved === 'light') return saved;
  return computerDark ? 'dark' : 'light';
}
