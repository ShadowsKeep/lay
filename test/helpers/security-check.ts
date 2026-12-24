/** Builds a saved check by hand: what is installed, and what each service said. */
import { parseMalware, parseOsv, parsePackagist } from '../../src/security/records.js';
import type { Installed, InstalledPackage, OsvRecord, Question, SavedCheck } from '../../src/security/types.js';

export const AT = '2026-12-24T14:05:00.000Z';

/** "npm/@a/b@1.0.0" */
export function question(id: string): Question {
  const slash = id.indexOf('/');
  const at = id.lastIndexOf('@');
  return { ecosystem: id.slice(0, slash) as Question['ecosystem'], name: id.slice(slash + 1, at), version: id.slice(at + 1) };
}

export const pkg = (id: string, change: Partial<InstalledPackage> = {}): InstalledPackage => {
  const q = question(id);
  return { ...q, lockfile: q.ecosystem === 'npm' ? 'package-lock.json' : 'composer.lock', line: 10, dev: false, direct: true, parents: [], ...change };
};

export const installedOf = (packages: InstalledPackage[], change: Partial<Installed> = {}): Installed => ({
  lockfiles: [...new Set(packages.map((p) => p.lockfile))].map((file) => ({ file, ecosystem: packages.find((p) => p.lockfile === file)!.ecosystem, format: 'made up' })),
  packages,
  notChecked: [],
  ...change,
});

export interface Said {
  /** "npm/a@1.0.0" -> numbers. A package that is installed and not here was asked about, with nothing found. */
  osv?: Record<string, string[]> | false;
  /** As OSV has them, or undefined for one that could not be read. */
  records?: Record<string, object | undefined>;
  packagist?: Record<string, unknown[]> | false;
  malware?: Record<string, unknown> | false;
  exploited?: string[] | false;
  /** Installed, and not asked about. */
  unasked?: string[];
}

export function checkOf(packages: InstalledPackage[], said: Said = {}, change: Partial<SavedCheck> = {}): SavedCheck {
  const unasked = new Set(said.unasked);
  const ids = [...new Set([...packages.filter((p) => !p.notSent).map((p) => `${p.ecosystem}/${p.name}@${p.version}`), ...Object.keys(said.osv || {})])].filter((id) => !unasked.has(id));
  const record = (given: object | undefined): OsvRecord => {
    if (!given) return { modified: 'x', advisories: [], unreadable: true };
    const { advisories, withdrawn, unreadable } = parseOsv(JSON.stringify(given));
    return { modified: 'x', advisories, ...(withdrawn && { withdrawn }), ...(unreadable !== undefined && { unreadable: true as const }) };
  };
  return {
    v: 1,
    at: AT,
    installed: installedOf(packages),
    answers: {
      ...(said.osv !== false && {
        osv: { at: AT, asked: ids.map((id) => [question(id).ecosystem, question(id).name, question(id).version, (said.osv || {})[id] ?? []]), records: Object.entries(said.records ?? {}).map(([id, r]) => [id, record(r)]) },
      }),
      ...(said.packagist !== false && { packagist: { at: AT, asked: ids.map(question).filter((q) => q.ecosystem === 'php').map((q) => q.name), ...parsePackagist(JSON.stringify({ advisories: said.packagist ?? {} })) } }),
      ...(said.malware !== false && { 'packagist-malware': { at: AT, ...parseMalware(JSON.stringify({ filter: { malware: said.malware ?? {} } })) } }),
      ...(said.exploited !== false && { kev: { at: AT, date: AT, cves: said.exploited ?? [] } }),
    },
    failed: {},
    ...change,
  };
}
