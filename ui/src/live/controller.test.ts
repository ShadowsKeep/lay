import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveOverlay, WindowPreset } from '../../../src/live/types';
import { LiveApiError, createLiveApi, type LiveApi } from './api';
import { POLL_FALLBACK_MS, POLL_MS, POLL_UNAVAILABLE_MS, createLiveController, type EventSourceLike } from './controller';
import { NOW, NOW_ISO, observation, overlay, report } from './fixtures';

class FakeSource implements EventSourceLike {
  readyState = 0;
  onopen: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  closed = false;
  private listeners = new Map<string, (ev: { data: string }) => void>();
  addEventListener(type: string, listener: (ev: { data: string }) => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  fail(state: 0 | 2) {
    this.readyState = state;
    this.onerror?.();
  }
  emit(type: string, data: unknown) {
    this.listeners.get(type)?.({ data: JSON.stringify(data) });
  }
}

interface Calls {
  overlay: WindowPreset[];
  revision: number;
  fail?: LiveApiError;
}

function setup(options: { eventSource?: boolean } = {}) {
  const calls: Calls = { overlay: [], revision: 1 };
  const api: LiveApi = {
    async overlay(window) {
      calls.overlay.push(window);
      if (calls.fail) throw calls.fail;
      return overlay({ revision: calls.revision, window: { from: NOW_ISO, to: NOW_ISO, label: window } });
    },
    async recent() {
      return { events: [], total: 0 };
    },
    async sources() {
      return { listener: { url: 'http://127.0.0.1:4777', ingestOnly: false }, tokenRequired: false, sources: [], reporters: [] };
    },
    async where() {
      return {};
    },
    async test() {
      return report([]);
    },
  };
  const sources: FakeSource[] = [];
  const controller = createLiveController({
    api,
    eventSource:
      options.eventSource === false
        ? undefined
        : () => {
            const s = new FakeSource();
            sources.push(s);
            return s;
          },
  });
  return { calls, controller, sources };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('live controller', () => {
  it('loads on start, goes live when the stream opens and polls while it stays open', async () => {
    const { calls, controller, sources } = setup();
    controller.start();
    expect(controller.get().status).toBe('connecting');
    await advance(0);
    expect(controller.get().overlay?.window.label).toBe('1h');
    sources[0]!.open();
    expect(controller.get().status).toBe('live');
    const n = calls.overlay.length;
    await advance(POLL_MS);
    expect(calls.overlay.length).toBe(n + 1);
    controller.stop();
    expect(controller.get().status).toBe('off');
    expect(sources[0]!.closed).toBe(true);
    await advance(10 * POLL_MS);
    expect(calls.overlay.length).toBe(n + 1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refetches on a "live" event with a new revision, throttled, and appends "recent" events', async () => {
    const { calls, controller, sources } = setup();
    controller.start();
    await advance(0);
    sources[0]!.open();
    const n = calls.overlay.length;
    sources[0]!.emit('live', { revision: 1 }); // the revision we already have
    await advance(2500);
    expect(calls.overlay.length).toBe(n);
    calls.revision = 2;
    for (let i = 0; i < 20; i++) sources[0]!.emit('live', { revision: 2 });
    await advance(100);
    expect(calls.overlay.length).toBe(n + 1);
    expect(controller.get().overlay?.revision).toBe(2);
    calls.revision = 3;
    sources[0]!.emit('live', { revision: 3 });
    await advance(1000);
    expect(calls.overlay.length).toBe(n + 1); // still inside the throttle
    await advance(1100);
    expect(calls.overlay.length).toBe(n + 2);
    sources[0]!.emit('recent', { events: [observation(), 'junk', { nope: true }] });
    expect(controller.get().recent).toHaveLength(1);
    sources[0]!.emit('recent', 'not an object');
    controller.stop();
  });

  it('reconnects with growing delays after the browser gives up, and reloads on reopen', async () => {
    const { calls, controller, sources } = setup();
    controller.start();
    await advance(0);
    sources[0]!.open();
    sources[0]!.fail(0); // the browser retries by itself
    expect(controller.get().status).toBe('reconnecting');
    expect(sources).toHaveLength(1);
    expect(sources[0]!.closed).toBe(false);
    sources[0]!.fail(2);
    expect(sources[0]!.closed).toBe(true);
    await advance(999);
    expect(sources).toHaveLength(1);
    await advance(1);
    expect(sources).toHaveLength(2);
    sources[1]!.fail(2);
    await advance(1000);
    expect(sources).toHaveLength(2);
    await advance(800);
    expect(sources).toHaveLength(3);
    const n = calls.overlay.length;
    sources[2]!.open();
    await advance(0);
    expect(controller.get().status).toBe('live');
    expect(calls.overlay.length).toBe(n + 1);
    controller.stop();
  });

  it('polls although the browser fails to get the stream again and again', async () => {
    const { calls, controller, sources } = setup();
    controller.start();
    await advance(0);
    sources[0]!.open();
    const n = calls.overlay.length;
    for (let i = 0; i < 6; i++) {
      sources[0]!.fail(0);
      await advance(3000);
    }
    expect(calls.overlay.length - n).toBe(Math.floor((6 * 3000) / POLL_FALLBACK_MS));
    controller.stop();
  });

  it('shows nothing of the window before when the new one cannot be read', async () => {
    const { calls, controller } = setup();
    controller.start();
    await advance(0);
    calls.fail = new LiveApiError(500, 'broken');
    controller.setWindow('24h');
    expect(controller.get().overlay).toBeDefined();
    await advance(0);
    expect(controller.get()).toMatchObject({ overlay: undefined, report: undefined, error: 'broken' });
    controller.stop();
  });

  it('polls faster without a stream', async () => {
    const { calls, controller } = setup({ eventSource: false });
    controller.start();
    await advance(0);
    expect(controller.get().status).toBe('polling');
    await advance(POLL_FALLBACK_MS * 3);
    expect(calls.overlay.length).toBe(4);
    controller.stop();
  });

  it('freezes while paused but still loads a newly chosen window', async () => {
    const { calls, controller, sources } = setup();
    controller.start();
    await advance(0);
    sources[0]!.open();
    controller.setPaused(true);
    expect(controller.get().status).toBe('paused');
    expect(sources[0]!.closed).toBe(true);
    const frozen = controller.get().overlay;
    const n = calls.overlay.length;
    await advance(5 * POLL_MS);
    expect(calls.overlay.length).toBe(n);
    expect(controller.get().overlay).toBe(frozen);
    expect(controller.get().now).toBeGreaterThan(NOW); // "ago" labels still age
    controller.setWindow('24h');
    expect(controller.get().overlay).toBe(frozen); // what is shown stays until the answer is there
    await advance(0);
    expect(calls.overlay.at(-1)).toBe('24h');
    expect(controller.get().overlay?.window.label).toBe('24h');
    expect(sources).toHaveLength(1);
    controller.setPaused(false);
    expect(sources).toHaveLength(2);
    controller.stop();
  });

  it('never shows the answer of a previous window', async () => {
    const answers = new Map<WindowPreset, (o: LiveOverlay) => void>();
    const { controller } = (() => {
      const api: LiveApi = {
        overlay: (w) => new Promise((resolve) => answers.set(w, resolve)),
        recent: async () => ({ events: [], total: 0 }),
        sources: async () => Promise.reject(new LiveApiError(500, 'x')),
        where: async () => ({}),
        test: async () => Promise.reject(new LiveApiError(503, 'x')),
      };
      return { controller: createLiveController({ api }) };
    })();
    controller.start();
    controller.setWindow('7d');
    answers.get('7d')!(overlay({ revision: 7 }));
    answers.get('1h')!(overlay({ revision: 1 }));
    await advance(0);
    expect(controller.get().overlay?.revision).toBe(7);
    controller.stop();
  });

  it('stops the stream and looks again rarely when the live API is not served', async () => {
    const { calls, controller, sources } = setup();
    calls.fail = new LiveApiError(404, 'not found');
    controller.start();
    await advance(0);
    expect(controller.get().status).toBe('unavailable');
    expect(controller.get().error).toContain('lay live');
    expect(sources[0]!.closed).toBe(true);
    const n = calls.overlay.length;
    await advance(POLL_UNAVAILABLE_MS - 1);
    expect(calls.overlay.length).toBe(n);
    calls.fail = undefined;
    await advance(1);
    expect(sources).toHaveLength(2);
    sources[1]!.open();
    expect(controller.get().status).toBe('live');
    expect(controller.get().error).toBeUndefined();
    controller.stop();
  });

  it('keeps the last overlay and reports other errors', async () => {
    const { calls, controller } = setup();
    controller.start();
    await advance(0);
    calls.fail = new LiveApiError(503, 'no System model');
    controller.refresh();
    await advance(0);
    expect(controller.get().overlay).toBeDefined();
    expect(controller.get().error).toBe('no System model');
    controller.stop();
  });
});

describe('live api', () => {
  const answer = (status: number, body: string) => async () => new Response(body, { status });

  it('encodes the window and fills in missing collections', async () => {
    const urls: string[] = [];
    const api = createLiveApi(async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ window: { from: 'a', to: 'b', label: '1h' } }));
    });
    const o = await api.overlay('15m');
    expect(urls).toEqual(['/api/live/overlay?window=15m']);
    expect(o).toMatchObject({ links: {}, liveOnly: [], coverage: { nodes: {}, links: {} }, totals: { observations: 0 } });
  });

  it('turns error bodies, HTML fallbacks and network failures into LiveApiError', async () => {
    await expect(createLiveApi(answer(503, '{"error":"no System model"}')).overlay('1h')).rejects.toMatchObject({ status: 503, message: 'no System model' });
    await expect(createLiveApi(answer(200, '<!doctype html><html></html>')).overlay('1h')).rejects.toMatchObject({ status: 404 });
    await expect(createLiveApi(answer(200, '{}')).overlay('1h')).rejects.toBeInstanceOf(LiveApiError);
    await expect(
      createLiveApi(async () => {
        throw new TypeError('Failed to fetch');
      }).sources(),
    ).rejects.toMatchObject({ status: 0 });
  });

  it('keeps only well formed recent events', async () => {
    const api = createLiveApi(answer(200, JSON.stringify({ events: [observation(), null, 3, {}], total: 9 })));
    const r = await api.recent(5);
    expect(r.events).toHaveLength(1);
    expect(r.total).toBe(9);
  });
});
