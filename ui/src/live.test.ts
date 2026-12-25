import { beforeEach, describe, expect, it, vi } from 'vitest';

let asked: string[];
let source: { url: string; onopen?: () => void; onerror?: () => void; closed?: boolean; readyState: number; emit(type: string, data: unknown): void };
let sources: number;
let hidden: boolean;
let turned: () => void;
let answer: { root: string; revision: number; generatedAt?: string; refreshing?: boolean; parts: Record<string, unknown>; security?: { revision: number; checked: boolean } };
let live: typeof import('./live');
let state: typeof import('./state');
let data: typeof import('./system/data');
let security: typeof import('./security/data');

const settled = () => new Promise((r) => setTimeout(r, 5));
/** What was asked since the last call, sorted. */
const since = async () => {
  await settled();
  return asked.splice(0).sort();
};

beforeEach(async () => {
  vi.resetModules();
  asked = [];
  sources = 0;
  hidden = false;
  answer = { root: '/shop', revision: 4, parts: { state: 'ready', parts: 1, links: 0 } };
  vi.stubGlobal('document', {
    get visibilityState() {
      return hidden ? 'hidden' : 'visible';
    },
    addEventListener: (_: string, f: () => void) => (turned = f),
    removeEventListener: () => undefined,
  });
  vi.stubGlobal('location', { hash: '', search: '' });
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    const body = url.includes('/meta') ? answer : { nodes: [{ id: 'a', name: 'a' }] };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  vi.stubGlobal(
    'EventSource',
    class {
      static CLOSED = 2;
      readyState = 1;
      private on = new Map<string, (e: { data: string }) => void>();
      constructor(readonly url: string) {
        source = this as never;
        sources++;
      }
      addEventListener(type: string, f: (e: { data: string }) => void) {
        this.on.set(type, f);
      }
      emit(type: string, value: unknown) {
        this.on.get(type)?.({ data: typeof value === 'string' ? value : JSON.stringify(value) });
      }
      close() {
        (this as { closed?: boolean }).closed = true;
      }
    },
  );
  live = await import('./live');
  state = await import('./state');
  data = await import('./system/data');
  security = await import('./security/data');
  await live.loadMeta();
  live.startLive();
  source.onopen!();
  data.systemData.need();
  await since();
});

