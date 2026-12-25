/** composer.lock. */
import { compareStrings } from '../../model/types.js';
import { isRecord } from '../../system/runtime/util.js';
import type { InstalledPackage } from '../types.js';
import { normalizeComposer } from '../versions/composer.js';
import { type LockReader, pairs, readJson, text, unreadable } from './graph.js';
import { hostOf } from './registries.js';

const MAX_PARENTS = 20;

/** Composer writes where it reports an installation: only Packagist and Drupal have these. */
const PUBLIC = new Set(['packagist.org', 'packages.drupal.org']);

function notSent(entry: Record<string, unknown>, version: string): InstalledPackage['notSent'] {
  if (isRecord(entry.dist) && entry.dist.type === 'path') return { reason: 'not-from-registry', detail: 'a folder' };
  const address = text(entry['notification-url']);
  if (address === undefined || !PUBLIC.has(hostOf(address) ?? '')) return { reason: 'other-source' };
  // a branch: "dev-main", "2.x-dev"
  const normal = normalizeComposer(version);
  return normal === undefined || normal.startsWith('dev-') || normal.includes('.9999999') ? { reason: 'version' } : undefined;
}

export const readComposerLock: LockReader = ({ file, text: source, manifests }) => {
  const { value, lineOf } = readJson(source);
  if (!isRecord(value) || !Array.isArray(value.packages)) throw unreadable();
  const manifest = manifests.get('');
  const direct = new Set([...pairs(manifest?.require), ...pairs(manifest?.['require-dev'])].map(([name]) => name.toLowerCase()));
  const parents = new Map<string, Set<string>>();
  const found: InstalledPackage[] = [];
  // the project's own packages in folders beside it: their needs are in this file too
  const covers = new Set(['']);
  const held = new Set<string>();
  for (const [list, dev] of [[value.packages, false], [value['packages-dev'] ?? [], true]] as const) {
    if (!Array.isArray(list)) throw unreadable();
    for (const entry of list as unknown[]) {
      if (isRecord(entry) && isRecord(entry.dist) && entry.dist.type === 'path' && typeof entry.dist.url === 'string') covers.add(entry.dist.url.replace(/\\/g, '/'));
      const name = isRecord(entry) ? text(entry.name)?.toLowerCase() : undefined;
      const version = isRecord(entry) ? text(entry.version) : undefined;
      if (!isRecord(entry) || name === undefined || version === undefined) throw unreadable(isRecord(entry) ? lineOf(entry) : undefined);
      // a package can stand in for others
      for (const known of [name, ...[...pairs(entry.replace), ...pairs(entry.provide)].map(([other]) => other.toLowerCase())]) held.add(known);
      for (const [need] of pairs(entry.require)) {
        const key = need.toLowerCase();
        parents.set(key, (parents.get(key) ?? new Set()).add(name));
      }
      const why = notSent(entry, version);
      found.push({ ecosystem: 'php', name, version: version.replace(/^v(?=\d)/i, ''), lockfile: file, line: lineOf(entry), dev, direct: direct.has(name), parents: [], ...(why && { notSent: why }) });
    }
  }
  for (const p of found) p.parents = [...(parents.get(p.name) ?? [])].filter((name) => name !== p.name).sort(compareStrings).slice(0, MAX_PARENTS);
  found.sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.version, b.version));
  return { format: 'composer', packages: found, own: [], covers, holds: (_folder, name) => held.has(name.toLowerCase()) };
};
