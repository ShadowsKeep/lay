/**
 * Model Context Protocol, tools only, as newline-delimited JSON-RPC (stdio). A "dual-era" server:
 *  - 2026-07-28: no handshake; every request carries its version and the client's capabilities in
 *    params._meta, and server/discover lists what is served;
 *  - 2025-11-25 and earlier: the initialize handshake. JSON-RPC batches are accepted because 2025-03-26
 *    requires it of a server that says it speaks that revision.
 */
import { VERSION } from '../version.js';
import { clean } from './shape.js';

export const MODERN_VERSION = '2026-07-28';
export const LEGACY_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const SUPPORTED_VERSIONS: readonly string[] = [MODERN_VERSION, ...LEGACY_VERSIONS];

const META = 'io.modelcontextprotocol/';
const SERVER_INFO = { name: 'lay', version: VERSION };
const CACHE = { ttlMs: 3_600_000, cacheScope: 'private' };
const MAX_BATCH = 50;
const PROGRESS_GAP_MS = 100;

export interface CallContext {
  signal: AbortSignal;
  /** Present when the client asked for progress. */
  progress?: (message: string) => void;
}

export interface ToolHost {
  instructions: string;
  tools: readonly object[];
  has(name: string): boolean;
  /** True when a running call is to be stopped at shutdown rather than waited for. */
  stoppable(name: string): boolean;
  call(name: string, args: Record<string, unknown>, context: CallContext): Promise<{ text: string; isError: boolean }>;
}

type Id = string | number;

interface Reply {
  jsonrpc: '2.0';
  id: Id | null;
  result?: object;
  error?: { code: number; message: string; data?: unknown };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isId = (v: unknown): v is Id => typeof v === 'string' || typeof v === 'number';
const ok = (id: Id, result: object): Reply => ({ jsonrpc: '2.0', id, result });
const failure = (id: Id | null, code: number, message: string, data?: unknown): Reply => ({
  jsonrpc: '2.0',
  id,
  error: { code, message, ...(data === undefined ? {} : { data }) },
});

export class Connection {
  /** Set by initialize: requests without _meta are then served the old way. */
  private initialized = false;
  private readonly running = new Map<string, { controller: AbortController; tool: string }>();
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly host: ToolHost,
    private readonly write: (text: string) => void,
  ) {}

  private send(message: unknown): void {
    // JSON.stringify leaves U+2028 and U+2029 as they are, and some line readers split on them
    this.write(`${JSON.stringify(message).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}\n`);
  }

