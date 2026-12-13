import { afterEach, describe, expect, it } from 'vitest';
import { sanitizeObservation } from '../src/live/normalize.js';
import { createTwentySource, twentyBaseUrl, TwentySourceError, twentySource, type TwentySourceDeps } from '../src/live/sources/twenty.js';
import { detectTwentyMappings, DEFAULT_TWENTY_MAPPINGS, indexTwentySystem } from '../src/live/sources/twenty-mappings.js';
import { TWENTY_FORBIDDEN_FIELDS, type ResolvedWindow, type WireObservation } from '../src/live/types.js';
import { harness, KEY, startMockTwenty, twentySystem, type Harness, type Mock, type MockObject, type Row } from './fixtures/live-twenty/mock-server.js';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const WINDOW: ResolvedWindow = { from: '2026-12-10T12:00:00.000Z', to: '2026-12-11T12:00:00.000Z', label: '24h' };
const at = (hhmm: string): string => `2026-12-11T${hhmm}:00.000Z`;

let mock: Mock;
let slept: number[] = [];
afterEach(async () => {
  await mock?.close();
  slept = [];
});

const source = (deps: TwentySourceDeps = {}) =>
  createTwentySource({ spacingMs: 0, requestsPerMinute: 10_000, sleep: async (ms) => void slept.push(ms), ...deps });

const fixedClock = (options: Record<string, unknown> = {}, extra: Parameters<typeof harness>[2] = {}): Harness =>
  harness(mock.url, options, { now: () => NOW, ...extra });

async function pull(h: Harness, s = source()): Promise<WireObservation[]> {
  const result = await s.pull!(h.ctx, WINDOW);
  h.observed.push(...result);
  return result;
}

const heartbeats = (rows: Row[]): MockObject => ({ fields: ['functionName', 'lastStatus', 'lastRunAt', 'lastDurationMs', 'lastError'], rows });
const beat = (id: string, functionName: string, time: string, lastStatus = 'OK', lastDurationMs: number | null = 120): Row => ({
  id,
  functionName,
  lastStatus,
  lastRunAt: time,
  lastDurationMs,
  lastError: `SECRET-error-${id}`,
});

const onlyHeartbeats = { replaceDefaults: true, objects: [DEFAULT_TWENTY_MAPPINGS[0]] };

