import type { Plugin } from 'vite';

export interface LayViteOptions {
  /** Who is reporting; map it to a node with lay.config.json live.services. */
  service: string;
  /** The collector, default LAY_URL or "http://127.0.0.1:4777". Used by the dev server, not the page. */
  url?: string;
  /** Added by the dev server when it forwards, default LAY_TOKEN. Never sent to the page. */
  token?: string;
  /** History changes count as navigation. Default true. */
  captureNavigation?: boolean;
  /** How often the page sends what it queued. Default 1000. */
  flushMs?: number;
  /** Extra path prefixes to skip. */
  ignore?: string[];
}

/** A dev-server-only plugin (apply: "serve") for Vite and Astro. Builds are not touched. */
export declare function layVite(options: LayViteOptions): Plugin;
export default layVite;
