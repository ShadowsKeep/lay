/**
 * lay's own window, for the page in it. The page has no access to the app: it can only ask for one of these, by going
 * to an address that the window catches (`lay:open`). desktop/src-tauri/src/main.rs has the same list.
 */
export const DESKTOP_ACTIONS = ['open', 'open-with', 'recent', 'rescan', 'browser', 'close-folder', 'minimize', 'maximize', 'exit'] as const;
export type DesktopAction = (typeof DESKTOP_ACTIONS)[number];

/**
 * What this browser window saved that lay's own window keeps for its next start, by its name in localStorage. The
 * page of a project has another address than the page without one, and so a storage of its own: the window gives each
 * what the other saved (`?kept=`, read by public/theme.js). desktop/src-tauri/src/main.rs has the same list.
 */
export const KEPT = ['lay.settings', 'lay.sizes', 'lay.commands'] as const;

export function keepAddress(saved: (key: string) => string | null): string {
  const all = Object.fromEntries(KEPT.map((key) => [key, saved(key)] as const).filter(([, text]) => text !== null));
  return `lay:keep?${encodeURIComponent(JSON.stringify(all))}`;
}

const KEEP_MS = 200;
let keeping: ReturnType<typeof setTimeout> | undefined;

/** Something of KEPT was saved. */
export function keepInApp(): void {
  if (!desktop()) return;
  clearTimeout(keeping);
  keeping = setTimeout(() => {
    try {
      location.href = keepAddress((key) => window.localStorage.getItem(key));
    } catch {
      /* no storage: nothing to keep */
    }
  }, KEEP_MS);
}

export interface Desktop {
  /** Folders that were opened before, the last one first. */
  recent: readonly string[];
  maximized: boolean;
  /** The window has no title bar of its own: the page draws the row with its buttons. */
  bare: boolean;
}

declare global {
  interface Window {
    layDesktop?: Partial<Desktop>;
  }
}

/** Undefined in a browser and in VS Code. */
export function desktop(): Desktop | undefined {
  const said = typeof window === 'undefined' ? undefined : window.layDesktop;
  if (!said) return undefined;
  return { recent: Array.isArray(said.recent) ? said.recent.filter((f) => typeof f === 'string') : [], maximized: said.maximized === true, bare: said.bare === true };
}

/** The last part of its path. */
export const folderName = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;

/** The folder that holds it. */
export const within = (folder: string): string => folder.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');

/** The app and lay's server write one folder in two ways: C:\a\b and C:/a/b. Letters count, but not on Windows. */
export function sameFolder(a: string, b: string): boolean {
  const one = (folder: string) => {
    const path = folder.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-z]:/i.test(path) ? path.toLowerCase() : path;
  };
  return one(a) === one(b);
}

/** `at`: which of the folders opened before. */
export function askDesktop(action: DesktopAction, at?: number): void {
  location.href = `lay:${action}${at === undefined ? '' : `/${at}`}`;
}

/** Calls `on` when the window tells the page something new. */
export function onDesktop(on: () => void): () => void {
  window.addEventListener('lay-desktop', on);
  return () => window.removeEventListener('lay-desktop', on);
}