describe('field mapping and pagination', () => {
  it('reads every page with the cursor and maps run records', async () => {
    mock = await startMockTwenty({
      jobHeartbeats: heartbeats([
        beat('a', 'intake-orders', at('08:00')),
        beat('b', 'invoice', at('09:00'), 'ERROR', 45),
        beat('c', 'sync', at('10:00'), 'SKIPPED', null),
        beat('d', 'mystery', at('11:00')),
        beat('e', 'invoice', '2026-12-01T00:00:00.000Z'),
      ]),
    });
    const h = fixedClock({ ...onlyHeartbeats, pageSize: 2 }, { system: twentySystem() });
    const result = await pull(h);

    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[0]!.query).toContain('first: 2');
    expect(mock.requests[0]!.query).toContain(`{lastRunAt: {gte: "${WINDOW.from}"}}`);
    expect(mock.requests[0]!.query).toContain(`{lastRunAt: {lte: "${WINDOW.to}"}}`);
    expect(mock.requests[0]!.variables).toEqual({});
    expect(mock.requests[1]!.query).toContain('after: $after');
    expect(typeof mock.requests[1]!.variables.after).toBe('string');

    // Sorted by time; the old record is outside the window.
    expect(result.map((o) => o.attrs!.function)).toEqual(['intake-orders', 'invoice', 'sync', 'mystery']);
    expect(result[0]).toMatchObject({
      ts: at('08:00'),
      kind: 'function-run',
      ok: true,
      durationMs: 120,
      count: 1,
      source: { collector: 'twenty', service: 'shop', runtime: 'server' },
      attrs: { function: 'intake-orders', functionId: 'uid-intake-orders', app: 'shop' },
    });
    expect(result[1]).toMatchObject({ ok: false, error: 'ERROR', durationMs: 45, source: { service: 'billing' } });
    // "sync" exists in two apps and nothing says which: no app is guessed.
    expect(result[2]!.source.service).toBe('twenty');
    expect(result[2]!.attrs).toEqual({ function: 'sync' });
    expect(result[2]!.durationMs).toBeUndefined();

    const claims = h.claims.map((c) => [c.service, c.completeness, c.functions, c.functionIds]);
    expect(claims).toEqual([
      ['billing', 'last-run-only', ['invoice'], ['uid-invoice']],
      ['shop', 'last-run-only', ['intake-orders'], ['uid-intake-orders']],
      ['twenty', 'last-run-only', ['mystery', 'sync'], undefined],
    ]);
    expect(h.claims.every((c) => c.from === WINDOW.from && c.to === WINDOW.to)).toBe(true);
  });

  it('reads the default objects, skipping those the workspace lacks', async () => {
    const step = (id: string, step: string, time: string): Row => ({
      id,
      source: step,
      occurredAt: time,
      name: `SECRET-name-${id}`,
      message: `SECRET-message-${id}`,
    });
    mock = await startMockTwenty({
      errors: { fields: ['source', 'occurredAt', 'name', 'message'], rows: [step('e1', 'intake-orders:parse', at('08:00')), step('e2', 'intake-orders:save', at('08:00'))] },
      logs: { fields: ['source', 'occurredAt', 'name', 'message'], rows: [step('l1', 'invoice:start', at('09:00')), step('l2', 'free text with spaces', at('09:01'))] },
      paymentEvents: {
        fields: ['eventType', 'createdAt', 'handlingStatus', 'deliveredBy', 'eventId'],
        rows: [
          { id: 's1', eventType: 'invoice.paid', createdAt: at('10:00'), handlingStatus: 'PROCESSED', deliveredBy: 'WEBHOOK', eventId: 'evt_SECRET1' },
          { id: 's2', eventType: 'charge.failed', createdAt: at('10:01'), handlingStatus: 'FAILED', deliveredBy: 'WEBHOOK', eventId: 'evt_SECRET2' },
          { id: 's3', eventType: 'invoice.paid', createdAt: at('10:02'), handlingStatus: 'PROCESSED', deliveredBy: 'RECONCILE', eventId: 'evt_SECRET3' },
        ],
      },
      jobLogs: {
        fields: ['functionName', 'status', 'occurredAt', 'durationMs', 'message'],
        rows: [
          { id: 'p1', functionName: 'sync', status: 'ERROR', occurredAt: at('11:00'), durationMs: '30', message: 'SECRET-p1' },
          { id: 'p2', functionName: 'sync', status: 'SKIPPED', occurredAt: at('11:05'), durationMs: 0, message: 'SECRET-p2' },
        ],
      },
    });
    const h = fixedClock({}, { system: twentySystem() });
    const s = source();
    const result = await pull(h, s);

    // The defaults, then the ledger the System model's apps define.
    expect(mock.asked()).toEqual(['jobHeartbeats', 'jobLogs', 'errors', 'logs', 'paymentEvents', 'phoneEvents', 'shopErrorLogs']);
    expect(h.logs.filter((l) => l.includes('no jobHeartbeats'))).toHaveLength(1);
    expect(h.logs.filter((l) => l.includes('no phoneEvents'))).toHaveLength(1);

    // Two error steps of one run in one minute count once; the free-text source is not a function.
    expect(result.map((o) => [o.kind, o.attrs!.function ?? o.attrs!.event, o.ok])).toEqual([
      ['function-run', 'intake-orders', false],
      ['function-run', 'invoice', true],
      ['message', 'invoice.paid', true],
      ['message', 'charge.failed', false],
      ['function-run', 'sync', false],
    ]);
    expect(result[2]).toMatchObject({ source: { service: 'twenty' }, attrs: { caller: 'stripe', object: 'paymentEvent', event: 'invoice.paid' } });
    expect(result[4]).toMatchObject({ error: 'ERROR', durationMs: 30 });
    expect(h.claims.map((c) => [c.service, c.sees[0], c.completeness])).toEqual([
      ['twenty', 'function-run', 'errors-only'],
      ['shop', 'function-run', 'errors-only'],
      ['billing', 'function-run', 'lower-bound'],
      ['twenty', 'message', 'lower-bound'],
    ]);

    // Missing objects are not asked for again right away.
    const before = mock.requests.length;
    await pull(h, s);
    expect(mock.asked().slice(before)).toEqual(['jobLogs', 'errors', 'logs', 'paymentEvents']);
  });

  it('gives one dedupe key to the same run in two objects and to a re-read record', async () => {
    mock = await startMockTwenty({
      jobHeartbeats: heartbeats([beat('a', 'invoice', at('08:00'), 'ERROR')]),
      jobLogs: {
        fields: ['functionName', 'status', 'occurredAt', 'durationMs'],
        rows: [{ id: 'z', functionName: 'invoice', status: 'ERROR', occurredAt: at('08:00'), durationMs: 120 }],
      },
    });
    const s = source();
    const first = await pull(fixedClock(), s);
    const second = await pull(fixedClock(), s);
    expect(first).toHaveLength(1);
    expect(second.map((o) => o.dedupeKey)).toEqual(first.map((o) => o.dedupeKey));
    expect(first[0]!.dedupeKey).toMatch(/^twenty:[0-9a-f]{32}$/);
  });

  it('detects app ledger objects from the System model', async () => {
    const mappings = detectTwentyMappings(twentySystem());
    expect(mappings).toEqual([
      expect.objectContaining({ plural: 'shopErrorLogs', app: 'shop', completeness: 'errors-only', functionField: 'functionName' }),
    ]);
    mock = await startMockTwenty({
      shopErrorLogs: {
        fields: ['functionName', 'occurredAt', 'triggerKind', 'status', 'message'],
        rows: [{ id: 'x', functionName: 'sync', occurredAt: at('08:00'), triggerKind: 'cron', status: 'ERROR', message: 'SECRET' }],
      },
    });
    const result = await pull(fixedClock({}, { system: twentySystem() }));
    // The defining app settles which "sync" it is.
    expect(result).toEqual([
      expect.objectContaining({ ok: false, attrs: { function: 'sync', functionId: 'uid-shop-sync', app: 'shop', trigger: 'cron' } }),
    ]);
    expect(indexTwentySystem(undefined).function('sync')).toEqual({});
  });

  it('reads configured objects and refuses fields that can hold messages', async () => {
    mock = await startMockTwenty({
      parcels: { fields: ['fn', 'seenAt', 'state'], rows: [{ id: 'p', fn: 'intake-orders', seenAt: at('08:00'), state: 'LOST' }] },
    });
    const h = fixedClock({
      replaceDefaults: true,
      objects: [
        { singular: 'parcel', plural: 'parcels', kind: 'function-run', completeness: 'lower-bound', timeField: 'seenAt', functionField: 'fn', statusField: 'state', failure: ['LOST'] },
        { singular: 'note', plural: 'notes', kind: 'function-run', completeness: 'lower-bound', timeField: 'createdAt', functionField: 'message' },
        { singular: 'bad', plural: 'bad) { x', kind: 'message', completeness: 'lower-bound', timeField: 'createdAt' },
      ],
    });
    const result = await pull(h);
    expect(mock.asked()).toEqual(['parcels']);
    expect(result).toEqual([expect.objectContaining({ ok: false, error: 'LOST' })]);
    expect(h.logs.filter((l) => l.includes('configured object ignored'))).toHaveLength(2);
  });

  it('reads an object without an optional field the server does not have', async () => {
    mock = await startMockTwenty({
      jobHeartbeats: { fields: ['functionName', 'lastStatus', 'lastRunAt'], rows: [beat('a', 'invoice', at('08:00'))] },
    });
    const h = fixedClock(onlyHeartbeats);
    const result = await pull(h);
    expect(result).toHaveLength(1);
    expect(result[0]!.durationMs).toBeUndefined();
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1]!.query).not.toContain('lastDurationMs');
  });

  it('keeps the newest records when a pull hits maxPages, and claims only those', async () => {
    mock = await startMockTwenty({
      jobHeartbeats: heartbeats([1, 2, 3, 4, 5].map((n) => beat(`r${n}`, `fn${n}`, at(`0${n}:00`)))),
    });
    const h = fixedClock({ ...onlyHeartbeats, pageSize: 1, maxPages: 2 });
    const result = await pull(h);
    expect(result.map((o) => o.attrs!.function)).toEqual(['fn4', 'fn5']);
    expect(mock.requests[0]!.query).toContain('DescNullsLast');
    expect(h.claims[0]).toMatchObject({ from: at('04:00'), to: WINDOW.to });
    expect(h.logs.join()).toContain('only the newest');
  });

  it('reports records last changed by apps, without any person', async () => {
    const changed = (id: string, source: string, name: string): Row => ({ id, updatedAt: at('08:00'), updatedBy: { source, name } });
    mock = await startMockTwenty({
      parcels: {
        fields: ['updatedAt', 'updatedBy'],
        rows: [changed('a', 'APPLICATION', 'Shop App'), changed('b', 'MANUAL', 'SECRET Jane Person'), changed('c', 'APPLICATION', 'x@SECRET.test')],
      },
    });
    mock.leak = true;
    const h = fixedClock({ replaceDefaults: true, writeObjects: [{ singular: 'parcel', plural: 'parcels' }] }, { system: twentySystem() });
    const result = await pull(h);
    expect(result).toEqual([
      expect.objectContaining({ kind: 'data-write', source: { collector: 'twenty', service: 'shop', runtime: 'server' }, attrs: { object: 'parcel', app: 'shop' } }),
    ]);
    expect(mock.requests[0]!.query).toContain('{updatedBy: {source: {in: [APPLICATION]}}}');
    expect(h.everything()).not.toContain('SECRET');
    expect(h.claims).toEqual([expect.objectContaining({ service: 'shop', sees: ['data-write'], completeness: 'lower-bound' })]);
  });
});

