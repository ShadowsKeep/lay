import { afterEach, describe, expect, it } from 'vitest';
import { createTwentySource, type TwentySourceDeps } from '../src/live/sources/twenty.js';
import { DEFAULT_TWENTY_MAPPINGS } from '../src/live/sources/twenty-mappings.js';
import { harness, KEY, startMockTwenty, twentySystem, waitFor, type Harness, type Mock, type Row } from './fixtures/live-twenty/mock-server.js';

let mock: Mock;
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  await mock?.close();
});

/** A sleep the test ends by hand, so polls happen exactly when asked. */
function gate(): { sleep: (ms: number, signal?: AbortSignal) => Promise<void>; waits: number[]; release(): void } {
  const waits: number[] = [];
  let pending: Array<() => void> = [];
  return {
    waits,
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        waits.push(ms);
        pending.push(resolve);
        signal?.addEventListener('abort', () => resolve(), { once: true });
      }),
    release() {
      for (const resolve of pending.splice(0)) resolve();
    },
  };
}

async function start(h: Harness, deps: TwentySourceDeps = {}): Promise<() => Promise<void>> {
  const stop = await createTwentySource({ spacingMs: 0, requestsPerMinute: 10_000, claimIntervalMs: 15, reconnectMs: 5, ...deps }).start!(h.ctx, h.sink);
  stops.push(stop);
  return stop;
}

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const beat = (id: string, functionName: string, time: string, lastStatus = 'OK'): Row => ({ id, functionName, lastStatus, lastRunAt: time, lastDurationMs: 5 });
const heartbeats = (rows: Row[]) => ({ fields: ['functionName', 'lastStatus', 'lastRunAt', 'lastDurationMs'], rows });
const onlyHeartbeats = { replaceDefaults: true, objects: [DEFAULT_TWENTY_MAPPINGS[0]] };
const noObjects = { replaceDefaults: true, objects: [] };

