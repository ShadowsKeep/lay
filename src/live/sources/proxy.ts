/**
 * The optional forward proxy (builtin 'proxy', never on by default), for processes that cannot be
 * instrumented. It tunnels CONNECT and forwards absolute-URI http, and records host and port ONLY: no
 * path, method, header or byte of content. That proves a connection, not a call ('connect-only').
 * Loopback needs no password; any other bind requires the ingest token as the proxy password.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import * as http from 'node:http';
import * as net from 'node:net';
import type { Duplex } from 'node:stream';
import { normalizeHost, scrubError } from '../normalize.js';
import type { LiveSource, WireObservation } from '../types.js';

const DEFAULT_LISTEN = '127.0.0.1:4788';
const CLAIM_MS = 60_000;
const CONNECT_TIMEOUT_MS = 30_000;
/** Meant for this hop only; never passed on. */
const HOP_HEADERS = ['connection', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

interface Target {
  /** As given to the socket (no brackets). */
  host: string;
  port: number;
}

function parseAuthority(value: string, defaultPort?: number): Target | undefined {
  const m = /^(?:\[([0-9a-fA-F:.%]+)\]|([^:[\]/@\s]+))(?::(\d{1,5}))?$/.exec(value);
  if (!m) return undefined;
  const port = m[3] === undefined ? defaultPort : Number(m[3]);
  if (port === undefined || port > 65535) return undefined;
  return { host: (m[1] ?? m[2])!, port };
}

const isLoopback = (host: string): boolean => host === 'localhost' || host === '::1' || (net.isIPv4(host) && host.startsWith('127.'));

/** True when the "listen" option asks for an address other machines can reach. */
export function listensBeyondLoopback(listen: unknown): boolean {
  const address = typeof listen === 'string' ? parseAuthority(listen) : undefined;
  return address !== undefined && !isLoopback(address.host);
}

function forwardable(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = { ...headers };
  const named = String(headers.connection ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase());
  for (const name of [...HOP_HEADERS, ...named]) if (name) delete out[name];
  return out;
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

function authorized(header: string | undefined, token: string): boolean {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? '');
  if (!m) return false;
  const decoded = Buffer.from(m[1]!, 'base64').toString('utf8');
  const password = decoded.slice(decoded.indexOf(':') + 1);
  return timingSafeEqual(digest(password), digest(token));
}

export const proxySource: LiveSource = {
  name: 'proxy',
  description: 'Forward proxy recording host and port of outgoing connections (options: service, listen)',
  async start(ctx, sink) {
    const { service, listen = DEFAULT_LISTEN } = ctx.options;
    if (typeof service !== 'string' || !service) throw new Error('the proxy source needs options.service (who sends traffic through it)');
    const address = typeof listen === 'string' ? parseAuthority(listen) : undefined;
    if (!address) throw new Error('the proxy source needs options.listen as "host:port"');
    const open = isLoopback(address.host);
    const token = open ? undefined : ctx.env(ctx.config.tokenEnv ?? 'LAY_TOKEN');
    if (!open && !token) {
      throw new Error(`a proxy on ${address.host} is reachable from other machines: set ${ctx.config.tokenEnv ?? 'LAY_TOKEN'} and use it as the proxy password`);
    }

    const sockets = new Set<Duplex>();
    const track = <T extends Duplex>(socket: T): T => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      return socket;
    };
    let listening = 0;
    let stopped = false;

    const record = (target: Target, error?: unknown): void => {
      const host = normalizeHost(target.host.includes(':') ? `[${target.host}]` : target.host);
      if (!host || stopped) return;
      const observation: WireObservation = {
        ts: ctx.now().toISOString(),
        source: { collector: 'proxy', service },
        kind: 'connect',
        host,
        port: target.port,
        ok: error === undefined,
        count: 1,
      };
      const code = error === undefined ? undefined : scrubError(error);
      if (code !== undefined) observation.error = code;
      sink.observe([observation]);
    };
    const toItself = (target: Target): boolean => target.port === listening && (isLoopback(target.host) || target.host === address.host);
    const allowed = (req: http.IncomingMessage): boolean => !token || authorized(req.headers['proxy-authorization'], token);
    const challenge = { 'proxy-authenticate': 'Basic realm="lay"' };

    const server = http.createServer((req, res) => {
      req.on('error', () => {});
      res.on('error', () => {});
      if (!allowed(req)) {
        res.writeHead(407, challenge).end();
        return;
      }
      // A proxy request names a whole URL. Anything else is someone browsing to the proxy.
      const m = /^http:\/\/(?:[^/?#@]*@)?([^/?#]+)([^#]*)/i.exec(req.url ?? '');
      const target = m ? parseAuthority(m[1]!, 80) : undefined;
      if (!m || !target || toItself(target)) {
        res.writeHead(400, { 'content-type': 'text/plain' }).end('this is lay\'s forward proxy; it takes proxy requests only\n');
        return;
      }
      const headers = forwardable(req.headers);
      headers.host = m[1]!;
      let answered = false;
      let upstream: http.ClientRequest;
      try {
        upstream = http.request({ host: target.host, port: target.port, method: req.method, path: m[2]!.startsWith('/') ? m[2]! : `/${m[2]!}`, headers });
      } catch {
        res.writeHead(400).end();
        return;
      }
      upstream.on('socket', track);
      upstream.on('response', (response) => {
        answered = true;
        record(target);
        res.writeHead(response.statusCode ?? 502, forwardable(response.headers));
        response.on('error', () => res.destroy());
        response.pipe(res);
      });
      upstream.on('error', (error) => {
        if (answered) return res.destroy();
        answered = true;
        record(target, error);
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      res.on('close', () => {
        if (!res.writableFinished) upstream.destroy();
      });
      req.pipe(upstream);
    });

    server.on('connection', track);
    server.on('connect', (req: http.IncomingMessage, client: Duplex, head: Buffer) => {
      client.on('error', () => client.destroy());
      const refuse = (line: string, extra = ''): void => {
        client.end(`HTTP/1.1 ${line}\r\n${extra}content-length: 0\r\nconnection: close\r\n\r\n`);
      };
      if (!allowed(req)) return refuse('407 Proxy Authentication Required', `proxy-authenticate: ${challenge['proxy-authenticate']}\r\n`);
      const target = parseAuthority(req.url ?? '');
      if (!target || !target.port || toItself(target)) return refuse('400 Bad Request');

      let connected = false;
      const upstream = track(net.connect({ host: target.host, port: target.port }));
      upstream.setTimeout(CONNECT_TIMEOUT_MS, () => upstream.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
      upstream.on('connect', () => {
        connected = true;
        upstream.setTimeout(0);
        record(target);
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', (error) => {
        if (connected) return void client.destroy();
        record(target, error);
        refuse('502 Bad Gateway');
      });
      client.on('close', () => upstream.destroy());
    });

    server.on('clientError', (_error, socket) => socket.destroy());

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address.port, address.host, () => {
        server.off('error', reject);
        server.on('error', (error) => ctx.log(`proxy: ${error.message}`));
        resolve();
      });
    });
    listening = (server.address() as net.AddressInfo).port;
    ctx.log(`proxy listening on ${address.host.includes(':') ? `[${address.host}]` : address.host}:${listening} (host and port of connections only)`);

    let claimedTo = ctx.now().toISOString();
    const claim = (): void => {
      const to = ctx.now().toISOString();
      sink.claim({ collector: 'proxy', service, sees: ['connect'], completeness: 'connect-only', from: claimedTo, to });
      claimedTo = to;
    };
    const timer = setInterval(claim, CLAIM_MS);
    timer.unref();

    let closing: Promise<void> | undefined;
    const stop = (): Promise<void> =>
      (closing ??= new Promise<void>((resolve) => {
        clearInterval(timer);
        claim();
        stopped = true;
        ctx.signal?.removeEventListener('abort', abort);
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }));
    const abort = (): void => void stop();
    if (ctx.signal?.aborted) await stop();
    else ctx.signal?.addEventListener('abort', abort, { once: true });
    return stop;
  },
};
