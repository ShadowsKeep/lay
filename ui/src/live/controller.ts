/**
 * The live data loop without Preact: polling plus the SSE stream with reconnect/backoff, window and pause
 * state. Timers, clock, fetch and EventSource are injected so it is tested without a DOM.
 */
import type { LiveOverlay, LiveSourcesResponse, LiveTestReport, Observation, WindowPreset } from '../../../src/live/types';
import { DEFAULT_WINDOW, LIVE_STREAM_URL, LiveApiError, observations, type LiveApi } from './api';
import { mergeRecent, nextBackoff } from './stream';

export type LiveStatus = 'off' | 'connecting' | 'live' | 'polling' | 'reconnecting' | 'paused' | 'unavailable';

export interface LiveState {
  window: WindowPreset;
  paused: boolean;
  status: LiveStatus;
  /** Of the selected window. After another one was chosen, what is there stays until the answer comes. */
  overlay?: LiveOverlay;
  report?: LiveTestReport;
  /** Newest first, at most RECENT_LIMIT. */
  recent: Observation[];
  sources?: LiveSourcesResponse;
  error?: string;
  loading: boolean;
  /** Epoch ms, advanced regularly so "3m ago" labels age. */
  now: number;
}

export interface EventSourceLike {
  readonly readyState: number;
  onopen: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  addEventListener(type: string, listener: (ev: { data: string }) => void): void;
  close(): void;
}