describe('polling', () => {
  it('resumes from a time cursor, holding no record ids or page cursors', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([beat('record-id-one', 'invoice', ago(3_600_000))]) });
    const g = gate();
    const h = harness(mock.url, { ...onlyHeartbeats, pollSeconds: 60 });
    const stop = await start(h, { sleep: g.sleep });
    await waitFor(() => g.waits.length === 1, 'first poll');
    expect(g.waits[0]).toBe(60_000);
    expect(h.observed).toHaveLength(1);
    expect(h.claims).toHaveLength(1);
    const cursors = [...h.state].filter(([key]) => key.startsWith('twenty:cursor:'));
    expect(cursors).toHaveLength(1);
    expect(h.everything()).not.toContain('record-id-one');
    expect(h.everything()).not.toContain(Buffer.from('{"id":"record-id-one"}').toString('base64'));
    expect(h.everything()).not.toContain(mock.url);

    mock.objects.jobHeartbeats!.rows.push(beat('record-id-two', 'intake-orders', ago(1_000)));
    g.release();
    await waitFor(() => g.waits.length === 2, 'second poll');
    expect(mock.requests[1]!.query).toContain(`{lastRunAt: {gte: "${cursors[0]![1]}"}}`);
    expect(h.observed.map((o) => o.attrs!.function)).toEqual(['invoice', 'intake-orders']);
    await stop();
  });

  it('works through a backlog larger than one poll, oldest first', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([1, 2, 3, 4].map((n) => beat(`r${n}`, `fn${n}`, ago(3_600_000 - n * 60_000)))) });
    const g = gate();
    const h = harness(mock.url, { ...onlyHeartbeats, pageSize: 2, maxPages: 1 });
    await start(h, { sleep: g.sleep });
    await waitFor(() => g.waits.length === 1, 'first poll');
    expect(h.observed.map((o) => o.attrs!.function)).toEqual(['fn1', 'fn2']);
    expect(h.claims.map((c) => c.to)).toEqual(Array(h.claims.length).fill(h.observed[1]!.ts));
    g.release();
    await waitFor(() => g.waits.length === 2, 'second poll');
    // The record the cursor points at is read again; its dedupe key is the same, so the store counts it once.
    expect(h.observed.map((o) => o.attrs!.function)).toEqual(['fn1', 'fn2', 'fn2', 'fn3']);
    expect(h.observed[2]!.dedupeKey).toBe(h.observed[1]!.dedupeKey);
  });

  it('leaves a freshly received event for the next poll until it is processed', async () => {
    const row: Row = { id: 's', eventType: 'invoice.paid', createdAt: ago(1_000), handlingStatus: 'RECEIVED', deliveredBy: 'WEBHOOK' };
    mock = await startMockTwenty({ paymentEvents: { fields: ['eventType', 'createdAt', 'handlingStatus', 'deliveredBy'], rows: [row] } });
    const g = gate();
    const h = harness(mock.url, { replaceDefaults: true, objects: [DEFAULT_TWENTY_MAPPINGS.find((m) => m.singular === 'paymentEvent')] });
    await start(h, { sleep: g.sleep });
    await waitFor(() => g.waits.length === 1, 'first poll');
    expect(h.observed).toHaveLength(0);
    row.handlingStatus = 'FAILED';
    g.release();
    await waitFor(() => g.waits.length === 2, 'second poll');
    expect(h.observed).toEqual([expect.objectContaining({ ok: false, error: 'FAILED' })]);
  });

  it('stops polling on a rejected key and says why', async () => {
    mock = await startMockTwenty();
    const g = gate();
    const h = harness(mock.url, onlyHeartbeats, { env: { LAY_TWENTY_URL: mock.url, LAY_TWENTY_KEY: 'bad' } });
    await start(h, { sleep: g.sleep });
    await waitFor(() => h.logs.length > 0, 'the log line');
    expect(h.logs.join()).toContain('unauthorized');
    expect(g.waits).toEqual([]);
    expect(mock.requests).toHaveLength(1);
  });

  it('keeps polling after a network failure', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([beat('a', 'invoice', ago(60_000))]) });
    const g = gate();
    const h = harness(mock.url, onlyHeartbeats);
    let down = true;
    await start(h, {
      sleep: g.sleep,
      fetch: async (input, init) => {
        if (down) throw new TypeError('fetch failed');
        return fetch(input, init);
      },
    });
    await waitFor(() => g.waits.length === 1, 'the failed poll');
    expect(h.observed).toHaveLength(0);
    down = false;
    g.release();
    await waitFor(() => h.observed.length === 1, 'the next poll');
  });

  it('refuses to start without credentials', async () => {
    mock = await startMockTwenty();
    const h = harness(mock.url, {}, { env: {} });
    await expect(start(h)).rejects.toMatchObject({ code: 'missing-credentials' });
  });
});