  /** One line of input. */
  receive(line: string): void {
    const text = line.trim();
    if (!text) return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.send(failure(null, -32700, 'Parse error'));
      return;
    }
    const batch = Array.isArray(message) ? (message as unknown[]) : undefined;
    if (batch && (batch.length === 0 || batch.length > MAX_BATCH)) {
      this.send(failure(null, -32600, `Invalid request: a batch holds 1 to ${MAX_BATCH} messages`));
      return;
    }
    const replies = (batch ?? [message]).map((m) => {
      try {
        return Promise.resolve(this.handle(m));
      } catch {
        // no message may end the server
        return Promise.resolve(failure(isObject(m) && isId(m.id) ? m.id : null, -32603, 'Internal error'));
      }
    });
    const done: Promise<void> = Promise.all(replies)
      .then((list) => {
        const out = list.filter((r) => r !== undefined);
        if (out.length) this.send(batch ? out : out[0]);
      })
      .finally(() => this.pending.delete(done));
    this.pending.add(done);
  }

  /** The input ended: stop what may be long, then wait for the answers still to be written. */
  async close(): Promise<void> {
    for (const { controller, tool } of this.running.values()) if (this.host.stoppable(tool)) controller.abort();
    await Promise.allSettled([...this.pending]);
  }

  private handle(message: unknown): Reply | undefined | Promise<Reply | undefined> {
    if (!isObject(message) || message.jsonrpc !== '2.0') return failure(null, -32600, 'Invalid request');
    const { method, id, params } = message;
    if (typeof method !== 'string') {
      // a response: lay sends no requests, so there is nothing to match one with
      if ('result' in message || 'error' in message) return undefined;
      return failure(null, -32600, 'Invalid request: no method');
    }
    if (!('id' in message)) {
      // a notification is never answered
      // only an id is turned into a key: stringifying whatever else was sent can overflow the stack
      if (method === 'notifications/cancelled' && isObject(params) && isId(params.requestId)) this.running.get(JSON.stringify(params.requestId))?.controller.abort();
      return undefined;
    }
    if (!isId(id)) return failure(null, -32600, 'Invalid request: id must be a string or a number');
    return this.request(id, method, isObject(params) ? params : {});
  }

  private initialize(id: Id, params: Record<string, unknown>): Reply {
    const asked = params.protocolVersion;
    if (typeof asked !== 'string') return failure(id, -32602, 'Invalid params: protocolVersion is missing');
    this.initialized = true;
    return ok(id, {
      protocolVersion: LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: this.host.instructions,
    });
  }

  private request(id: Id, method: string, params: Record<string, unknown>): Reply | Promise<Reply | undefined> {
    if (method === 'initialize') return this.initialize(id, params);
    const meta = isObject(params._meta) ? params._meta : {};
    const version = meta[`${META}protocolVersion`];
    const stateless = version !== undefined;
    if (stateless) {
      if (typeof version !== 'string' || !SUPPORTED_VERSIONS.includes(version)) {
        // String() of an object or a deeply nested array throws
        const requested = typeof version === 'string' ? clean(version, 40) : typeof version;
        return failure(id, -32022, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested });
      }
      if (!isObject(meta[`${META}clientCapabilities`])) return failure(id, -32602, `Invalid params: _meta is missing ${META}clientCapabilities`);
    } else if (method === 'ping') {
      return ok(id, {});
    } else if (!this.initialized) {
      return failure(id, -32602, `Invalid params: send _meta ${META}protocolVersion with each request, or initialize first`);
    }
    /** 2026-07-28 results say what they are and who sent them. */
    const wrap = (result: object): object => (stateless ? { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: SERVER_INFO } } : result);

    if (method === 'server/discover' && stateless) {
      return ok(id, wrap({ supportedVersions: SUPPORTED_VERSIONS, capabilities: { tools: {} }, instructions: this.host.instructions, ...CACHE }));
    }
    if (method === 'tools/list') {
      if (params.cursor !== undefined) return failure(id, -32602, 'Invalid params: unknown cursor');
      return ok(id, wrap({ tools: this.host.tools, ...(stateless ? CACHE : {}) }));
    }
    if (method !== 'tools/call') return failure(id, -32601, 'Method not found');

    const { name, arguments: args = {} } = params;
    if (typeof name !== 'string' || !isObject(args)) return failure(id, -32602, 'Invalid params: tools/call takes a name and an arguments object');
    if (!this.host.has(name)) return failure(id, -32602, `Unknown tool: ${clean(name, 80)}`);
    const key = JSON.stringify(id);
    if (this.running.has(key)) return failure(id, -32600, 'Invalid request: this id is still in use');
    const controller = new AbortController();
    this.running.set(key, { controller, tool: name });

    const context: CallContext = { signal: controller.signal };
    const token = meta.progressToken;
    let finished = false;
    if (typeof token === 'string' || typeof token === 'number') {
      let progress = 0;
      let last = 0;
      context.progress = (message) => {
        if (finished || controller.signal.aborted || Date.now() - last < PROGRESS_GAP_MS) return;
        last = Date.now();
        this.send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++progress, message: clean(message, 200) } });
      };
    }
    return this.host
      .call(name, args, context)
      .then(
        ({ text, isError }) => ok(id, wrap({ content: [{ type: 'text', text }], isError })),
        () => failure(id, -32603, 'Internal error'),
      )
      .then((reply) => (controller.signal.aborted ? undefined : reply))
      .finally(() => {
        finished = true;
        this.running.delete(key);
      });
  }
}
