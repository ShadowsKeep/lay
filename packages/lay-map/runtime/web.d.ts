/**
 * Development-only runtime client for browsers and React Native: records which HTTP requests and screen
 * changes an app makes, for lay's live view. Load it behind `import.meta.env.DEV`, `__DEV__` or
 * `process.env.NODE_ENV !== 'production'` with a dynamic import or require, never a static import.
 */
export interface LayWebOptions {
  /** The collector, default "http://127.0.0.1:4777". A URL ending in "/ingest" is used as it is. */
  url?: string;
  /** Who is reporting; map it to a node with lay.config.json live.services. */
  service: string;
  /** Needed when the collector requires one (anything but loopback). */
  token?: string;
  /** Default: "mobile" in React Native, else "browser". */
  runtime?: 'browser' | 'mobile';
  /** Browser only: history changes count as navigation. Default true. */
  captureNavigation?: boolean;
  /** How often queued events are sent. Default 1000. */
  flushMs?: number;
  /** Extra path prefixes to skip. */
  ignore?: string[];
}

/** Start recording; the returned function stops it. Does nothing during server rendering. */
export declare function installLay(options: LayWebOptions): () => void;

/** A screen change as a route template such as "/orders/[id]"; ids in it are replaced. */
export declare function recordNavigation(route: string): void;

/** The path normalization applied before anything is sent. */
export declare function normalizePath(raw: string, options?: { host?: string; keepSegments?: string[]; capabilityHosts?: Record<string, number> }): string;

/** The same for a route template: parameters are kept. */
export declare function normalizeRoute(template: string): string | undefined;