describe('function log subscription', () => {
  const subscribe = (...ids: string[]) => ({ ...noObjects, subscribeFunctions: ids });

  it('counts runs, discards the log text, and claims only the connected time', async () => {
    mock = await startMockTwenty();
    const h = harness(mock.url, subscribe('uid-intake-orders'), { system: twentySystem() });
    const stop = await start(h);
    await waitFor(() => mock.streams.has('uid-intake-orders'), 'the subscription');
    const request = mock.requests.find((r) => r.path === '/metadata')!;
    expect(request.authorization).toBe(`Bearer ${KEY}`);
    expect(request.query).toContain('logicFunctionLogs(input: $input) { logs }');
    expect(request.variables).toEqual({ input: { universalIdentifier: 'uid-intake-orders' } });

    const before = Date.now();
    mock.emit('uid-intake-orders', 'SECRET customer jane@example.test paid\nline two');
    mock.emit('uid-intake-orders', 'SECRET again');
    // A ping per look: coverage runs from the connect to the last byte, so when the headers and both events are
    // read within one millisecond (a busy machine) there is no interval to claim until something else arrives.
    await waitFor(() => {
      mock.ping('uid-intake-orders');
      return h.observed.length === 2 && h.claims.length > 0;
    }, 'events and coverage');
    await stop();

    expect(h.observed[0]).toEqual({
      ts: expect.any(String),
      source: { collector: 'twenty', service: 'shop', runtime: 'server' },
      kind: 'function-run',
      ok: true,
      attrs: { function: 'intake-orders', functionId: 'uid-intake-orders', app: 'shop' },
      count: 1,
    });
    expect(h.claims[0]).toMatchObject({
      collector: 'twenty',
      service: 'shop',
      completeness: 'exact',
      sees: ['function-run'],
      functions: ['intake-orders'],
      functionIds: ['uid-intake-orders'],
    });
    expect(Math.max(...h.claims.map((c) => Date.parse(c.to)))).toBeGreaterThanOrEqual(before - 1000);
    expect(Math.max(...h.claims.map((c) => Date.parse(c.to)))).toBeLessThanOrEqual(Date.now());
    expect(h.everything()).not.toContain('SECRET');
  });

  it('claims nothing past the last byte received, and reconnects a silent stream', async () => {
    mock = await startMockTwenty();
    const h = harness(mock.url, subscribe('uid-x'));
    await start(h, { staleStreamMs: 60 });
    await waitFor(() => mock.requests.filter((r) => r.path === '/metadata').length >= 2, 'a reconnect');
    // Only the opening ping arrived on each connection.
    const covered = h.claims.reduce((sum, c) => sum + Date.parse(c.to) - Date.parse(c.from), 0);
    expect(covered).toBeLessThan(60);
  });

  it('uses the 1.x subscription name on an older server', async () => {
    mock = await startMockTwenty();
    mock.subscriptionField = 'serverlessFunctionLogs';
    const h = harness(mock.url, subscribe('uid-x'));
    await start(h);
    await waitFor(() => mock.streams.has('uid-x'), 'the subscription');
    mock.emit('uid-x', 'SECRET');
    await waitFor(() => h.observed.length === 1, 'the event');
    expect(h.observed[0]).toMatchObject({ source: { service: 'twenty' }, attrs: { functionId: 'uid-x' } });
    expect(mock.requests.filter((r) => r.path === '/metadata')).toHaveLength(2);
  });

  it.each(['FORBIDDEN', 'UNAUTHENTICATED'] as const)('gives up on %s without claiming coverage', async (code) => {
    mock = await startMockTwenty();
    mock.subscriptionRefusal = code;
    const h = harness(mock.url, subscribe('uid-x'));
    await start(h);
    await waitFor(() => h.logs.some((l) => l.includes('not watching the logs of uid-x')), 'the log line');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(mock.requests.filter((r) => r.path === '/metadata')).toHaveLength(1);
    expect(h.claims).toEqual([]);
  });

  it('does not count a successful run twice, but keeps the recorded failure', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([]) });
    const g = gate();
    const h = harness(mock.url, { ...onlyHeartbeats, subscribeFunctions: ['uid-invoice'] }, { system: twentySystem() });
    await start(h, { sleep: g.sleep });
    await waitFor(() => mock.streams.has('uid-invoice') && g.waits.length === 1, 'subscription and first poll');
    await new Promise((resolve) => setTimeout(resolve, 20));
    mock.objects.jobHeartbeats!.rows.push(beat('ok', 'invoice', new Date().toISOString()), beat('other', 'intake-orders', new Date().toISOString()));
    g.release();
    await waitFor(() => g.waits.length === 2, 'second poll');
    expect(h.observed.map((o) => o.attrs!.function)).toEqual(['intake-orders']);

    mock.objects.jobHeartbeats!.rows.push(beat('bad', 'invoice', new Date().toISOString(), 'ERROR'));
    g.release();
    await waitFor(() => g.waits.length === 3, 'third poll');
    expect(h.observed.filter((o) => o.attrs!.function === 'invoice')).toEqual([expect.objectContaining({ ok: false })]);
  });
});