describe('privacy', () => {
  it('stores nothing but the mapped fields, even when the server returns more', async () => {
    mock = await startMockTwenty({
      jobHeartbeats: heartbeats([beat('SECRET-record-id', 'invoice', at('08:00'), 'ERROR')]),
      phoneEvents: {
        fields: ['status', 'receivedAt', 'replayKey', 'payloadJson'],
        rows: [{ id: 'SECRET-id', status: 'DONE', receivedAt: at('09:00'), replayKey: 'SECRET-key', payloadJson: { phone: 'SECRET-phone' } }],
      },
      errors: {
        fields: ['source', 'occurredAt', 'payload'],
        rows: [{ id: 'SECRET-e', source: 'jane@SECRET.test', occurredAt: at('09:30'), payload: 'SECRET-payload', extra: 'SECRET-extra' }],
      },
    });
    mock.leak = true;
    const h = fixedClock({ pageSize: 1 });
    const result = await pull(h);

    expect(result.map((o) => o.kind)).toEqual(['function-run', 'message']);
    expect(h.everything()).not.toContain('SECRET');
    expect(h.everything()).not.toContain(KEY);
    expect(h.everything()).not.toContain(mock.url);
    for (const request of mock.requests) {
      const selection = /node \{ (.*) \} \} pageInfo/.exec(request.query)![1]!.split(' ');
      expect(selection.filter((f) => TWENTY_FORBIDDEN_FIELDS.includes(f))).toEqual([]);
    }
  });

  it('emits observations the core sanitizer keeps as they are', async () => {
    mock = await startMockTwenty({
      jobHeartbeats: heartbeats([beat('a', 'invoice', at('08:00'), 'ERROR')]),
      paymentEvents: {
        fields: ['eventType', 'createdAt', 'handlingStatus', 'deliveredBy'],
        rows: [{ id: 's', eventType: 'invoice.paid', createdAt: at('10:00'), handlingStatus: 'PROCESSED', deliveredBy: 'WEBHOOK' }],
      },
    });
    const result = await pull(fixedClock({}, { system: twentySystem() }));
    expect(result).toHaveLength(2);
    for (const observation of result) {
      const sanitized = sanitizeObservation(observation, { now: NOW.toISOString() });
      expect(sanitized.ok && sanitized.value).toEqual(observation);
    }
  });
});

