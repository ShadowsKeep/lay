/** OTLP/HTTP trace parsing: both semantic-convention generations, protobuf, privacy and bad input. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sanitizeObservation } from '../src/live/normalize.js';
import { decodeProtobuf, otlpDecoder, otlpSource } from '../src/live/sources/otlp.js';
import type { WireObservation } from '../src/live/types.js';

const NOW = '2026-12-12T12:00:00.000Z';
const load = (name: string): any => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/live-logs/${name}`, import.meta.url)), 'utf8'));
const stable = load('otlp-stable.json');
const legacy = load('otlp-legacy.json');
const TRACE = '5b8efff798038103d269b633813fc60c';

// ------------------------------------------------------------- a minimal protobuf writer

const varint = (value: bigint): number[] => {
  let v = BigInt.asUintN(64, value);
  const out: number[] = [];
  do {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    out.push(v ? byte | 0x80 : byte);
  } while (v);
  return out;
};
const tag = (field: number, wire: number): number[] => varint(BigInt(field * 8 + wire));
const len = (field: number, body: number[] | Buffer): number[] => [...tag(field, 2), ...varint(BigInt(body.length)), ...body];
const string = (field: number, value: string): number[] => len(field, Buffer.from(value, 'utf8'));
const fixed64 = (field: number, value: bigint): number[] => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(value);
  return [...tag(field, 1), ...b];
};
const anyValue = (value: any): number[] => {
  if (value.stringValue !== undefined) return string(1, value.stringValue);
  if (value.intValue !== undefined) return [...tag(3, 0), ...varint(BigInt(value.intValue))];
  return [];
};
const keyValue = (kv: any): number[] => [...string(1, kv.key), ...len(2, anyValue(kv.value))];
const kinds: Record<string, number> = { SPAN_KIND_SERVER: 2, SPAN_KIND_CLIENT: 3 };
const spanBytes = (span: any): number[] => [
  ...len(1, Buffer.from(span.traceId, 'hex')),
  ...len(2, Buffer.from(span.spanId, 'hex')),
  ...(span.parentSpanId ? len(4, Buffer.from(span.parentSpanId, 'hex')) : []),
  ...string(5, span.name ?? ''),
  ...tag(6, 0),
  ...varint(BigInt(kinds[span.kind] ?? span.kind)),
  ...fixed64(7, BigInt(span.startTimeUnixNano)),
  ...fixed64(8, BigInt(span.endTimeUnixNano)),
  ...(span.attributes ?? []).flatMap((kv: any) => len(9, keyValue(kv))),
  ...(span.events ?? []).flatMap((e: any) => len(11, [...string(2, e.name), ...e.attributes.flatMap((kv: any) => len(3, keyValue(kv)))])),
  ...(span.status ? len(15, [...(span.status.message ? string(2, span.status.message) : []), ...tag(3, 0), ...varint(BigInt(span.status.code))]) : []),
  ...tag(16, 5),
  ...[1, 0, 0, 0], // flags (fixed32), skipped
];
const encode = (body: any): Buffer =>
  Buffer.from(
    body.resourceSpans.flatMap((r: any) =>
      len(1, [
        ...len(1, r.resource.attributes.flatMap((kv: any) => len(1, keyValue(kv)))),
        ...r.scopeSpans.flatMap((s: any) => len(2, [...len(1, string(1, s.scope.name)), ...s.spans.flatMap((sp: any) => len(2, spanBytes(sp)))])),
      ]),
    ),
  );

// ------------------------------------------------------------- tests

const by = (observations: WireObservation[], spanId: string): WireObservation => observations.find((o) => o.spanId === spanId)!;

describe('OTLP: stable semantic conventions', () => {
  const result = otlpDecoder.parseTraces(stable, { now: NOW });

  it('keeps HTTP client and server spans only', () => {
    expect(result.observations.map((o) => `${o.source.service} ${o.kind}`)).toEqual(['storefront http-out', 'crm http-in', 'crm http-in']);
    expect(result.rejected).toBe(0);
  });

  it('reads the call from the client side', () => {
    expect(by(result.observations, 'aaaaaaaaaaaaaaaa')).toEqual({
      ts: '2026-12-12T10:00:00.000Z',
      source: { collector: 'otlp', service: 'storefront' },
      kind: 'http-out',
      method: 'GET',
      scheme: 'https',
      host: 'crm.example.com',
      port: 443,
      path: '/rest/people/:id',
      status: 200,
      durationMs: 40,
      ok: true,
      traceId: TRACE,
      spanId: 'aaaaaaaaaaaaaaaa',
      count: 1,
    });
  });

  it('reads the server side with its route, sender and calling service', () => {
    const server = by(result.observations, 'bbbbbbbbbbbbbbbb');
    expect(server).toMatchObject({ kind: 'http-in', host: 'crm.example.com', port: 443, path: '/rest/people/:id', route: '/rest/people/:id', durationMs: 30, parentSpanId: 'aaaaaaaaaaaaaaaa' });
    expect(server.attrs).toEqual({ caller: 'stripe', peer: 'storefront' });
  });

  it('takes a failure from the status code, never from the message', () => {
    const failed = by(result.observations, 'eeeeeeeeeeeeeeee');
    expect(failed).toMatchObject({ method: 'POST', path: '/orders/:id', status: 500, ok: false });
    expect(failed.error).toBeUndefined();
  });

  it('claims lower-bound coverage per service over the spans it saw', () => {
    expect(result.claims).toEqual([
      { collector: 'otlp', service: 'crm', sees: ['http-in'], completeness: 'lower-bound', from: '2026-12-12T10:00:00.005Z', to: '2026-12-12T10:00:00.101Z' },
      { collector: 'otlp', service: 'storefront', sees: ['http-out'], completeness: 'lower-bound', from: '2026-12-12T10:00:00.000Z', to: '2026-12-12T10:00:00.040Z' },
    ]);
  });
});

describe('OTLP: pre-1.20 names', () => {
  const result = otlpDecoder.parseTraces(legacy, { now: NOW });

  it('reads http.url, http.target, net.* and Django routes', () => {
    expect(by(result.observations, '1111111111111111')).toMatchObject({
      kind: 'http-out',
      method: 'POST',
      scheme: 'http',
      host: 'billing.internal',
      port: 8080,
      path: '/v1/invoices',
      status: 201,
      ok: true,
    });
    expect(by(result.observations, '2222222222222222')).toMatchObject({ host: 'search.internal', port: 9200, path: '/search', ok: false, error: 'error' });
    const server = by(result.observations, '3333333333333333');
    expect(server).toMatchObject({ kind: 'http-in', host: 'api.example.com', port: 8000, path: '/users/:id', route: '/users/:email', status: 404, ok: true });
    expect(server.attrs).toEqual({ caller: 'cli' });
  });

  it('counts a span it cannot place as rejected', () => {
    expect(result.observations).toHaveLength(3);
    expect(result.rejected).toBe(1);
  });
});

describe('OTLP: privacy', () => {
  it.each([
    ['stable', stable],
    ['legacy', legacy],
  ])('keeps no query, credential, identifier, message or client address (%s)', (_name, body) => {
    const { observations, claims } = otlpDecoder.parseTraces(body, { now: NOW });
    expect(JSON.stringify([observations, claims])).not.toMatch(/SECRET|jane@|8f14e45f|12345|203\.0\.113|\?/);
    for (const observation of observations) {
      const sanitized = sanitizeObservation(observation, { now: NOW });
      expect(sanitized.ok).toBe(true);
      if (sanitized.ok) expect([sanitized.value.path, sanitized.value.route, sanitized.value.host]).toEqual([observation.path, observation.route, observation.host]);
    }
  });
});

describe('OTLP: protobuf', () => {
  const bytes = encode(stable);

  it('decodes to the same observations and claims as JSON', () => {
    const decoded = otlpDecoder.parseTraces(otlpDecoder.decodeProtobuf(bytes), { now: NOW });
    expect(decoded).toEqual(otlpDecoder.parseTraces(stable, { now: NOW }));
  });

  it('does not decode values it has no use for', () => {
    expect(JSON.stringify(decodeProtobuf(bytes))).not.toMatch(/SECRET_(BEARER|USER|TABLE|HOSTNAME|EXCEPTION|STATUS)/);
  });

  it('accepts an empty request and reads a plain Uint8Array view', () => {
    expect(decodeProtobuf(new Uint8Array(0))).toEqual({ resourceSpans: [] });
    const padded = new Uint8Array(bytes.length + 8);
    padded.set(bytes, 4);
    expect(decodeProtobuf(padded.subarray(4, 4 + bytes.length))).toEqual(decodeProtobuf(bytes));
  });

  it.each([
    ['truncated', bytes.subarray(0, bytes.length - 3)],
    ['a length past the end', Buffer.from([0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f])],
    ['an endless varint', Buffer.alloc(64, 0xff)],
    ['field number 0', Buffer.from([0x00, 0x00])],
    ['a group wire type', Buffer.from([0x13])],
    ['the wrong wire type for resource_spans', Buffer.from([0x08, 0x01])],
    ['text', Buffer.from('{"resourceSpans":[]}')],
  ])('throws on %s', (_name, input) => {
    expect(() => decodeProtobuf(input)).toThrow(/malformed OTLP protobuf/);
  });

  it('either decodes or throws on damaged input, quickly', () => {
    let seed = 1;
    const random = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const started = Date.now();
    for (let i = 0; i < 3000; i++) {
      const damaged = Buffer.from(bytes);
      for (let j = 0; j <= random(4); j++) damaged[random(damaged.length)] = random(256);
      try {
        otlpDecoder.parseTraces(decodeProtobuf(damaged.subarray(0, 1 + random(damaged.length))), { now: NOW });
      } catch (error) {
        expect((error as Error).message).toMatch(/malformed OTLP protobuf/);
      }
    }
    expect(Date.now() - started).toBeLessThan(20_000);
  });
});

describe('OTLP: bad JSON bodies', () => {
  it('throws on a body that is not an object, and tolerates junk inside one', () => {
    expect(() => otlpDecoder.parseTraces(null, { now: NOW })).toThrow();
    expect(() => otlpDecoder.parseTraces([], { now: NOW })).toThrow();
    const junk = { resourceSpans: [null, 1, { resource: 'x', scopeSpans: [null, { spans: [null, 'x', { kind: 2 }, { kind: 3, attributes: 'x' }] }] }] };
    expect(otlpDecoder.parseTraces(junk, { now: NOW })).toEqual({ observations: [], claims: [], rejected: 0 });
  });

  it('describes itself as a source that runs nothing', async () => {
    const lines: string[] = [];
    const stop = await otlpSource.start!({ log: (m: string) => lines.push(m) } as never, {} as never);
    await stop();
    expect(otlpSource.name).toBe('otlp');
    expect(lines.join()).toContain('/v1/traces');
  });
});
