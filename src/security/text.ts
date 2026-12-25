/** The report as text for a terminal, as Markdown, and as JSON. */
import { compareStrings } from '../model/types.js';
import { firstOf } from './report.js';
import type { NotCheckedReason, Report } from './types.js';

export type Format = 'text' | 'md' | 'json';
export const FORMATS: readonly Format[] = ['text', 'md', 'json'];

const HEADINGS: Record<NotCheckedReason, string> = {
  'not-from-registry': 'From git, a file, a folder or a web address, so not sent',
  'other-registry': 'From another registry, so not sent',
  'other-source': 'PHP packages from neither Packagist nor Drupal, so not sent',
  'never-send': 'Named in "neverSend", so not sent',
  version: 'In a version that cannot be looked up, such as a branch',
  name: 'With a name no public registry allows',
  'no-lockfile': 'Projects without a lockfile',
  'not-in-lockfile': 'Projects the lockfile above them does not hold',
  'not-locked': 'Asked for in package.json or composer.json, and not in the lockfile',
  'generated-folder': 'In folders for generated files, so not read',
  'lockfile-above': 'Projects with their lockfile above the folder that was checked',
  unreadable: 'Files and folders lay cannot read',
  'linked-folder': 'Links to folders outside the project, so not read',
  'unknown-format': 'Lockfiles in a format lay does not know',
  'left-out': 'Left out by the settings',
  'other-language': 'Languages lay does not check',
  'too-many-files': 'More files than lay looks through',
  'not-asked': 'Not asked about yet',
  'advisory-rule': 'With a rule about versions that lay cannot read',
};
/** Where the heading does not say it all. */
const WITH_DETAIL = new Set<NotCheckedReason>(['not-locked', 'unreadable', 'unknown-format', 'other-language', 'too-many-files', 'not-asked', 'advisory-rule']);
/** Names in a line of the text. The other formats have all. */
const MAX_NAMES = 5;
const INDENT = ' '.repeat(13);

type Missing = Report['notChecked'][number];

const nameOf = (n: Missing): string => `${n.what}${n.file === n.what && n.line !== undefined ? `:${n.line}` : ''}`;

function asText(r: Report): string {
  const out = [...r.first];
  for (const group of r.groups) {
    out.push('', `${group.title} (${group.rows.length})`);
    for (const row of group.rows) {
      out.push(`  ${row.head.severity.padEnd(10)} ${row.package} ${row.version}   ${row.fix ? '-> ' : ''}${row.head.fix}`);
      out.push(...[...row.lines, ...row.sites.map((s) => `at ${s.file}:${s.line}`)].map((line) => INDENT + line));
    }
  }
  if (r.notChecked.length > 0) {
    out.push('', `NOT CHECKED (${r.notChecked.length})`);
    const reasons = [...new Set(r.notChecked.map((n) => n.reason))].sort((a, b) => compareStrings(HEADINGS[a], HEADINGS[b]));
    for (const reason of reasons) {
      const names = r.notChecked.filter((n) => n.reason === reason).map((n) => (WITH_DETAIL.has(reason) && n.detail !== undefined ? `${nameOf(n)} (${n.detail})` : nameOf(n)));
      out.push(`  ${HEADINGS[reason]}: ${firstOf([...new Set(names)], MAX_NAMES, ',')}`);
    }
  }
  return `${out.join('\n')}\n`;
}

/**
 * Text that stays text where the report is posted: no cell, link, picture or tag of its own, and nobody is
 * called. An empty comment breaks what GitHub would turn into a link, and is not seen.
 */
const plain = (text: string): string =>
  text
    .replace(/[\\`*_[\]<>|~]/g, '\\$&')
    .replace(/@(?=\w)|#(?=\d)|:(?=\/\/)|\bwww(?=\.)|\bGH(?=-\d)/gi, '$&<!-- -->');

function asMarkdown(r: Report): string {
  const out = ['# Security check', '', ...r.first.flatMap((line) => [plain(line), ''])];
  for (const group of r.groups) {
    out.push(`## ${group.title} (${group.rows.length})`, '', '| Severity | Package | Version | Fix | Known as | Where |', '|---|---|---|---|---|---|');
    for (const row of group.rows) {
      const known = [...row.ids.map((i) => `[${plain(i.id)}](${i.url}) ${plain(i.title)}`.trimEnd()), ...row.lines.slice(1).map(plain)];
      const cells = [row.head.severity, plain(row.package), plain(row.version), plain(row.head.fix), known.join('<br>'), row.sites.map((s) => plain(`${s.file}:${s.line}`)).join('<br>')];
      out.push(`| ${cells.join(' | ')} |`);
    }
    out.push('');
  }
  if (r.notChecked.length > 0) out.push(`## NOT CHECKED (${r.notChecked.length})`, '', ...r.notChecked.map((n) => `- ${plain(nameOf(n))}: ${plain(n.text)}`), '');
  return `${out.join('\n').trimEnd()}\n`;
}

export function formatReport(r: Report, format: Format): string {
  if (format === 'json') return `${JSON.stringify(r, null, 2)}\n`;
  return format === 'md' ? asMarkdown(r) : asText(r);
}
