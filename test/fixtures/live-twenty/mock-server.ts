/**
 * A Twenty stand-in on 127.0.0.1 for the 'twenty' live source: POST /graphql (record queries with inline
 * filters, cursor pagination) and POST /metadata (function log subscription over server-sent events).
 * Errors are shaped as Twenty shapes them: HTTP 200 with errors[].extensions.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CoverageClaim, LiveSink, LiveSourceContext, WireObservation } from '../../../src/live/types.js';
import type { SystemModel } from '../../../src/system/types.js';

export const KEY = 'test-api-key-abc123';

export type Row = Record<string, unknown> & { id: string };

export interface MockObject {
  /** Fields the schema has (id is implicit). */
  fields: string[];
  rows: Row[];
}

export interface MockRequest {
  path: string;
  authorization: string;
  query: string;
  variables: Record<string, unknown>;
}

export interface Mock {
  url: string;
  objects: Record<string, MockObject>;
  requests: MockRequest[];
  /** Queries selecting which plural, in order. */
  asked(): string[];
  /** Return whole records, not only the selected fields (a careless server). */
  leak: boolean;
  /** How the key is refused: as Twenty does (200 + errors) or as a proxy would (401). */
  authStyle: 'graphql' | 'http';
  /** The next n queries are throttled with Twenty's GraphQL error. */
  limited: number;
  /** The next n queries get HTTP 429 with this Retry-After. */
  tooMany: number;
  retryAfter: string;
  forbidden: Set<string>;
  /** Subscription field this server has. */
  subscriptionField: string;
  subscriptionRefusal?: 'FORBIDDEN' | 'UNAUTHENTICATED';
  /** Open log subscriptions by universalIdentifier. */
  streams: Map<string, ServerResponse>;
  emit(functionId: string, logs: string): void;
  ping(functionId: string): void;
  close(): Promise<void>;
}

const QUERY =
  /\{ (\w+)\(first: (\d+)(, after: \$after)?, filter: \{and: \[(.*)\]\}, orderBy: \[\{(\w+): (\w+)\}\]\) \{ edges \{ node \{ (.*) \} \} pageInfo \{ hasNextPage endCursor \} \} \}$/;

const cursorOf = (row: Row): string => Buffer.from(JSON.stringify({ id: row.id })).toString('base64');

async function body(request: IncomingMessage): Promise<{ query: string; variables: Record<string, unknown> }> {
  let text = '';
  for await (const chunk of request) text += chunk;
  return JSON.parse(text) as { query: string; variables: Record<string, unknown> };
}

function json(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
}

const failure = (message: string, code: string, extra: Record<string, unknown> = {}): unknown => ({
  data: null,
  errors: [{ message, extensions: { code, ...extra } }],
});

