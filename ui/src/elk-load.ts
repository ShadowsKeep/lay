/**
 * elkjs is not part of this bundle: lay's server hands it to the page from the installed package, so lay
 * ships no copy of it. Each of its builds is a plain script that leaves a constructor on window.ELK.
 */
export const ELK_PATH = '/vendor/elkjs/';

export type ElkFile = 'elk-api.js' | 'elk-worker.min.js' | 'elk.bundled.js';

interface ScriptElement {
  src: string;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  remove(): void;
}

/** The parts of `document` the loader uses, so that a test can stand in for the page. */
export interface ScriptHost {
  createElement(tag: 'script'): ScriptElement;
  head: { appendChild(node: ScriptElement): unknown };
}

const loaded = new Map<ElkFile, Promise<unknown>>();

export function loadElk<T>(file: ElkFile, host: ScriptHost = document as unknown as ScriptHost): Promise<T> {
  let found = loaded.get(file);
  if (!found) {
    found = new Promise((resolve, reject) => {
      const script = host.createElement('script');
      const fail = () => {
        // a failed load must not poison later attempts
        loaded.delete(file);
        script.remove();
        reject(new Error(`could not load ${file} from lay`));
      };
      script.src = ELK_PATH + file;
      // read at once: the other build sets the same global
      script.onload = () => {
        const set = (globalThis as { ELK?: unknown }).ELK;
        if (typeof set === 'function') resolve(set);
        else fail();
      };
      script.onerror = fail;
      host.head.appendChild(script);
    });
    loaded.set(file, found);
  }
  return found as Promise<T>;
}