export interface LiveControllerDeps {
  api: LiveApi;
  /** Omit when EventSource does not exist: the controller then only polls. */
  eventSource?: (url: string) => EventSourceLike;
  initialWindow?: WindowPreset;
  streamUrl?: string;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

export interface LiveController {
  get(): LiveState;
  subscribe(listener: (state: LiveState) => void): () => void;
  start(): void;
  stop(): void;
  setWindow(window: WindowPreset): void;
  setPaused(paused: boolean): void;
  refresh(): void;
}

export const POLL_MS = 15_000;
export const POLL_FALLBACK_MS = 5_000;
export const POLL_UNAVAILABLE_MS = 30_000;
/** Stream "live" events refetch the overlay at most this often. */
export const REFETCH_MIN_MS = 2_000;
export const TICK_MS = 15_000;

const CLOSED = 2;

export function createLiveController(deps: LiveControllerDeps): LiveController {
  const clock = deps.now ?? (() => Date.now());
  const later = deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const api = deps.api;

  let state: LiveState = {
    window: deps.initialWindow ?? DEFAULT_WINDOW,
    paused: false,
    status: 'off',
    recent: [],
    loading: false,
    now: clock(),
  };
  const listeners = new Set<(s: LiveState) => void>();
  const set = (patch: Partial<LiveState>) => {
    state = { ...state, ...patch };
    for (const l of listeners) l(state);
  };

  let started = false;
  let source: EventSourceLike | undefined;
  let open = false;
  let everOpened = false;
  let backoff = 0;
  let seq = 0;
  let inFlight: AbortController | undefined;
  let lastFetch = -Infinity;
  /** The window of the overlay. */
  let shown: WindowPreset | undefined;
  const timers: { poll?: unknown; reconnect?: unknown; refetch?: unknown; tick?: unknown } = {};
  const clear = (name: keyof typeof timers) => {
    if (timers[name] !== undefined) cancel(timers[name]);
    timers[name] = undefined;
  };
  const schedule = (name: keyof typeof timers, ms: number, fn: () => void) => {
    clear(name);
    timers[name] = later(() => {
      timers[name] = undefined;
      fn();
    }, ms);
  };

  const abort = () => {
    seq++;
    inFlight?.abort();
    inFlight = undefined;
  };

  async function fetchAll(): Promise<void> {
    if (inFlight) return;
    const my = ++seq;
    const ac = new AbortController();
    inFlight = ac;
    lastFetch = clock();
    const window = state.window;
    set({ loading: true });
    const [overlay, recent, sources, report] = await Promise.allSettled([
      api.overlay(window, ac.signal),
      api.recent(200, ac.signal),
      api.sources(ac.signal),
      api.test(window, ac.signal),
    ]);
    if (my !== seq) return;
    inFlight = undefined;
    const patch: Partial<LiveState> = { loading: false, now: clock() };
    if (recent.status === 'fulfilled') patch.recent = mergeRecent(state.recent, recent.value.events);
    if (sources.status === 'fulfilled') patch.sources = sources.value;
    if (report.status === 'fulfilled') patch.report = report.value;
    if (overlay.status === 'fulfilled') {
      patch.overlay = overlay.value;
      shown = window;
      patch.error = undefined;
      const wasUnavailable = state.status === 'unavailable';
      if (wasUnavailable) patch.status = 'connecting';
      set(patch);
      if (wasUnavailable && started && !state.paused) {
        connect();
        poll();
      }
      return;
    }
    const e = overlay.reason;
    if (e instanceof LiveApiError && e.status === 404) {
      // The routes are not mounted: stop the stream and look again rarely.
      disconnect();
      clear('reconnect');
      patch.status = state.paused ? 'paused' : 'unavailable';
      patch.error = 'this lay server does not serve live traffic (run "lay live")';
      set(patch);
      if (started && !state.paused) poll();
      return;
    }
    patch.error = e instanceof Error ? e.message : String(e);
    if (shown !== window) Object.assign(patch, { overlay: undefined, report: undefined });
    set(patch);
  }

  function pollDelay(): number {
    if (state.status === 'unavailable') return POLL_UNAVAILABLE_MS;
    return open ? POLL_MS : POLL_FALLBACK_MS;
  }
  function poll(): void {
    schedule('poll', pollDelay(), () => {
      void fetchAll();
      poll();
    });
  }
  function tick(): void {
    schedule('tick', TICK_MS, () => {
      set({ now: clock() });
      tick();
    });
  }

  function parse(data: string): Record<string, unknown> | undefined {
    try {
      const v: unknown = JSON.parse(data);
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  function refetchSoon(): void {
    if (timers.refetch !== undefined) return;
    const wait = Math.max(0, lastFetch + REFETCH_MIN_MS - clock());
    const run = () => {
      // Still busy with the previous request: try again so the newest revision is not lost.
      if (inFlight) schedule('refetch', REFETCH_MIN_MS, run);
      else void fetchAll();
    };
    schedule('refetch', wait, run);
  }

  function disconnect(): void {
    open = false;
    const s = source;
    source = undefined;
    if (s) {
      s.onopen = null;
      s.onerror = null;
      s.close();
    }
  }

  function reconnectLater(): void {
    backoff = nextBackoff(backoff);
    schedule('reconnect', backoff, connect);
  }

  function connect(): void {
    if (!started || state.paused) return;
    disconnect();
    clear('reconnect');
    if (!deps.eventSource) {
      set({ status: 'polling' });
      return;
    }
    let s: EventSourceLike;
    try {
      s = deps.eventSource(deps.streamUrl ?? LIVE_STREAM_URL);
    } catch {
      set({ status: 'reconnecting' });
      reconnectLater();
      return;
    }
    source = s;
    s.addEventListener('live', (ev) => {
      if (s !== source) return;
      const revision = parse(ev.data)?.revision;
      if (typeof revision === 'number' && revision !== state.overlay?.revision) refetchSoon();
    });
    s.addEventListener('recent', (ev) => {
      if (s !== source) return;
      const recent = mergeRecent(state.recent, observations(parse(ev.data)?.events));
      if (recent !== state.recent) set({ recent });
    });
    s.onopen = () => {
      if (s !== source) return;
      open = true;
      backoff = 0;
      set({ status: 'live' });
      // Events were missed while disconnected: reload everything.
      if (everOpened) void fetchAll();
      everOpened = true;
      poll();
    };
    s.onerror = () => {
      if (s !== source) return;
      const gaveUp = s.readyState === CLOSED;
      // a browser says this at each new try: only the first one makes the next look come sooner
      if (open || timers.poll === undefined) {
        open = false;
        poll();
      }
      set({ status: 'reconnecting' });
      // While CONNECTING the browser retries by itself; after CLOSED (non-200) we have to.
      if (gaveUp) {
        disconnect();
        reconnectLater();
      }
    };
  }

  function halt(): void {
    abort();
    disconnect();
    clear('poll');
    clear('reconnect');
    clear('refetch');
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (started) return;
      started = true;
      tick();
      if (state.paused) {
        set({ status: 'paused', now: clock() });
        if (!state.overlay) void fetchAll();
        return;
      }
      set({ status: 'connecting', now: clock() });
      connect();
      void fetchAll();
      poll();
    },
    stop() {
      if (!started) return;
      started = false;
      halt();
      clear('tick');
      set({ status: 'off', loading: false });
    },
    setWindow(window) {
      if (window === state.window) return;
      abort();
      set({ window, error: undefined, loading: started });
      // Also while paused: the user asked for this window.
      if (started) void fetchAll();
    },
    setPaused(paused) {
      if (paused === state.paused) return;
      set({ paused });
      if (!started) return;
      if (paused) {
        halt();
        set({ status: 'paused', loading: false });
      } else {
        set({ status: 'connecting', now: clock() });
        connect();
        void fetchAll();
        poll();
      }
    },
    refresh() {
      if (!started) return;
      abort();
      void fetchAll();
    },
  };
}
