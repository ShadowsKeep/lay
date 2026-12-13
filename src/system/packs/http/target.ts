/** Where a URL value points: a public host, a local/compose host, an env var or a path on the same origin. */
import { type Part, keyOf, normalize } from './values.js';

export type Target =
  | { kind: 'public'; host: string; path?: string }
  /** localhost, loopback or a single-label host such as a compose service name. */
  | { kind: 'internal'; host: string; port?: string; path?: string }
  | { kind: 'env'; env: string; path?: string }
  | { kind: 'relative'; path: string };

/** "/a/*" from the parts after the host; undefined when nothing of the path is known. */
function pathOf(parts: readonly Part[]): string | undefined {
  if (!parts.length) return undefined;
  // `${base}${path}`: the whole path is a run-time value
  if (parts[0].t !== 'lit') return undefined;
  const text = keyOf(parts).split(/[?#]/)[0];
  if (!text.startsWith('/')) return undefined;
  return text.replace(/\/{2,}/g, '/');
}

const LOCAL = /^(localhost|.*\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\]|host\.docker\.internal)$/;

export const isLocalHost = (host: string): boolean => LOCAL.test(host);

/** Split `host[:port]` + rest, where dynamic parts may sit inside the host. */
function authority(parts: readonly Part[]): { host: Part[]; rest: Part[] } {
  const host: Part[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.t === 'lit') {
      const end = p.v.search(/[/?#]/);
      if (end < 0) host.push(p);
      else {
        host.push({ t: 'lit', v: p.v.slice(0, end) });
        return { host: normalize(host), rest: normalize([{ t: 'lit', v: p.v.slice(end) }, ...parts.slice(i + 1)]) };
      }
      continue;
    }
    // A run-time value belongs to the host when it starts it, follows "." / "-" / ":", or is followed
    // by more of a host name; after a complete name ("https://api.x.com${path}") it starts the path.
    const before = keyOf(normalize(host));
    const next = parts[i + 1];
    const continues = next?.t === 'lit' && /^[a-z0-9.:-]/i.test(next.v);
    if (before === '' || /[.:-]$/.test(before) || continues) host.push(p);
    else return { host: normalize(host), rest: parts.slice(i) };
  }
  return { host: normalize(host), rest: [] };
}

export function targetOf(value: readonly Part[]): Target | undefined {
  const parts = normalize(value);
  const [head] = parts;
  if (!head) return undefined;
  if (head.t === 'env') {
    const path = pathOf(parts.slice(1));
    return { kind: 'env', env: head.name, ...(path ? { path } : {}) };
  }
  if (head.t !== 'lit') return undefined;
  const scheme = /^(?:(?:https?|wss?):)?\/\//i.exec(head.v);
  if (!scheme) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(head.v)) return undefined; // data:, file:, mailto:
    const rooted = head.v.startsWith('/') ? parts : head.v.startsWith('api/') ? [{ t: 'lit' as const, v: `/${head.v}` }, ...parts.slice(1)] : undefined;
    const path = rooted && pathOf(rooted);
    return path ? { kind: 'relative', path } : undefined;
  }
  const { host, rest } = authority([{ t: 'lit', v: head.v.slice(scheme[0].length) }, ...parts.slice(1)]);
  const path = rest.length ? pathOf(rest) : '/';
  const withPath = path ? { path } : {};
  if (host.length === 1 && host[0].t === 'env') return { kind: 'env', env: host[0].name, ...withPath };
  // drop user info and the port
  const text = keyOf(host).replace(/^.*@/, '');
  const port = /:(\d+|\*|\$\{[^}]*\})$/.exec(text)?.[1];
  let name = text.replace(/:(\d+|\*|\$\{[^}]*\})$/, '').toLowerCase();
  if (host.some((p) => p.t !== 'lit') && /[*$]/.test(name)) {
    // "${shop}.myshopify.com" -> "*.myshopify.com"; anything less certain is no host at all
    const suffix = /(?:\*|\$\{[^}]*\})(\.(?:[a-z0-9-]+\.)*[a-z0-9-]+\.[a-z]{2,})$/.exec(name)?.[1];
    if (!suffix) return undefined;
    name = `*${suffix}`;
  }
  if (!name || !/^(\*\.)?[a-z0-9_.-]+$|^\[[0-9a-f:]+\]$/.test(name)) return undefined;
  if (isLocalHost(name) || !name.includes('.')) return { kind: 'internal', host: name, ...(port && /^\d+$/.test(port) ? { port } : {}), ...withPath };
  return { kind: 'public', host: name, ...withPath };
}
