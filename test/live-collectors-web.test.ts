/** lay-map/web against stand-in browser and React Native globals: fetch, XHR, history, sending. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnvelope, sanitizeObservation } from '../src/live/normalize.js';
import type { IngestEnvelope, WireObservation } from '../src/live/types.js';
// @ts-ignore -- plain JavaScript with its own .d.ts
import { installLay, recordNavigation } from '../packages/lay-map/runtime/web.mjs';

interface Posted {
  url: string;
  init: any;
  envelope: IngestEnvelope;
}
type Reply = { status: number } | 'network-error';

class FakeXhr extends EventTarget {
  static script: (xhr: FakeXhr) => void = (xhr) => xhr.respond(200);
  readyState = 0;
  status = 0;
  method = '';
  url = '';
  sent = false;
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
    this.readyState = 1;
    this.status = 0;
  }
  send(): void {
    this.sent = true;
    setTimeout(() => FakeXhr.script(this), 1);
  }
  private emit(...types: string[]): void {
    for (const type of types) this.dispatchEvent(new Event(type));
  }
  respond(status: number): void {
    this.status = status;
    this.readyState = 2;
    this.emit('readystatechange');
    this.readyState = 4;
    this.emit('readystatechange', 'load', 'loadend');
  }
  fail(type: 'error' | 'abort' | 'timeout'): void {
    this.status = 0;
    this.readyState = 4;
    this.emit('readystatechange', type, 'loadend');
  }
}

interface World {
  posted: Posted[];
  calls: string[];
  collector: Reply;
  events(): WireObservation[];
  target: EventTarget;
  documentTarget: EventTarget & { visibilityState: string };
  location: { protocol: string; host: string; pathname: string };
}

const originalXhrOpen = FakeXhr.prototype.open;
const originalXhrSend = FakeXhr.prototype.send;
let uninstall: (() => void) | undefined;

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeXhr.script = (xhr) => xhr.respond(200);
});

/** `answer` decides what an application request gets; collector requests are recorded. */
function world(options: { native?: boolean; answer?: (url: string) => Reply; fetch?: typeof fetch } = {}): World {
  const posted: Posted[] = [];
  const calls: string[] = [];
  const location = { protocol: 'http:', host: 'localhost:3000', pathname: '/' };
  const target = new EventTarget();
  const documentTarget = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const state: World = {
    posted,
    calls,
    collector: { status: 200 },
    events: () => posted.flatMap((p) => p.envelope.events),
    target,
    documentTarget,
    location,
  };
  const fakeFetch = async (input: any, init?: any): Promise<any> => {
    const url = typeof input === 'string' ? input : String(input.url ?? input);
    if (url.includes('/ingest')) {
      posted.push({ url, init, envelope: JSON.parse(init.body) });
      if (state.collector === 'network-error') throw new TypeError('fetch failed');
      return { ok: state.collector.status < 300, status: state.collector.status };
    }
    calls.push(url);
    const reply = options.answer?.(url) ?? { status: 200 };
    if (reply === 'network-error') throw new TypeError('fetch failed');
    return { ok: reply.status < 400, status: reply.status, url };
  };
  vi.stubGlobal('fetch', options.fetch ?? fakeFetch);
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
  vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
  if (options.native) {
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    vi.stubGlobal('window', globalThis);
  } else {
    const move = (_state: unknown, _title: string, url?: string): void => {
      if (url) location.pathname = url.split(/[?#]/)[0]!;
    };
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', documentTarget);
    vi.stubGlobal('location', location);
    vi.stubGlobal('history', { pushState: move, replaceState: move });
  }
  return state;
}

const install = (options: Record<string, unknown> = {}): void => {
  uninstall = installLay({ service: 'shop-web', flushMs: 5, ...options });
};
const requests = (w: World): WireObservation[] => w.events().filter((e) => e.kind === 'http-out');
const settled = async (w: World, n: number): Promise<WireObservation[]> => {
  await expect.poll(() => requests(w).length, { timeout: 5000 }).toBeGreaterThanOrEqual(n);
  await new Promise((resolve) => setTimeout(resolve, 30));
  return requests(w);
};
const brief = (e: WireObservation): unknown[] => [e.method, e.host, e.port, e.path, e.status, e.ok, e.error];

describe('web client: fetch', () => {
  it('records method, destination, normalized path and status', async () => {
    const w = world({
      answer: (url) => (url.includes('down') ? 'network-error' : url.includes('nope') ? { status: 404 } : { status: 201 }),
    });
    install();
    const answered = await fetch('/api/orders/12345?coupon=SECRET', { method: 'post', headers: { authorization: 'Bearer SECRET' }, body: 'SECRET' });
    expect(answered.status).toBe(201);
    await fetch('https://user:SECRET@api.example.com/users/john-smith');
    await fetch({ url: 'http://localhost:4000/nope', method: 'DELETE' } as never);
    await expect(fetch('http://down.example.com/x')).rejects.toThrow('fetch failed');
    await fetch('data:text/plain,SECRET');
    await fetch('items');

    const events = await settled(w, 5);
    expect(events.map(brief)).toEqual([
      ['POST', 'localhost', 3000, '/api/orders/:id', 201, true, undefined],
      ['GET', 'api.example.com', 443, '/users/:id', 201, true, undefined],
      ['DELETE', 'localhost', 4000, '/nope', 404, false, undefined],
      ['GET', 'down.example.com', 80, '/x', undefined, false, 'NetworkError'],
      ['GET', 'localhost', 3000, '/items', 201, true, undefined],
    ]);
    expect(events[0]).toMatchObject({ source: { collector: 'web', service: 'shop-web', runtime: 'browser' }, scheme: 'http', count: 1 });
    expect(w.posted.map((p) => p.init.body).join()).not.toMatch(/SECRET|12345|john|\?/);
  });

  it('keeps an abort an abort', async () => {
    const w = world({
      fetch: (async (input: any, init?: any) => {
        if (String(input).includes('/ingest')) {
          w.posted.push({ url: String(input), init, envelope: JSON.parse(init.body) });
          return { ok: true, status: 200 };
        }
        throw Object.assign(new Error('stop'), { name: 'AbortError' });
      }) as typeof fetch,
    });
    install();
    await expect(fetch('/slow')).rejects.toThrow('stop');
    expect((await settled(w, 1))[0]).toMatchObject({ ok: false, error: 'AbortError' });
  });

  it('skips the collector, dev-server noise and ignored prefixes, on segment boundaries', async () => {
    const w = world();
    install({ ignore: ['/internal'] });
    for (const url of [
      'http://127.0.0.1:4777/api/live/overlay',
      'http://127.0.0.1:4777/anything',
      '/__lay/ingest-client',
      '/@vite/client',
      '/_next/static/chunk.js',
      '/node_modules/.vite/deps/a.js',
      '/@react-refresh',
      '/favicon.ico',
      '/internal/ping',
      '/api/liveness',
      '/internals',
    ]) {
      if (url.includes('ingest')) continue;
      await fetch(url);
    }
    expect((await settled(w, 2)).map((e) => e.path)).toEqual(['/api/liveness', '/internals']);
  });
});

describe('web client: XMLHttpRequest', () => {
  const call = (method: string, url: string): void => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.send();
  };

  it('records responses and each way of failing, once per request', async () => {
    const w = world();
    FakeXhr.script = (xhr) => {
      if (xhr.url === '/ok') xhr.respond(200);
      else if (xhr.url === '/bad') xhr.respond(500);
      else xhr.fail(xhr.url.slice(1) as 'error');
    };
    install();
    for (const url of ['/ok', '/bad', '/error', '/abort', '/timeout']) call('GET', url);
    const events = await settled(w, 5);
    expect(events.map((e) => [e.path, e.status, e.ok, e.error])).toEqual([
      ['/ok', 200, true, undefined],
      ['/bad', 500, false, undefined],
      ['/error', undefined, false, 'NetworkError'],
      ['/abort', undefined, false, 'AbortError'],
      ['/timeout', undefined, false, 'TimeoutError'],
    ]);
  });

  it('records a reused request object once per send', async () => {
    const w = world();
    install();
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/a');
    xhr.send();
    await settled(w, 1);
    xhr.open('PUT', '/b');
    xhr.send();
    expect((await settled(w, 2)).map((e) => `${e.method} ${e.path}`)).toEqual(['GET /a', 'PUT /b']);
  });

  it('counts a fetch implemented on XHR (React Native) once', async () => {
    const w = world({ native: true });
    // Like whatwg-fetch: the XHR is opened and sent inside the promise executor, the collector's too.
    vi.stubGlobal('fetch', (input: string, init?: any) => {
      return new Promise((resolve) => {
        const xhr = new XMLHttpRequest() as unknown as FakeXhr;
        xhr.addEventListener('loadend', () => resolve({ ok: true, status: xhr.status }));
        xhr.open(init?.method ?? 'GET', input);
        if (input.includes('/ingest')) w.posted.push({ url: input, init, envelope: JSON.parse(init.body) });
        xhr.send();
      });
    });
    install({ runtime: 'mobile' });
    await fetch('http://10.0.2.2:3000/rest/people');
    call('GET', 'https://api.example.com/direct');
    for (const metro of ['http://localhost:8081/symbolicate', 'http://10.0.2.2:8081/index.bundle?platform=android', 'http://localhost:8081/logs']) await fetch(metro);
    const events = await settled(w, 2);
    expect(events.map((e) => `${e.host}${e.path}`).sort()).toEqual(['10.0.2.2/rest/people', 'api.example.com/direct']);
    expect(events[0]!.source.runtime).toBe('mobile');
  });
});

describe('web client: navigation', () => {
  const screens = (w: World): unknown[] => w.events().filter((e) => e.kind === 'navigation').map((e) => [e.route ?? e.path, e.attrs?.from]);

  it('follows history, with ids replaced and repeats skipped', async () => {
    const w = world();
    install();
    history.pushState({}, '', '/orders/12345?tab=SECRET');
    history.pushState({}, '', '/orders/67890');
    history.replaceState({}, '', '/users/john-smith');
    w.location.pathname = '/';
    w.target.dispatchEvent(new Event('popstate'));
    await expect.poll(() => screens(w).length).toBe(4);
    expect(screens(w)).toEqual([
      ['/', undefined],
      ['/orders/:id', '/'],
      ['/users/:id', '/orders/:id'],
      ['/', '/users/:id'],
    ]);
    expect(w.posted.at(-1)!.envelope.reporter!.sees).toEqual(['http-out', 'navigation']);
  });

  it('prefers the templates a router reports', async () => {
    const w = world({ native: true });
    install({ runtime: 'mobile' });
    recordNavigation('/(tabs)/orders');
    recordNavigation('/(tabs)/orders');
    recordNavigation('/orders/[id]');
    recordNavigation('/orders/8f14e45f-ceea-467e-bd5d-2bfc9b0a1a11');
    recordNavigation('/has spaces and jane@x.com');
    await expect.poll(() => screens(w).length).toBe(3);
    expect(screens(w)).toEqual([
      ['/orders', undefined],
      ['/orders/[id]', '/orders'],
      ['/orders/:id', '/orders/[id]'],
    ]);
  });

  it('can be switched off', async () => {
    const w = world();
    install({ captureNavigation: false });
    history.pushState({}, '', '/a');
    await fetch('/b');
    await settled(w, 1);
    expect(screens(w)).toEqual([]);
    expect(w.posted[0]!.envelope.reporter!.sees).toEqual(['http-out']);
  });
});

describe('web client: sending', () => {
  it('posts envelopes the collector accepts, to the given url with the token', async () => {
    const w = world();
    install({ url: 'http://192.168.0.5:4778/', token: 'tok' });
    await fetch('https://api.example.com/rest/people/42');
    await settled(w, 1);
    for (const post of w.posted) {
      expect(post.url).toBe('http://192.168.0.5:4778/api/live/ingest');
      expect(post.init).toMatchObject({ method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json', 'x-lay-token': 'tok' } });
      const parsed = parseEnvelope(post.envelope);
      expect(parsed.ok).toBe(true);
      expect(post.envelope.reporter).toMatchObject({ collector: 'web', service: 'shop-web', completeness: 'exact', intervalMs: 60000 });
      expect(post.envelope.reporter!.startedAt).toBeTruthy();
    }
    const now = new Date().toISOString();
    for (const event of w.events()) {
      const sanitized = sanitizeObservation(event, { now });
      expect(sanitized.ok).toBe(true);
      if (sanitized.ok) expect([sanitized.value.path, sanitized.value.host]).toEqual([event.path, event.host]);
    }
  });

  it('uses a url ending in /ingest as it is (the Vite proxy), and never records it', async () => {
    const w = world();
    install({ url: '/__lay/ingest' });
    await fetch('/api/x');
    await settled(w, 1);
    expect(w.posted[0]!.url).toBe('/__lay/ingest');
    expect(w.events().map((e) => e.path).filter(Boolean)).toEqual(['/', '/api/x']);
  });

  it('announces itself and then beats once a minute', async () => {
    vi.useFakeTimers();
    const w = world();
    install({ flushMs: 1000, captureNavigation: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(w.posted).toHaveLength(1);
    expect(w.posted[0]!.envelope.events).toEqual([]);
    await vi.advanceTimersByTimeAsync(58_000);
    expect(w.posted).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(w.posted).toHaveLength(2);
  });

  it('retries a lost batch under the same id and gives up on a refused one', async () => {
    vi.useFakeTimers();
    const w = world();
    install({ flushMs: 1000, captureNavigation: false });
    await vi.advanceTimersByTimeAsync(10);
    w.collector = 'network-error';
    await fetch('/a');
    await vi.advanceTimersByTimeAsync(1100);
    w.collector = { status: 200 };
    await vi.advanceTimersByTimeAsync(5000);
    const sends = w.posted.filter((p) => p.envelope.events.length);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.envelope.batchId).toBe(sends[0]!.envelope.batchId);

    w.posted.length = 0;
    w.collector = { status: 401 };
    await fetch('/b');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(w.posted).toHaveLength(1);
  });

  it('bounds the queue and says so', async () => {
    vi.useFakeTimers();
    const w = world();
    w.collector = 'network-error';
    install({ flushMs: 1000, captureNavigation: false });
    await vi.advanceTimersByTimeAsync(10);
    for (let i = 0; i < 1500; i++) await fetch(`/n/${i % 3}`);
    w.collector = { status: 200 };
    w.posted.length = 0;
    await vi.advanceTimersByTimeAsync(120_000);
    const sent = w.posted.filter((p) => p.envelope.events.length);
    const count = sent.reduce((n, p) => n + p.envelope.events.length, 0);
    const dropped = sent.reduce((n, p) => n + (p.envelope.dropped ?? 0), 0);
    expect(count + dropped).toBe(1500);
    expect(count).toBeLessThanOrEqual(1200);
    expect(sent.some((p) => p.envelope.reporter!.completeness === 'lower-bound')).toBe(true);
    for (const post of sent) expect(post.envelope.events.length).toBeLessThanOrEqual(200);
  });

  it('hands what is left to the browser when the page goes away', async () => {
    const w = world();
    install({ flushMs: 100_000, captureNavigation: false });
    await fetch('/last');
    w.posted.length = 0;
    w.documentTarget.visibilityState = 'hidden';
    w.documentTarget.dispatchEvent(new Event('visibilitychange'));
    expect(w.posted.map((p) => [p.init.keepalive, p.envelope.events.map((e) => e.path)])).toEqual([[true, ['/last']]]);
  });
});

describe('web client: install and uninstall', () => {
  it('restores what it patched and never stacks on reinstall', async () => {
    const w = world();
    const plainFetch = globalThis.fetch;
    const plainPush = history.pushState;
    install();
    install();
    await fetch('/once');
    expect((await settled(w, 1)).map((e) => e.path)).toEqual(['/once']);
    expect(new Set(w.posted.map((p) => p.envelope.reporter!.instance)).size).toBeLessThanOrEqual(2);
    uninstall!();
    expect(globalThis.fetch).toBe(plainFetch);
    expect(history.pushState).toBe(plainPush);
    expect(FakeXhr.prototype.open).toBe(originalXhrOpen);
    expect(FakeXhr.prototype.send).toBe(originalXhrSend);
    recordNavigation('/after');
  });

  it('does nothing during server rendering or without a service', () => {
    const plainFetch = globalThis.fetch;
    installLay({ service: 'ssr' })();
    expect(globalThis.fetch).toBe(plainFetch);
    world();
    const stubbed = globalThis.fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installLay({} as never)();
    expect(globalThis.fetch).toBe(stubbed);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    recordNavigation('/nothing-installed');
  });
});
