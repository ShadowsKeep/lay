/** OSV, Packagist and CISA, made up: a fetch that answers in their shapes and writes down what it was asked. */
import type { Fetch } from '../../src/security/net.js';

export interface World {
  /** "npm/axios@1.0.0" -> numbers of advisories. */
  affected: Record<string, string[]>;
  /** What OSV has under a number: a record, a text as it is, or a status. */
  records: Record<string, object | string | number>;
  modified: Record<string, string>;
  /** Packagist's entries by package. */
  packagist: Record<string, object[]>;
  malware: Record<string, string>;
  exploited: string[];
  /** What does not answer: "osv", "records", "packagist", "malware", "kev". */
  down: Set<string>;
  /** Answers of OSV's list of questions in pages of this size. */
  page?: number;
}

export interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export const world = (change: Partial<World> = {}): World => ({ affected: {}, records: {}, modified: {}, packagist: {}, malware: {}, exploited: [], down: new Set(), ...change });

/** A record as OSV has it. `fixed` is one version or none. */
export const osvRecord = (id: string, name: string, change: { ecosystem?: string; aliases?: string[]; severity?: string; summary?: string; fixed?: string[]; from?: string; withdrawn?: string } = {}): object => ({
  id,
  modified: '2026-12-01T00:00:00Z',
  aliases: change.aliases ?? [],
  summary: change.summary ?? `Something about ${name}`,
  ...(change.withdrawn !== undefined && { withdrawn: change.withdrawn }),
  affected: [
    {
      package: { ecosystem: change.ecosystem ?? 'npm', name },
      ranges: (change.fixed ?? [undefined]).map((fixed) => ({ type: 'SEMVER', events: [{ introduced: change.from ?? '0' }, ...(fixed === undefined ? [] : [{ fixed }])] })),
    },
  ],
  database_specific: { severity: change.severity ?? 'HIGH' },
});

/** An entry as Packagist has it. */
export const packagistEntry = (id: string, rule: string | null, change: { cve?: string; ghsa?: string; severity?: string; title?: string } = {}): object => ({
  advisoryId: id,
  title: change.title ?? 'Something',
  cve: change.cve ?? null,
  affectedVersions: rule,
  severity: change.severity ?? 'high',
  sources: change.ghsa === undefined ? [] : [{ name: 'GitHub', remoteId: change.ghsa }],
});

const json = (value: unknown, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(value), { headers });

export function services(it: World): { fetch: Fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const answer = (url: URL, body: string | undefined, headers: Record<string, string>): Response => {
    const refuse = (what: string): void => {
      if (it.down.has(what)) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    };
    if (url.href === 'https://api.osv.dev/v1/querybatch') {
      refuse('osv');
      const { queries } = JSON.parse(body!) as { queries: Array<{ package: { ecosystem: string; name: string }; version: string; page_token?: string }> };
      if (queries.length > 1000) return new Response('{"code":3,"message":"too many queries"}', { status: 400 });
      return json({
        results: queries.map((q) => {
          const ids = it.affected[`${q.package.ecosystem === 'npm' ? 'npm' : 'php'}/${q.package.name}@${q.version}`] ?? [];
          const from = Number(q.page_token ?? 0);
          const size = it.page ?? 1000;
          const vulns = ids.slice(from, from + size).map((id) => ({ id, modified: it.modified[id] ?? '2026-12-01T00:00:00Z' }));
          return { ...(vulns.length > 0 && { vulns }), ...(from + size < ids.length && { next_page_token: String(from + size) }) };
        }),
      });
    }
    if (url.href.startsWith('https://api.osv.dev/v1/vulns/')) {
      refuse('records');
      const record = it.records[url.pathname.split('/').pop()!] ?? 404;
      return typeof record === 'number' ? new Response('', { status: record }) : typeof record === 'string' ? new Response(record) : json(record);
    }
    if (url.href === 'https://packagist.org/api/security-advisories/') {
      refuse('packagist');
      const names = new URLSearchParams(body).getAll('packages[]');
      const found = Object.fromEntries(names.flatMap((name) => (it.packagist[name] ? [[name, it.packagist[name]]] : [])));
      // PHP writes an empty object as a list
      return json({ advisories: Object.keys(found).length > 0 ? found : [] });
    }
    const etag = '"one"';
    if (url.href === 'https://repo.packagist.org/lists/all/summary.json') {
      refuse('malware');
      return headers['if-none-match'] === etag ? new Response(null, { status: 304 }) : json({ filter: { malware: { 'made-up/filler': '*', ...it.malware } } }, { etag });
    }
    if (url.href === 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json') {
      refuse('kev');
      const list = ['CVE-1999-0001', ...it.exploited].map((cveID) => ({ cveID, dateAdded: '2026-12-01' }));
      return json({ dateReleased: '2026-12-23T18:00:00Z', count: list.length, vulnerabilities: list });
    }
    throw new Error(`nobody should ask ${url.href}`);
  };
  const fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = init.headers as Record<string, string>;
    const body = init.body as string | undefined;
    seen.push({ method: init.method ?? 'GET', url: url.href, headers, ...(body !== undefined && { body }) });
    return answer(url, body, headers);
  }) as Fetch;
  return { fetch, seen };
}