describe('credentials and errors', () => {
  it.each(['graphql', 'http'] as const)('fails clearly on a rejected key (%s), without printing it', async (style) => {
    mock = await startMockTwenty();
    mock.authStyle = style;
    const h = harness(mock.url, {}, { now: () => NOW, env: { LAY_TWENTY_URL: mock.url, LAY_TWENTY_KEY: 'wrong-SECRET-key' } });
    const error = await pull(h).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TwentySourceError);
    expect((error as TwentySourceError).code).toBe('unauthorized');
    expect((error as Error).message).toContain('LAY_TWENTY_KEY');
    expect(`${(error as Error).message}${h.everything()}`).not.toContain('SECRET');
    expect(mock.requests).toHaveLength(1);
  });

  it('names the missing variables and makes no request', async () => {
    mock = await startMockTwenty();
    const h = harness(mock.url, {}, { env: {} });
    await expect(pull(h)).rejects.toMatchObject({ code: 'missing-credentials', message: expect.stringContaining('LAY_TWENTY_URL or TWENTY_API_URL') });
    expect(mock.requests).toHaveLength(0);
  });

  it('accepts the TWENTY_API_* names, custom names, and a URL ending in /graphql', async () => {
    mock = await startMockTwenty();
    const options = { ...onlyHeartbeats };
    mock.objects.jobHeartbeats = heartbeats([]);
    await pull(harness(mock.url, options, { now: () => NOW, env: { TWENTY_API_URL: `${mock.url}/graphql/`, TWENTY_API_KEY: KEY } }));
    await pull(harness(mock.url, { ...options, urlEnv: 'MY_URL', keyEnv: 'MY_KEY' }, { now: () => NOW, env: { MY_URL: mock.url, MY_KEY: KEY } }));
    expect(mock.requests.map((r) => [r.path, r.authorization])).toEqual([
      ['/graphql', `Bearer ${KEY}`],
      ['/graphql', `Bearer ${KEY}`],
    ]);
    expect(twentyBaseUrl('https://user:pw@crm.example.test/rest?x=1')).toBe('https://crm.example.test');
    expect(() => twentyBaseUrl('ftp://crm.example.test')).toThrow(TwentySourceError);
    expect(twentySource.name).toBe('twenty');
  });

  it('never puts a key pasted as a variable name into a message', async () => {
    mock = await startMockTwenty();
    const h = harness(mock.url, { keyEnv: 'sk-SECRET.value' }, { env: {} });
    const error = (await pull(h).catch((e: unknown) => e)) as Error;
    expect(error.message).not.toContain('SECRET');
  });

  it('says when the role may not read anything', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([]) });
    mock.forbidden.add('jobHeartbeats');
    await expect(pull(fixedClock(onlyHeartbeats))).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('fails when the server cannot be reached, without printing the URL', async () => {
    mock = await startMockTwenty();
    const dead = await startMockTwenty();
    await dead.close();
    const h = harness(dead.url, onlyHeartbeats, { now: () => NOW });
    const error = (await pull(h).catch((e: unknown) => e)) as TwentySourceError;
    expect(error.code).toBe('network');
    expect(error.message).not.toContain(dead.url);
  });
});

