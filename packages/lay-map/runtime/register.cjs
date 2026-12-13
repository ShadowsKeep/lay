'use strict';
// lay live: Node preload. Records which HTTP calls and requests actually happen, without bodies, headers,
// query strings or user data. Load it at run time only; never import it from application code:
//
//   node --require "<absolute path with forward slashes>/register.cjs" server.js
//
// (`lay live env` prints the NODE_OPTIONS line, `lay live run -- <cmd>` sets it for one command.)
// Settings: LAY_URL, LAY_TOKEN, LAY_SERVICE, LAY_FILE, LAY_SAMPLE, LAY_DISABLE, LAY_DEBUG. See
// README-runtime.md. It only listens on node:diagnostics_channel: it never touches your requests.

(function layRegister() {
  const GUARD = Symbol.for('lay.live.register');
  if (globalThis[GUARD] || process.env.LAY_DISABLE === '1') return;
  globalThis[GUARD] = true;
  try {
    start(process.env);
  } catch (error) {
    if (process.env.LAY_DEBUG === '1') {
      try {
        process.stderr.write(`[lay] capture is off: ${(error && error.message) || 'failed to start'}\n`);
      } catch {
        /* a preload must never break the process */
      }
    }
  }
})();

function start(env) {
  if (isPackageManager(process.argv[1])) return; // npm, pnpm, yarn: not the app. Their children load this again.

  const dc = require('node:diagnostics_channel');
  const fs = require('node:fs');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const http = require('node:http');
  const { AsyncLocalStorage } = require('node:async_hooks');
  const norm = require('./normalize.cjs');

  // These mirror LIVE_LIMITS and HEARTBEAT_MS of the contract (src/live/types.ts).
  const FLUSH_MS = 1000;
  const BATCH = 200;
  const QUEUE = 1000;
  const HEARTBEAT_MS = 60_000;
  const EXIT_TIMEOUT_MS = 250;
  const SEND_TIMEOUT_MS = 5000;
  const INGEST_PATH = '/api/live/ingest';

  const debugOn = env.LAY_DEBUG === '1';
  const debug = (message) => {
    if (!debugOn) return;
    try {
      process.stderr.write(`[lay] ${message}\n`);
    } catch {
      /* stderr closed */
    }
  };
  const hex = (bytes) => crypto.randomBytes(bytes).toString('hex');

  // Worker threads have no script of their own: they report under the name the main thread found.
  const threads = require('node:worker_threads');
  const inherited = threads.isMainThread ? undefined : threads.getEnvironmentData('lay.live.service');
  const service = inherited || detectService(env, fs, path);
  threads.setEnvironmentData('lay.live.service', service);
  const instance = hex(6);
  const token = env.LAY_TOKEN || undefined;
  const file = env.LAY_FILE ? path.resolve(env.LAY_FILE) : undefined;
  const sample = parseSample(env.LAY_SAMPLE);
  const weight = sample > 0 && sample < 1 ? Math.max(1, Math.round(1 / sample)) : 1;
  const pick = () => sample >= 1 || Math.random() < sample;

  let endpoint;
  try {
    endpoint = new URL(String(env.LAY_URL || 'http://127.0.0.1:4777').replace(/\/+$/, '') + INGEST_PATH);
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('not http');
  } catch {
    if (!file) return debug('capture is off: LAY_URL is not an http(s) URL');
    endpoint = new URL('http://127.0.0.1:4777' + INGEST_PATH); // unused with LAY_FILE
  }
  const loopback = (host) => (host === 'localhost' || host === '::1' || host === '0.0.0.0' || /^127\./.test(host) ? 'loopback' : host);
  const collectorKey = `${loopback(norm.normalizeHost(endpoint.hostname))}:${endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80)}`;
  const isCollector = (host, port) => `${loopback(host || '')}:${port}` === collectorKey;

  const transport = endpoint.protocol === 'https:' ? require('node:https') : http;
  const agent = new transport.Agent({ keepAlive: false }); // our own: no app settings, no env proxy
  const OWN = Symbol('lay.own');
  let ownDepth = 0;

  // ------------------------------------------------------------------------------------------------
  // Delivery: a bounded queue, one request at a time, retried with the same batchId.
  // ------------------------------------------------------------------------------------------------

  const startedAt = new Date().toISOString();
  const queue = [];
  let dropped = 0;
  let lossyUntil = 0; // after losing events, do not claim completeness for one heartbeat interval
  let pending = null; // the batch being delivered
  let inflight = null; // the HTTP request carrying it
  let writing = false;
  let servedHttp = false;
  let lastSent = 0;
  let sentAny = false;
  let failures = 0;
  let retryAt = 0;
  let dnsFailed = false;
  let holding = false; // true while the exit flush keeps the process alive
  let finalDone = false;
  let scheduled = false;

  function push(observation) {
    queue.push(observation);
    finalDone = false;
    if (queue.length > QUEUE) {
      queue.shift();
      dropped++;
      lossyUntil = Date.now() + HEARTBEAT_MS;
    }
    if (queue.length >= BATCH && !scheduled) {
      scheduled = true;
      setImmediate(tick).unref();
    }
  }

  function takeBatch() {
    const batch = { batchId: hex(8), events: queue.splice(0, BATCH), dropped };
    dropped = 0;
    return batch;
  }

  function envelope(batch) {
    const now = Date.now();
    return JSON.stringify({
      v: 1,
      sentAt: new Date(now).toISOString(),
      batchId: batch.batchId,
      dropped: batch.dropped || undefined,
      reporter: {
        collector: 'node',
        service,
        instance,
        runtime: 'server',
        sees: servedHttp ? ['http-out', 'http-in'] : ['http-out'],
        completeness: sample < 1 || now < lossyUntil ? 'lower-bound' : 'exact',
        intervalMs: HEARTBEAT_MS,
        startedAt,
      },
      events: batch.events,
    });
  }

  function settled(result) {
    if (result === 'retry') {
      failures++;
      retryAt = Date.now() + Math.min(30_000, FLUSH_MS * 2 ** (failures - 1));
      return;
    }
    if (result === 'drop') lossyUntil = Date.now() + HEARTBEAT_MS;
    failures = 0;
    retryAt = 0;
    pending = null;
    lastSent = Date.now();
    sentAny = true;
    if (queue.length >= BATCH && !holding) setImmediate(tick).unref();
  }

  function deliver(batch, done) {
    if (file) appendLine(batch, done);
    else post(batch, done);
  }

  function appendLine(batch, done) {
    writing = true;
    fs.appendFile(file, envelope(batch) + '\n', (error) => {
      writing = false;
      if (error) debug(`cannot write LAY_FILE: ${error.code}`);
      done(error ? 'retry' : 'ok');
    });
  }

  function post(batch, done) {
    let over = false;
    let timer;
    const current = { req: null, after: [], abort: () => {} };
    const settle = (result) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      inflight = null;
      done(result);
      for (const next of current.after) next(result);
    };
    inflight = current;
    try {
      const body = Buffer.from(envelope(batch));
      const headers = { 'content-type': 'application/json', 'content-length': body.length };
      if (token) headers['x-lay-token'] = token;
      let req;
      ownDepth++;
      try {
        req = transport.request(endpoint, { method: 'POST', agent, headers });
        req[OWN] = true;
      } finally {
        ownDepth--;
      }
      current.req = req;
      current.abort = () => {
        req.destroy();
        settle('retry');
      };
      req.on('socket', (socket) => {
        if (!holding) socket.unref(); // never keep the application alive for telemetry
      });
      req.on('response', (res) => {
        dnsFailed = false;
        const status = res.statusCode;
        res.on('data', () => {});
        res.on('error', () => settle('retry'));
        res.on('end', () => {
          if (status >= 200 && status < 300) return settle('ok');
          debug(`collector answered ${status}`);
          settle(status === 429 || status >= 500 ? 'retry' : 'drop');
        });
      });
      req.on('error', (error) => {
        dnsFailed = error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN';
        debug(`collector unreachable: ${error.code || error.name}`);
        settle('retry');
      });
      timer = setTimeout(current.abort, holding ? EXIT_TIMEOUT_MS : SEND_TIMEOUT_MS);
      if (!holding) timer.unref();
      ownDepth++;
      try {
        req.end(body);
      } finally {
        ownDepth--;
      }
    } catch {
      settle('retry');
    }
  }

  function tick() {
    scheduled = false;
    try {
      const now = Date.now();
      if (inflight || writing || holding || now < retryAt) return;
      if (!pending && !queue.length && now - lastSent < HEARTBEAT_MS) return;
      if (!pending) pending = takeBatch();
      deliver(pending, settled);
    } catch (error) {
      debug(`flush failed: ${error && error.code}`);
    }
  }

  // beforeExit: the event loop is empty, so hold it open for at most EXIT_TIMEOUT_MS, once per batch of
  // new events. (LAY_FILE is written synchronously on 'exit' instead.) A process that neither lived one
  // flush interval nor saw any traffic says nothing at all. A lookup that failed is not tried again:
  // nothing can abort it, so it would delay the exit.
  function flushBeforeExit() {
    if (file || holding || dnsFailed || finalDone) return;
    if (!pending && !queue.length && !inflight && !sentAny) return;
    holding = true;
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      holding = false;
      finalDone = true;
      clearTimeout(guard);
    };
    const guard = setTimeout(() => {
      if (inflight) inflight.abort();
      finish();
    }, EXIT_TIMEOUT_MS);
    const step = () => {
      if (over) return;
      if (!pending) pending = takeBatch();
      post(pending, (result) => {
        settled(result);
        if (result === 'retry' || !queue.length) finish();
        else step();
      });
    };
    if (inflight) {
      if (inflight.req && inflight.req.socket) inflight.req.socket.ref();
      inflight.after.push((result) => (result === 'retry' ? finish() : step()));
    } else step();
  }

  function writeAtExit() {
    if (!file || (!pending && !queue.length && !sentAny)) return;
    const write = (batch) => fs.appendFileSync(file, envelope(batch) + '\n');
    // An append still in progress may never happen. Writing it twice is harmless: same batchId.
    if (pending) write(pending);
    if (queue.length || !pending) {
      do write(takeBatch());
      while (queue.length);
    }
  }

  // ------------------------------------------------------------------------------------------------
  // Capture
  // ------------------------------------------------------------------------------------------------

  const inbound = new AsyncLocalStorage();
  const clientRecords = new WeakMap(); // ClientRequest -> record, or null once handled
  const fetchRecords = new WeakMap(); // undici request -> record, or null once handled
  const serverRecords = new WeakMap(); // IncomingMessage -> record

  const elapsed = (t0) => (t0 === undefined ? undefined : Math.round(Number(process.hrtime.bigint() - t0) / 1e4) / 100);

  /** A record for an outgoing call, or null when it is not sampled. Follows the inbound request's choice. */
  function openCall() {
    const parent = inbound.getStore();
    if (parent ? !parent.sampled : !pick()) return null;
    return { ts: Date.now(), t0: process.hrtime.bigint(), parent };
  }

  function emit(kind, record, fields) {
    const observation = {
      ts: new Date(record.ts).toISOString(),
      source: { collector: 'node', service, instance, runtime: 'server' },
      kind,
      ...fields,
      count: weight,
    };
    push(observation);
  }

  function emitCall(record, target, status, error) {
    const parent = record.parent;
    emit('http-out', record, {
      ...target,
      status,
      durationMs: elapsed(record.t0),
      ok: status !== undefined && status < 400,
      error,
      traceId: parent ? parent.traceId : hex(16),
      spanId: hex(8),
      parentSpanId: parent ? parent.spanId : undefined,
    });
  }

  /** host/port/path of an outgoing call, or null when it must not be recorded. */
  function targetOf(method, scheme, host, port, rawPath) {
    if (method === 'CONNECT') return null;
    const usePort = port || (scheme === 'https' ? 443 : 80);
    if (isCollector(host, usePort) || norm.isIgnoredPath(rawPath.split(/[?#]/)[0])) return null;
    return { method, scheme, host: host || undefined, port: usePort, path: norm.normalizePath(rawPath, { host }) };
  }

  function clientTarget(request) {
    const method = String(request.method || 'GET').toUpperCase();
    const raw = String(request.path || '/');
    let scheme = String(request.protocol || 'http:').replace(/:$/, '').toLowerCase();
    if (/^https?:\/\//i.test(raw)) {
      const url = new URL(raw); // absolute form: sent through a forward proxy
      scheme = url.protocol.slice(0, -1);
      return targetOf(method, scheme, norm.normalizeHost(url.hostname), Number(url.port) || undefined, url.pathname);
    }
    // The port is only in the Host header (omitted when it is the default one).
    const header = request.getHeader('host');
    const match = typeof header === 'string' ? /:(\d{1,5})$/.exec(header) : null;
    return targetOf(method, scheme, norm.normalizeHost(String(request.host || 'localhost')), match ? Number(match[1]) : undefined, raw);
  }

  const isOwn = (request) => ownDepth > 0 || request[OWN] === true || request.agent === agent;

  function onClientStart({ request }) {
    if (clientRecords.has(request) || isOwn(request)) return;
    clientRecords.set(request, openCall());
  }

  function onClientEnd(request, status, error) {
    let record = clientRecords.get(request);
    // A request that fails before end() is called never "started".
    if (record === undefined) {
      if (isOwn(request)) return;
      record = openCall();
      if (record) record.t0 = undefined;
    }
    clientRecords.set(request, null);
    if (!record) return;
    const target = clientTarget(request);
    if (target) emitCall(record, target, status, error);
  }

  function clientError(request, error) {
    if (error && error.code === 'ABORT_ERR' && error.cause && error.cause.name === 'TimeoutError') return 'TimeoutError';
    if (request.aborted) return 'AbortError';
    return norm.scrubError(error) || 'error';
  }

  function onFetchEnd(request, status, error) {
    const record = fetchRecords.get(request);
    if (!record) return;
    fetchRecords.set(request, null);
    const method = String(request.method || 'GET').toUpperCase();
    let raw = String(request.path || '/');
    if (!/^https?:\/\//i.test(raw)) raw = String(request.origin) + raw;
    const url = new URL(raw);
    const target = targetOf(method, url.protocol.slice(0, -1), norm.normalizeHost(url.hostname), Number(url.port) || undefined, url.pathname);
    if (target) emitCall(record, target, status, error);
  }

  function onServerStart({ request, response, socket }) {
    servedHttp = true;
    const scope = { traceId: hex(16), spanId: hex(8), sampled: pick() };
    inbound.enterWith(scope); // calls made while handling this request point back at it
    if (!scope.sampled) return;
    const url = String(request.url || '');
    const method = String(request.method || 'GET').toUpperCase();
    if (method === 'CONNECT' || (url[0] !== '/' && !/^https?:\/\//i.test(url))) return;
    const headers = request.headers || {};
    const host = typeof headers.host === 'string' ? norm.normalizeHost(headers.host) : '';
    const normalized = norm.normalizeTarget(url, { host });
    const rawPath = url.split(/[?#]/)[0];
    if (norm.isIgnoredPath(rawPath[0] === '/' ? rawPath : normalized.path)) return;
    const caller = norm.callerFromUserAgent(headers['user-agent']); // the string itself is not kept
    serverRecords.set(request, {
      ts: Date.now(),
      t0: process.hrtime.bigint(),
      scope,
      method,
      scheme: socket && socket.encrypted ? 'https' : 'http',
      host: host || undefined,
      port: (socket && socket.localPort) || undefined,
      path: normalized.path,
      caller,
    });
    response.once('close', () => {
      try {
        if (!response.writableFinished) onServerEnd(request, response, true);
      } catch {
        /* never let telemetry surface in the app */
      }
    });
  }

  /** Express and friends: the matched route template, from request.route and request.baseUrl. */
  function routeOf(request) {
    const route = request.route && request.route.path;
    if (typeof route !== 'string') return undefined;
    const base = typeof request.baseUrl === 'string' && request.baseUrl ? norm.normalizePath(request.baseUrl) : '';
    return norm.normalizeRoute((base === '/' ? '' : base) + (route.startsWith('/') ? route : '/' + route));
  }

  function onServerEnd(request, response, aborted) {
    const record = serverRecords.get(request);
    if (!record) return;
    serverRecords.delete(request);
    const status = !aborted || response.headersSent ? response.statusCode : undefined;
    emit('http-in', record, {
      method: record.method,
      scheme: record.scheme,
      host: record.host,
      port: record.port,
      path: record.path,
      route: routeOf(request),
      status,
      durationMs: elapsed(record.t0),
      ok: !aborted && status < 500,
      error: aborted ? 'client-aborted' : undefined,
      traceId: record.scope.traceId,
      spanId: record.scope.spanId,
      attrs: record.caller ? { caller: record.caller } : undefined,
    });
  }

  // A subscriber that throws takes the whole process down, so none may.
  const subscribe = (channel, handler) =>
    dc.subscribe(channel, (message) => {
      try {
        handler(message);
      } catch (error) {
        debug(`capture error on ${channel}: ${(error && error.code) || (error && error.name)}`);
      }
    });

  subscribe('http.client.request.created', onClientStart); // earliest start time, where Node has it
  subscribe('http.client.request.start', onClientStart);
  subscribe('http.client.response.finish', ({ request, response }) => onClientEnd(request, response.statusCode));
  subscribe('http.client.request.error', ({ request, error }) => onClientEnd(request, undefined, clientError(request, error)));

  subscribe('undici:request:create', ({ request }) => {
    if (!request.upgrade) fetchRecords.set(request, openCall());
  });
  subscribe('undici:request:headers', ({ request, response }) => {
    if (response.statusCode >= 200) onFetchEnd(request, response.statusCode);
  });
  subscribe('undici:request:error', ({ request, error }) => onFetchEnd(request, undefined, norm.scrubError(error) || 'error'));

  subscribe('http.server.request.start', onServerStart);
  subscribe('http.server.response.finish', ({ request, response }) => onServerEnd(request, response, false));

  setInterval(tick, FLUSH_MS).unref();
  process.on('beforeExit', () => {
    try {
      flushBeforeExit();
    } catch {
      holding = false;
    }
  });
  process.on('exit', () => {
    try {
      writeAtExit();
    } catch (error) {
      debug(`cannot write LAY_FILE: ${error && error.code}`);
    }
  });

  if (file) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    } catch {
      /* reported on the first write */
    }
  }
  debug(`capturing "${service}" (pid ${process.pid}) -> ${file || endpoint.origin}`);
}

/** npm, npx, pnpm, yarn and corepack run scripts; they are not the application. */
function isPackageManager(script) {
  const file = String(script || '').replace(/\\/g, '/');
  return /\/(npm-cli|npx-cli|pnpm|yarn|corepack)\.[cm]?js$|\/bin\/(npm|npx|pnpm|yarn|corepack)$|\/node_modules\/(npm|pnpm|yarn|corepack)\//i.test(file);
}

/** LAY_SERVICE, else the name in the package.json nearest to the script, else "node". */
function detectService(env, fs, path) {
  const label = (value) => {
    // eslint-disable-next-line no-control-regex
    const clean = String(value).replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 120);
    return !clean || /[^\s@/]+@[^\s@/]+\.[^\s@/]+/.test(clean) ? 'node' : clean;
  };
  if (env.LAY_SERVICE && env.LAY_SERVICE.trim()) return label(env.LAY_SERVICE);
  const script = process.argv[1];
  if (!script) return 'node';
  let dir = path.resolve(script);
  try {
    dir = fs.realpathSync(dir);
  } catch {
    /* "node server" without an extension */
  }
  try {
    if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
  } catch {
    dir = path.dirname(dir);
  }
  for (let depth = 0; depth < 40; depth++) {
    try {
      const name = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name;
      if (typeof name === 'string' && name) return label(name);
    } catch {
      /* no package.json here */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return 'node';
}

function parseSample(value) {
  if (value === undefined || value === '') return 1;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
}
