/**
 * `lay.rules.json` (docs/DESIGN.md "Rules file"): forbid-only dependency rules over file paths.
 *
 *   { "rules": [ { "name": "...", "from": "<glob>", "to": "<glob>", "kinds"?: [...], "severity"?: "error" } ] }
 *
 * Pure parsing + POSIX glob matching (no fs access: src/store reads the file). Problems never throw:
 * they are collected in `RulesConfig.errors` (surfaced as IssuesResponse.rulesErrors) and the
 * offending rule is skipped, so one typo never produces a wall of red marks.
 */
import type { IssueSeverity, RelationKind } from '../model/types.js';
import { RELATION_KINDS } from '../model/types.js';

/** File name of the rules file at the analyzed root. */
export const RULES_FILE = 'lay.rules.json';

/** Default rule kinds: every relation kind except `exports` (exposure, not a dependency). */
export const DEFAULT_RULE_KINDS: readonly RelationKind[] = RELATION_KINDS.filter((k) => k !== 'exports');

const SEVERITIES: readonly IssueSeverity[] = ['error', 'warn', 'info'];
const RULE_KEYS = new Set(['name', 'from', 'to', 'kinds', 'severity', 'description']);

export interface LayRule {
  name: string;
  from: string;
  to: string;
  kinds: RelationKind[];
  severity: IssueSeverity;
}

/** A parsed rules file. `errors` lists every problem found (the rule in question is skipped). */
export interface RulesConfig {
  rules: LayRule[];
  errors: string[];
  /** A rule, or the whole file, could not be read: what it forbids is not checked. */
  incomplete?: true;
}

/** A rule with its globs compiled. */
export interface CompiledRule extends LayRule {
  fromRe: RegExp;
  toRe: RegExp;
  kindSet: ReadonlySet<RelationKind>;
}

/**
 * Compile a POSIX glob over relative file paths to an anchored RegExp.
 * `*` matches within one segment, `**` across segments (a `**` segment also matches zero
 * segments, so `src/**\/x.ts` matches `src/x.ts`), `?` one non-slash character. Every other
 * character is literal. A leading `./` is ignored. A glob without wildcards matches the path
 * itself or anything below it (so `packages/api` means the whole directory).
 */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/\\/g, '/');
  while (g.startsWith('./')) g = g.slice(2);
  if (g.startsWith('/')) g = g.slice(1);
  if (!/[*?]/.test(g)) {
    const lit = escapeRe(g.replace(/\/+$/, ''));
    return new RegExp(lit === '' ? '^.*$' : `^${lit}(?:/.*)?$`);
  }
  let re = '';
  let i = 0;
  while (i < g.length) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        const atSegStart = i === 0 || g[i - 1] === '/';
        const atSegEnd = i + 2 === g.length || g[i + 2] === '/';
        if (atSegStart && atSegEnd) {
          if (i + 2 === g.length) {
            // trailing "**": everything below (including nothing when preceded by "/")
            if (re.endsWith('/')) re = `${re.slice(0, -1)}(?:/.*)?`;
            else re += '.*';
            i += 2;
          } else {
            // "**/": zero or more whole segments
            re += '(?:[^/]*/)*';
            i += 3;
          }
          continue;
        }
        // "**" inside a segment behaves like "*"
        re += '[^/]*';
        i += 2;
        continue;
      }
      re += '[^/]*';
      i++;
      continue;
    }
    if (c === '?') {
      re += '[^/]';
      i++;
      continue;
    }
    re += escapeRe(c);
    i++;
  }
  return new RegExp(`^${re}$`);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Parse the text of a lay.rules.json. Never throws. */
export function parseRules(text: string, fileLabel: string = RULES_FILE): RulesConfig {
  const errors: string[] = [];
  const rules: LayRule[] = [];
  let data: unknown;
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    data = JSON.parse(body);
  } catch (err) {
    return { rules, errors: [`${fileLabel}: invalid JSON: ${(err as Error).message}`], incomplete: true };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { rules, errors: [`${fileLabel}: expected an object like { "rules": [...] }`], incomplete: true };
  }
  const root = data as Record<string, unknown>;
  for (const k of Object.keys(root).sort()) {
    if (k !== 'rules' && k !== '$schema') errors.push(`${fileLabel}: unknown key "${k}" (ignored)`);
  }
  if (!Array.isArray(root.rules)) {
    errors.push(`${fileLabel}: "rules" must be an array`);
    return { rules, errors, incomplete: true };
  }
  const names = new Set<string>();
  let skipped = 0;
  root.rules.forEach((raw, i) => {
    const where = `${fileLabel}: rules[${i}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`${where}: must be an object (rule skipped)`);
      skipped++;
      return;
    }
    const r = raw as Record<string, unknown>;
    for (const k of Object.keys(r).sort()) if (!RULE_KEYS.has(k)) errors.push(`${where}: unknown key "${k}" (ignored)`);
    const problems: string[] = [];
    const str = (key: string): string | undefined => {
      const v = r[key];
      if (typeof v !== 'string' || v.trim() === '') {
        problems.push(`"${key}" must be a non-empty string`);
        return undefined;
      }
      return v.trim();
    };
    const name = str('name');
    const from = str('from');
    const to = str('to');
    let kinds: RelationKind[] = [...DEFAULT_RULE_KINDS];
    if (r.kinds !== undefined) {
      if (!Array.isArray(r.kinds) || r.kinds.length === 0 || r.kinds.some((k) => typeof k !== 'string')) {
        problems.push('"kinds" must be a non-empty array of relation kinds');
      } else {
        const bad = (r.kinds as string[]).filter((k) => !(RELATION_KINDS as readonly string[]).includes(k));
        if (bad.length) problems.push(`unknown relation kind(s) ${bad.map((b) => JSON.stringify(b)).join(', ')} (known: ${RELATION_KINDS.join(', ')})`);
        else kinds = RELATION_KINDS.filter((k) => (r.kinds as string[]).includes(k));
      }
    }
    let severity: IssueSeverity = 'error';
    if (r.severity !== undefined) {
      if (typeof r.severity !== 'string' || !(SEVERITIES as readonly string[]).includes(r.severity)) {
        problems.push(`"severity" must be one of ${SEVERITIES.join(', ')}`);
      } else severity = r.severity as IssueSeverity;
    }
    if (name !== undefined && names.has(name)) problems.push(`duplicate rule name ${JSON.stringify(name)}`);
    if (problems.length || name === undefined || from === undefined || to === undefined) {
      errors.push(`${where}${name ? ` (${JSON.stringify(name)})` : ''}: ${problems.join('; ')} (rule skipped)`);
      skipped++;
      return;
    }
    names.add(name);
    rules.push({ name, from, to, kinds, severity });
  });
  return { rules, errors, ...(skipped ? { incomplete: true as const } : {}) };
}

/** Compile the globs of a parsed rules file. */
export function compileRules(cfg: RulesConfig | undefined): CompiledRule[] {
  if (!cfg) return [];
  return cfg.rules.map((r) => ({ ...r, fromRe: globToRegExp(r.from), toRe: globToRegExp(r.to), kindSet: new Set(r.kinds) }));
}
