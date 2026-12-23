/** The map's address, and which browser shows it. */

/** VS Code's integrated browser. Not a published command, so it is looked for before it is used. */
export const BROWSER_COMMAND = 'workbench.action.browser.open';

/** As `encodePart` in ui/src/hash.ts: `:`, `/` and `@` stay readable. */
const encode = (part: string): string => encodeURIComponent(part).replace(/%3A/gi, ':').replace(/%2F/gi, '/').replace(/%40/gi, '@');

/** The page's hash with `file` selected and `folders` open; '' without a file. */
export function mapHash(file?: string, folders: string[] = []): string {
  if (!file) return '';
  const open = folders.length ? `&x=${folders.map(encode).join(',')}` : '';
  return `tab=map&sel=${encode(`file:${file}`)}${open}`;
}

export interface MapHost {
  /** asExternalUri of the server's address. */
  external(url: string): Promise<string>;
  commands(): Promise<string[]>;
  /** Runs BROWSER_COMMAND; `reuse` is the filter of the tabs it may navigate instead of opening one. */
  browser(url: string, reuse: string): Promise<void>;
  /** The normal browser. */
  system(url: string): Promise<void>;
}

export async function openMap(localUrl: string, hash: string, host: MapHost): Promise<void> {
  const base = `${(await host.external(localUrl)).replace(/\/+$/, '')}/`;
  const url = hash ? `${base}#${hash}` : base;
  if ((await host.commands()).includes(BROWSER_COMMAND)) {
    try {
      return await host.browser(url, `${base}**`);
    } catch {
      // the normal browser can still show it
    }
  }
  await host.system(url);
}
