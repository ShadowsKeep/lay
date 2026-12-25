/**
 * The only code of the security check that contacts a server. The addresses are fixed here: no project,
 * setting or answer adds one. A request says that it comes from lay, and carries what services.ts gives it.
 */
import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { VERSION } from '../version.js';
import { ID } from './records.js';

export type Fetch = typeof globalThis.fetch;

const MB = 1024 * 1024;

export const ADDRESSES = {
  /** Which advisories touch these packages. */
  osv: 'https://api.osv.dev/v1/querybatch',
  /** One record, by its number. */
  osvRecord: (id: string): string => {
    if (!ID.test(id)) throw new Error('that is no number of an advisory');
    return `https://api.osv.dev/v1/vulns/${id}`;
  },
  packagist: 'https://packagist.org/api/security-advisories/',
  packagistMalware: 'https://repo.packagist.org/lists/all/summary.json',
  kev: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
};

/** A request that did not work. The message is one sentence that starts with the host. */
export class DownloadError extends Error {
  override name = 'DownloadError';
  constructor(
    message: string,
    /** What the server answered, when it answered. */
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Lay may not go on asking. Nothing is tried again after this. `isWanted`: the person said no, or lay ends. */
export class AskingStopped extends Error {
  override name = 'AskingStopped';
  constructor(
    message: string,
    readonly isWanted = true,
  ) {
    super(message);
  }
}

const IDLE_MS = 30_000;
const RETRY_MS = 1000;
/** Node.js gives each address of a host a quarter of a second, too little for a server far away. */
const CONNECT_MS = 3000;

export interface Ask {
  fetch: Fetch;
  /** Give up when nothing arrives for this long. */
  idleMs?: number;
  /** Wait this long before the second try. */
  retryMs?: number;
}

export type Body = { json: unknown } | { form: Array<[string, string]> };

interface Request extends Ask {
  maxBytes: number;
  body?: Body;
  /** Answer 'unchanged' when the server still has this version. */
  etag?: string;
}

/** The reason under fetch's own "fetch failed". */
function reasonOf(err: unknown): string {
  const cause = (err as { cause?: { code?: string; message?: string } }).cause;
  return cause?.code ?? cause?.message ?? (err as Error).message;
}

export interface TextAnswer {
  text: string;
  /** What the server calls this version, to ask later whether it changed. */
  etag?: string;
}

/** One request. */
async function once(url: string, { fetch, maxBytes, body, etag, idleMs = IDLE_MS }: Request): Promise<TextAnswer | 'unchanged'> {
  const { host } = new URL(url);
  const abort = new AbortController();
  let idle = false;
  const giveUp = (): void => {
    idle = true;
    abort.abort();
  };
  let timer = setTimeout(giveUp, idleMs);
  const failed = (err: unknown, what: string): DownloadError => new DownloadError(idle ? `${host} stopped sending` : `${host} ${what} (${reasonOf(err)})`);
  const headers = {
    'user-agent': `lay/${VERSION}`,
    ...(body && { 'content-type': 'json' in body ? 'application/json' : 'application/x-www-form-urlencoded' }),
    ...(etag !== undefined && { 'if-none-match': etag }),
  };
  const sent = body && { method: 'POST', body: 'json' in body ? JSON.stringify(body.json) : new URLSearchParams(body.form).toString() };
  try {
    const response = await fetch(url, { ...sent, headers, redirect: 'error', signal: abort.signal }).catch((err: unknown) => {
      if (err instanceof AskingStopped) throw err;
      throw failed(err, 'could not be reached');
    });
    if (response.status === 304 && etag !== undefined) return 'unchanged';
    if (response.status !== 200) throw new DownloadError(`${host} answered ${response.status}`, response.status);
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (reader) {
      clearTimeout(timer);
      timer = setTimeout(giveUp, idleMs);
      const { done, value } = await reader.read().catch((err: unknown) => {
        throw failed(err, 'stopped halfway');
      });
      if (done) break;
      bytes += value.length;
      if (bytes > maxBytes) throw new DownloadError(`${host} sent an answer larger than ${Math.round(maxBytes / MB)} MB, so lay did not use it`, response.status);
      chunks.push(value);
    }
    const version = response.headers.get('etag');
    return { text: Buffer.concat(chunks).toString('utf8'), ...(version !== null && { etag: version }) };
  } finally {
    clearTimeout(timer);
    // ends the request when it is still going
    abort.abort();
  }
}

/** Without an answer, or with one that says "later". */
const mayWorkLater = (err: unknown): boolean => err instanceof DownloadError && (err.status === undefined || err.status === 429 || err.status >= 500);

/** The answer to a request, which is tried a second time when that can help. Throws a DownloadError. */
export async function fetchText(url: string, request: Request): Promise<TextAnswer | 'unchanged'> {
  if (getDefaultAutoSelectFamilyAttemptTimeout() < CONNECT_MS) setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_MS);
  try {
    return await once(url, request);
  } catch (err) {
    if (!mayWorkLater(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, request.retryMs ?? RETRY_MS));
    return once(url, request);
  }
}
