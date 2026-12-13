/** Which other services does a value point at? Only URLs, host:port pairs and host-named variables. */

export interface Reference {
  host: string;
  protocol?: string;
  port?: number;
}

const URL = /^[^\s]*?([a-z][a-z0-9+.-]*(?::[a-z][a-z0-9+.-]*)*):\/\/([^/?#\s'"]+)/i;
const HOST_PORT = /^([A-Za-z0-9._-]+):(\d{2,5})$/;
const HOST_KEY = /(^|_)(HOST|HOSTNAME|HOSTS|SERVER|SERVERS|ADDR|ADDRESS|ENDPOINT|URL|URI|BROKER|BROKERS)$/i;

function hostPort(part: string): { host: string; port?: number } | undefined {
  const m = /^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/.exec(part);
  if (m) return m[2] ? { host: m[1], port: Number(m[2]) } : { host: m[1] };
  // "db:${DB_PORT}": the host is still known
  const v = /^([A-Za-z0-9._-]+):\$\{/.exec(part);
  return v ? { host: v[1] } : undefined;
}

/** URL references anywhere in a value (environment values and command lines). */
export function urlReferences(value: string): Reference[] {
  const out: Reference[] = [];
  const parts = value.split('://').length > 2 ? value.split(/[\s,;]+/) : value.split(/\s+/);
  for (const part of parts) {
    const m = URL.exec(part);
    if (!m) continue;
    const protocol = m[1].toLowerCase();
    // userinfo may contain ${VARS}; hosts follow the last "@"
    const authority = m[2].slice(m[2].lastIndexOf('@') + 1);
    for (const h of authority.split(',')) {
      const hp = hostPort(h);
      if (hp) out.push({ ...hp, protocol });
    }
  }
  return out;
}

/** References of one environment variable. `isService` decides what a bare word means. */
export function envReferences(name: string, value: string, isService: (host: string) => boolean): Reference[] {
  const urls = urlReferences(value);
  if (urls.length) return urls.filter((r) => isService(r.host));
  const out: Reference[] = [];
  for (const item of value.split(',').map((s) => s.trim())) {
    const pair = HOST_PORT.exec(item);
    if (pair) {
      if (isService(pair[1])) out.push({ host: pair[1], port: Number(pair[2]) });
    } else if (HOST_KEY.test(name) && isService(item)) out.push({ host: item });
  }
  return out;
}