describe('rate limits', () => {
  it('waits and retries on the GraphQL limit error', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([beat('a', 'invoice', at('08:00'))]) });
    mock.limited = 2;
    const result = await pull(fixedClock(onlyHeartbeats));
    expect(result).toHaveLength(1);
    expect(slept).toEqual([5_000, 20_000]);
  });

  it('honors Retry-After on HTTP 429', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([beat('a', 'invoice', at('08:00'))]) });
    mock.tooMany = 1;
    expect(await pull(fixedClock(onlyHeartbeats))).toHaveLength(1);
    expect(slept).toEqual([2_000]);
  });

  it('gives up after three waits, and at once on a very long Retry-After', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([]) });
    mock.limited = 100;
    await expect(pull(fixedClock(onlyHeartbeats))).rejects.toMatchObject({ code: 'rate-limited' });
    expect(mock.requests).toHaveLength(4);
    mock.limited = 0;
    mock.tooMany = 100;
    mock.retryAfter = '3600';
    slept = [];
    await expect(pull(fixedClock(onlyHeartbeats))).rejects.toMatchObject({ code: 'rate-limited' });
    expect(slept).toEqual([]);
  });

  it('keeps what it read when the limit hits later, and stops asking', async () => {
    mock = await startMockTwenty({
      jobHeartbeats: heartbeats([beat('a', 'invoice', at('08:00'))]),
      errors: { fields: ['source', 'occurredAt'], rows: [] },
    });
    const h = fixedClock();
    let calls = 0;
    const s = source({
      fetch: async (input, init) => {
        if ((calls += 1) === 2) mock.limited = 100;
        return fetch(input, init);
      },
    });
    expect(await pull(h, s)).toHaveLength(1);
    expect(mock.requests).toHaveLength(5);
    expect(h.logs.join()).toContain('stopped early');
  });

  it('spaces requests within its own budget', async () => {
    mock = await startMockTwenty({ jobHeartbeats: heartbeats([1, 2, 3].map((n) => beat(`r${n}`, `fn${n}`, at(`0${n}:00`)))) });
    await pull(fixedClock({ ...onlyHeartbeats, pageSize: 1 }), source({ requestsPerMinute: 2 }));
    expect(slept.length).toBe(1);
    expect(slept[0]).toBeGreaterThan(55_000);
  });
});
