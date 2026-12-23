/**
 * What a tool result goes through before it leaves: invisible characters out, secrets masked,
 * strings cut, lists trimmed until the whole result fits.
 *
 * Everything a scan or live traffic puts in a result (names, paths, messages, signatures) was written
 * by whoever wrote the code or sent the request, so it is treated as hostile data.
 */

export const MAX_RESULT_CHARS = 24_000;

const MAX_NAME = 120;
const MAX_TEXT = 300;
const MAX_OTHER = 500;
/** No string is examined past this; every limit above is far below it. */
const PRE_CUT = 10_000;
const MAX_KEYS = 100;

const NAME_KEYS: ReadonlySet<string> = new Set(['name', 'label', 'group']);
const TEXT_KEYS: ReadonlySet<string> = new Set(['message', 'signature', 'note', 'reason', 'warning']);

const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
/** Control and format characters (bidi, zero width, tags, BOM), variation selectors and blank fillers. */
const INVISIBLE = /[\p{Cc}\p{Cf}\u{34F}\u{115F}\u{1160}\u{180B}-\u{180F}\u{3164}\u{FE00}-\u{FE0F}\u{FFA0}\u{E0000}-\u{E01EF}]/gu;

/** Pattern-based: it catches the usual shapes of credentials, not every secret. */
const SECRETS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----.*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g, '[redacted]'],
  [/eyJ[\w-]{6,}\.[\w-]{4,}\.[\w-]*/g, '[redacted]'],
  [/\b(bearer|basic)\s+(?=[\w+/=.~-]{0,200}?\d)[\w+/=.~-]{8,}/gi, '$1 [redacted]'],
  [/(?<![A-Za-z0-9])(?:(?:sk|pk|rk)_(?:live|test)_|gh[pousr]_|github_pat_|glpat-|whsec_|xox[abposr]-|sk-(?:proj|ant)-|npm_|SG\.)[\w.-]{8,}/g, '[redacted]'],
  [/(?<![A-Za-z0-9])sk-(?=[\w-]{0,200}?\d)[\w-]{20,}/g, '[redacted]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}/g, '[redacted]'],
  [/\bAIza[\w-]{30,}/g, '[redacted]'],
  // user:password@ in a URL
  [/(:\/\/)[^\s/?#"'`]*@/g, '$1[redacted]@'],
  // tokens that are part of a URL path (Slack and Discord webhooks, Telegram bots); a result may hold the
  // path without its host
  [/(\/services\/T[A-Z0-9]{5,}\/B[A-Z0-9]{5,}\/)[A-Za-z0-9]{16,}/g, '$1[redacted]'],
  [/(\/webhooks\/\d{10,}\/)[\w-]{20,}/g, '$1[redacted]'],
  [/(?<![A-Za-z])(bot)\d{5,}:[\w-]{30,}/g, '$1[redacted]'],
  // query values
  [/([?&][^\s&=?#"'`]{1,64}=)[^\s&#"'`]+/g, '$1[redacted]'],
  // password = "...", apiKey: '...'
  [/((?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|authorization|credential)[\w-]{0,30}["']?\s*[:=]\s*)(["'`])(?:(?!\2).){3,}?\2/gi, '$1$2[redacted]$2'],
  // PASSWORD=value
  [/((?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key)[\w-]{0,30}=)(?![\s"'`[])[^\s&;,"'`)}\]]{4,}/gi, '$1[redacted]'],
  // e-mail addresses ("git@host" is how a repository is written, not a person)
  [/(?<![\w.%+-])(?!git@)[\w.%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}(?![\w-])/g, '[email]'],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRETS) out = out.replace(pattern, replacement);
  return out;
}

/** One line, nothing invisible, no credentials, at most `max` characters. */
export function clean(text: string, max: number = MAX_OTHER): string {
  const head = text.length > PRE_CUT ? text.slice(0, PRE_CUT) : text;
  const out = redactSecrets(head.replace(BREAKS, ' ').replace(INVISIBLE, ''));
  if (out.length <= max) return out;
  return `${out.slice(0, max - 3).replace(/[\uD800-\uDBFF]$/, '')}...`;
}

/** A list item written as one line. Its fields were cleaned one by one, so the whole is not cleaned again. */
export class Row {
  constructor(readonly text: string) {}
  toJSON(): string {
    return this.text;
  }
}

/** One field of a row: cleaned and cut on its own, quoted when it could read as more, or less, than one field. */
export function field(value: string, max: number = MAX_OTHER): string {
  const out = clean(value, max);
  return out === '' || /[\s"]/.test(out) ? JSON.stringify(out) : out;
}

export const row = (...parts: Array<string | false | undefined>): Row => new Row(parts.filter(Boolean).join(' '));

/** `clean` on every string and key of a JSON value. The limit of a string follows from its key. */
export function sanitize(value: unknown, key = ''): unknown {
  if (value instanceof Row) return value;
  if (typeof value === 'string') return clean(value, NAME_KEYS.has(key) ? MAX_NAME : TEXT_KEYS.has(key) ? MAX_TEXT : MAX_OTHER);
  if (Array.isArray(value)) return value.map((v) => sanitize(v, key));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .slice(0, MAX_KEYS)
      .map(([k, v]) => [clean(k, MAX_NAME), sanitize(v, k)]),
  );
}

/** The list that takes the most room, to take items from the end of. */
function largestList(value: unknown): unknown[] | undefined {
  let best: unknown[] | undefined;
  let size = 0;
  const visit = (v: unknown): void => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      const length = v.length ? JSON.stringify(v).length : 0;
      if (length > size) {
        best = v;
        size = length;
      }
    }
    Object.values(v).forEach(visit);
  };
  visit(value);
  return best;
}

export interface Page {
  /** The key of the paged list in the payload. */
  key: string;
  offset: number;
  /** Items there are in all, before offset and limit. */
  total: number;
}

/**
 * The text of a result: compact JSON of at most `cap` characters. Lists lose items from the end until it
 * fits ("truncated": true). With `page`, "total" and "nextOffset" say how to get the rest.
 */
export function fit(payload: Record<string, unknown>, page?: Page, cap: number = MAX_RESULT_CHARS): string {
  const out = sanitize(payload) as Record<string, unknown>;
  const list = page ? (out[page.key] as unknown[] | undefined) : undefined;
  const paginate = (): void => {
    if (!page || !list) return;
    out.total = page.total;
    const next = page.offset + list.length;
    if (list.length && next < page.total) out.nextOffset = next;
    else delete out.nextOffset;
  };
  paginate();
  let text = JSON.stringify(out);
  while (text.length > cap) {
    const largest = largestList(out);
    if (!largest) return JSON.stringify({ project: out.project, truncated: true, message: 'the result is too large; ask for less' });
    const each = JSON.stringify(largest).length / largest.length;
    out.truncated = true;
    largest.splice(-Math.min(largest.length, Math.max(1, Math.ceil((text.length - cap) / each))));
    paginate();
    text = JSON.stringify(out);
  }
  return text;
}