export async function startMockTwenty(objects: Record<string, MockObject> = {}): Promise<Mock> {
  const mock: Mock = {
    url: '',
    objects,
    requests: [],
    asked: () => mock.requests.filter((r) => r.path === '/graphql').map((r) => QUERY.exec(r.query)?.[1] ?? '?'),
    leak: false,
    authStyle: 'graphql',
    limited: 0,
    tooMany: 0,
    retryAfter: '2',
    forbidden: new Set(),
    subscriptionField: 'logicFunctionLogs',
    streams: new Map(),
    emit(functionId, logs) {
      mock.streams.get(functionId)?.write(`event: next\ndata: ${JSON.stringify({ data: { [mock.subscriptionField]: { logs } } })}\n\n`);
    },
    ping(functionId) {
      mock.streams.get(functionId)?.write(':\n\n');
    },
    async close() {
      for (const stream of mock.streams.values()) stream.destroy();
      mock.streams.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };

  const records = (response: ServerResponse, query: string, variables: Record<string, unknown>): void => {
    const match = QUERY.exec(query);
    if (!match) return json(response, 200, failure('Syntax Error', 'GRAPHQL_PARSE_FAILED'));
    const [, plural, first, , filter, orderField, direction, selection] = match as unknown as string[];
    const object = mock.objects[plural!];
    if (!object) return json(response, 200, failure(`Cannot query field "${plural}" on type "Query".`, 'GRAPHQL_VALIDATION_FAILED'));
    if (mock.forbidden.has(plural!)) return json(response, 200, failure('This role cannot read this object', 'FORBIDDEN'));
    const selected = selection!.replace(/\{[^}]*\}/g, '').split(/\s+/).filter(Boolean);
    const unknown = selected.find((f) => f !== 'id' && !object.fields.includes(f));
    if (unknown) return json(response, 200, failure(`Cannot query field "${unknown}" on type "Record".`, 'GRAPHQL_VALIDATION_FAILED'));

    const gte = /\{(\w+): \{gte: "([^"]+)"\}\}/.exec(filter!)!;
    const lte = /\{(\w+): \{lte: "([^"]+)"\}\}/.exec(filter!)!;
    const onlyApplications = filter!.includes('{updatedBy: {source: {in: [APPLICATION]}}}');
    const time = (row: Row): number => Date.parse(String(row[orderField!]));
    const matching = object.rows
      .filter((row) => time(row) >= Date.parse(gte[2]!) && time(row) <= Date.parse(lte[2]!))
      // A careless server ignores the actor filter.
      .filter((row) => !onlyApplications || mock.leak || (row.updatedBy as { source?: string })?.source === 'APPLICATION')
      .sort((a, b) => (direction === 'AscNullsLast' ? time(a) - time(b) : time(b) - time(a)));
    const after = variables.after as string | undefined;
    const start = after === undefined ? 0 : matching.findIndex((row) => cursorOf(row) === after) + 1;
    const page = matching.slice(start, start + Number(first));
    const node = (row: Row): unknown => (mock.leak ? row : Object.fromEntries(selected.map((f) => [f, row[f]])));
    json(response, 200, {
      data: {
        [plural!]: {
          edges: page.map((row) => ({ node: node(row), cursor: cursorOf(row) })),
          pageInfo: {
            hasNextPage: start + page.length < matching.length,
            endCursor: page.length > 0 ? cursorOf(page[page.length - 1]!) : null,
          },
        },
      },
    });
  };

  const subscribe = (response: ServerResponse, query: string, variables: Record<string, unknown>): void => {
    if (mock.subscriptionRefusal) return json(response, 200, failure('refused', mock.subscriptionRefusal));
    const field = /\) \{ (\w+)\(input: \$input\)/.exec(query)?.[1];
    if (field !== mock.subscriptionField) {
      return json(response, 200, failure(`Cannot query field "${field}" on type "Subscription".`, 'GRAPHQL_VALIDATION_FAILED'));
    }
    const id = (variables.input as { universalIdentifier: string }).universalIdentifier;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(':\n\n');
    mock.streams.set(id, response);
    response.on('close', () => {
      if (mock.streams.get(id) === response) mock.streams.delete(id);
    });
  };

  const server = createServer((request, response) => {
    void (async () => {
      const { query, variables } = await body(request);
      const authorization = String(request.headers.authorization ?? '');
      mock.requests.push({ path: request.url ?? '', authorization, query, variables });
      if (authorization !== `Bearer ${KEY}`) {
        if (mock.authStyle === 'http') return json(response, 401, { message: 'Unauthorized' });
        return json(response, 200, failure(`Token invalid: ${authorization}`, 'UNAUTHENTICATED'));
      }
      if (request.url === '/metadata') return subscribe(response, query, variables);
      if (request.url !== '/graphql') return json(response, 404, { message: 'not found' });
      if (mock.tooMany > 0) {
        mock.tooMany -= 1;
        return json(response, 429, { message: 'Too Many Requests' }, { 'retry-after': mock.retryAfter });
      }
      if (mock.limited > 0) {
        mock.limited -= 1;
        return json(response, 200, failure('Limit reached (100 tokens per 60000 ms)', 'BAD_USER_INPUT', { subCode: 'LIMIT_REACHED' }));
      }
      records(response, query, variables);
    })().catch(() => response.destroy());
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return mock;
}

export interface Harness {
  ctx: LiveSourceContext;
  sink: LiveSink;
  logs: string[];
  /** Claims made through ctx.claim (pull) and sink.claim (start). */
  claims: CoverageClaim[];
  observed: WireObservation[];
  state: Map<string, string>;
  env: Record<string, string>;
  /** Everything the source emitted or stored, as one string. */
  everything(): string;
}

export function harness(
  url: string,
  options: Record<string, unknown> = {},
  extra: { now?: () => Date; system?: SystemModel; env?: Record<string, string> } = {},
): Harness {
  const env = extra.env ?? { LAY_TWENTY_URL: url, LAY_TWENTY_KEY: KEY };
  const h: Harness = {
    logs: [],
    claims: [],
    observed: [],
    state: new Map(),
    env,
    everything: () => JSON.stringify([h.observed, h.claims, [...h.state], h.logs]),
    ctx: {
      root: 'C:/nowhere',
      config: {},
      options,
      // Never process.env: a test must not be able to reach a real server.
      env: (name) => env[name],
      log: (message) => h.logs.push(message),
      now: extra.now ?? (() => new Date()),
      claim: (claim) => h.claims.push(claim),
      getState: (key) => h.state.get(key),
      setState: (key, value) => void h.state.set(key, value),
      ...(extra.system ? { getSystem: async () => extra.system } : {}),
    },
    sink: {
      observe: (observations) => void h.observed.push(...observations),
      claim: (claim) => h.claims.push(claim),
    },
  };
  return h;
}

/** Apps "website" and "processes" with their functions, as the twenty pack would describe them. */
export function twentySystem(): SystemModel {
  const node = (id: string, kind: string, name: string, parent?: string, attrs?: Record<string, string | string[]>) => ({
    id,
    kind,
    name,
    pack: 'twenty',
    ...(parent ? { parent } : {}),
    ...(attrs ? { attrs } : {}),
  });
  const nodes = [
    node('twenty:app:shop', 'app', 'shop', undefined, { displayName: 'Shop App' }),
    node('twenty:function:shop/intake-orders', 'function', 'intake-orders', 'twenty:app:shop', { universalIdentifier: 'uid-intake-orders' }),
    node('twenty:function:shop/sync', 'function', 'sync', 'twenty:app:shop', { universalIdentifier: 'uid-shop-sync' }),
    node('twenty:app:billing', 'app', 'billing'),
    node('twenty:function:billing/invoice', 'function', 'invoice', 'twenty:app:billing', { universalIdentifier: 'uid-invoice' }),
    node('twenty:function:billing/sync', 'function', 'sync', 'twenty:app:billing', { universalIdentifier: 'uid-billing-sync' }),
    node('twenty:object:shopErrorLog', 'object', 'shopErrorLog', undefined, { namePlural: 'shopErrorLogs' }),
    node('twenty:object:parcel', 'object', 'parcel'),
  ];
  const link = (from: string, to: string) => ({
    id: `defines|${from}|${to}`,
    kind: 'defines',
    from,
    to,
    pack: 'twenty',
    evidence: [],
    confidence: 'declared',
  });
  return { nodes, links: [link('twenty:app:shop', 'twenty:object:shopErrorLog')] } as unknown as SystemModel;
}

export async function waitFor(condition: () => boolean, what = 'condition', timeoutMs = 8000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