describe('what the server says while the page is open', () => {
  it('asks for the meta and the parts when a scan of the parts found something else', async () => {
    const before = state.store.state.dataRev;
    source.emit('parts', { state: 'ready', changed: true });
    expect(await since()).toEqual(['/api/meta', '/api/system?wait=0']);
    // the code has not changed
    expect(state.store.state.dataRev).toBe(before);
  });

  it('asks for the meta only when nothing changed or the scan failed', async () => {
    source.emit('parts', { state: 'ready', changed: false });
    expect(await since()).toEqual(['/api/meta']);
    source.emit('parts', { state: 'failed', changed: false });
    expect(await since()).toEqual(['/api/meta']);
    source.emit('parts', 'not json');
    expect(await since()).toEqual(['/api/meta']);
  });

  it('asks for the code and not for the parts when the code changed', async () => {
    const before = state.store.state.dataRev;
    source.emit('model', { revision: 5, changedFiles: ['a.ts'], generatedAt: '' });
    expect(await since()).toEqual(['/api/meta']);
    expect(state.store.state.dataRev).toBe(before + 1);
    expect(state.store.state.serverRevision).toBe(5);
  });

  it('asks for the security check when that changed, and only if somebody looks at it', async () => {
    const before = state.store.state.dataRev;
    source.emit('security', { revision: 1 });
    expect(await since()).toEqual(['/api/meta']);
    security.securityData.need();
    expect(await since()).toEqual(['/api/security']);
    source.emit('security', { revision: 2 });
    expect(await since()).toEqual(['/api/meta', '/api/security']);
    expect(state.store.state.dataRev).toBe(before);
    source.onopen!();
    expect(await since()).toEqual(['/api/meta', '/api/security', '/api/system?wait=0']);
  });

  it('says to the server that it is a page: only then does the check once a day run', () => {
    expect(source.url).toBe('/api/events?page');
  });

  it('asks for everything after the connection was gone', async () => {
    source.onopen!();
    expect(await since()).toEqual(['/api/meta', '/api/system?wait=0']);
  });

  it('holds no connection while the browser tab is hidden', async () => {
    hidden = true;
    turned();
    expect(source.closed).toBe(true);
    expect(sources).toBe(1);
    expect(await since()).toEqual([]);
    hidden = false;
    turned();
    expect(sources).toBe(2);
    // the first moments are not "offline"
    expect(state.store.state.live).toBe('connecting');
    source.onopen!();
    expect(state.store.state.live).toBe('live');
  });

  it('asks again only for what changed while the tab was hidden', async () => {
    const away = async (change: () => void) => {
      const before = state.store.state.dataRev;
      hidden = true;
      turned();
      change();
      hidden = false;
      turned();
      source.onopen!();
      return [await since(), state.store.state.dataRev - before];
    };
    expect(await away(() => undefined)).toEqual([['/api/meta'], 0]);
    expect(await away(() => (answer = { ...answer, revision: 5 }))).toEqual([['/api/meta'], 1]);
    expect(await away(() => (answer = { ...answer, parts: { ...answer.parts, generatedAt: '2026-02-02' } }))).toEqual([['/api/meta', '/api/system?wait=0'], 0]);
  });

  it('asks for the security check again when it changed while the tab was hidden', async () => {
    const away = async (change: () => void) => {
      hidden = true;
      turned();
      change();
      hidden = false;
      turned();
      source.onopen!();
      return since();
    };
    security.securityData.need();
    await since();
    expect(await away(() => (answer = { ...answer, security: { revision: 1, checked: true } }))).toEqual(['/api/meta', '/api/security']);
    expect(await away(() => undefined)).toEqual(['/api/meta']);
  });

  it('asks for everything when the connection was also gone meanwhile', async () => {
    hidden = true;
    turned();
    hidden = false;
    turned();
    source.readyState = 0;
    source.onerror!();
    source.onopen!();
    expect(await since()).toEqual(['/api/meta', '/api/system?wait=0']);
  });

  it('opens the first page as soon as the meta says what there is', () => {
    expect(state.activePage(state.store.state)).toEqual({ kind: 'system' });
  });
});

describe('the first connection', () => {
  const start = async () => {
    vi.resetModules();
    live = await import('./live');
    state = await import('./state');
    data = await import('./system/data');
    asked.splice(0);
    void live.loadMeta();
    live.startLive();
    await since();
  };

  it('asks once more when a scan was running: its end may have been missed', async () => {
    answer = { ...answer, parts: { state: 'pending' } };
    await start();
    answer = { ...answer, parts: { state: 'ready', parts: 1, links: 0 } };
    source.onopen!();
    expect(await since()).toEqual(['/api/meta']);
    expect(state.store.state.meta!.parts!.state).toBe('ready');
  });

  it('does not ask twice when nothing was running', async () => {
    await start();
    source.onopen!();
    expect(await since()).toEqual([]);
  });
});

describe('the parts, before they are needed', () => {
  const quiet = async (parts: Record<string, unknown>) => {
    vi.resetModules();
    live = await import('./live');
    answer = { ...answer, parts };
    asked.splice(0);
    void live.loadMeta();
    live.askPartsSoon();
    expect(await since()).toEqual(['/api/meta']);
    await new Promise((r) => setTimeout(r, live.QUIET_MS + 50));
    return since();
  };

  it('are asked for in a quiet moment, so that the map and the search have them', async () => {
    expect(await quiet({ state: 'ready', parts: 1, links: 0 })).toEqual(['/api/system?wait=0']);
  });

  it('are not asked for when there are none, or none yet', async () => {
    expect(await quiet({ state: 'ready', parts: 0, links: 0 })).toEqual([]);
    expect(await quiet({ state: 'pending' })).toEqual([]);
  });

  it('are asked for when they come later, once', async () => {
    expect(await quiet({ state: 'pending' })).toEqual([]);
    answer = { ...answer, parts: { state: 'ready', parts: 2, links: 0 } };
    await live.loadMeta();
    await live.loadMeta();
    await new Promise((r) => setTimeout(r, live.QUIET_MS + 50));
    expect((await since()).filter((url) => url.includes('system'))).toEqual(['/api/system?wait=0']);
  });
});
