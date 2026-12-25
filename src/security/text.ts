/** The report as text for a terminal, as Markdown, and as JSON. */
import { firstOf, nameOf } from './report.js';
import type { Report } from './types.js';

export type Format = 'text' | 'md' | 'json';
export const FORMATS: readonly Format[] = ['text', 'md', 'json'];

/** Names in a line of the text. The other formats have all. */
const MAX_NAMES = 5;
const INDENT = ' '.repeat(13);

/** What a person types to get what the report wants. The page has buttons for it. */
const TO_RUN: Record<NonNullable<Report['wants']>, (command: string) => string> = {
  ask: (command) => `To ask, run: ${command}`,
  again: (command) => `To ask again, run: ${command}`,
  on: (command) => `To ask online again, run: ${command} --online on`,
};
const above = (r: Report, command: string): string[] => [...r.first, ...(r.wants ? [TO_RUN[r.wants](command)] : [])];
const versionsOf = ({ versions }: { versions: string[] }): string => firstOf(versions, MAX_NAMES);

function asText(r: Report, command: string): string {
  const out = above(r, command);
  for (const group of r.groups) {
    out.push('', `${group.title} (${group.rows.length})`);
    for (const row of group.rows) {
      out.push(`  ${row.head.severity.padEnd(10)} ${row.package} ${row.version}${row.badge ? ` ${row.badge}` : ''}   ${row.fix ? '-> ' : ''}${row.head.fix}`);
      out.push(...[...row.lines, ...row.sites.map((s) => `at ${s.file}:${s.line}`)].map((line) => INDENT + line));
    }
  }
  if (r.notChecked.length > 0) {
    out.push('', `${r.missing.title} (${r.notChecked.length})`);
    for (const { title, names } of r.missing.groups) out.push(`  ${title}: ${firstOf(names, MAX_NAMES, ',')}`);
  }
  const { snoozed, gone } = r;
  if (gone.rows.length > 0) out.push('', `${gone.title} (${gone.rows.length})`, ...gone.rows.map((g) => `  ${g.package} ${versionsOf(g)}   ${g.text} (${firstOf(g.numbers, MAX_NAMES)})`));
  // last, so that nobody misses it
  if (snoozed.rows.length > 0) out.push('', `${snoozed.title} (${snoozed.rows.length})`, ...snoozed.rows.map(({ row, text }) => `  ${row.head.severity.padEnd(10)} ${row.package} ${row.version}   ${text}`));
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

function asMarkdown(r: Report, command: string): string {
  const out = ['# Security check', '', ...above(r, command).flatMap((line) => [plain(line), ''])];
  for (const group of r.groups) {
    out.push(`## ${group.title} (${group.rows.length})`, '', '| Severity | Package | Version | Fix | Known as | Where |', '|---|---|---|---|---|---|');
    for (const row of group.rows) {
      const known = [...row.ids.map((i) => `[${plain(i.id)}](${i.url}) ${plain(i.title)}`.trimEnd()), ...row.lines.slice(1).map(plain)];
      const cells = [row.head.severity, `${plain(row.package)}${row.badge ? ` (${row.badge})` : ''}`, plain(row.version), plain(row.head.fix), known.join('<br>'), row.sites.map((s) => plain(`${s.file}:${s.line}`)).join('<br>')];
      out.push(`| ${cells.join(' | ')} |`);
    }
    out.push('');
  }
  const { snoozed, gone } = r;
  if (r.notChecked.length > 0) out.push(`## ${r.missing.title} (${r.notChecked.length})`, '', ...r.notChecked.map((n) => `- ${plain(nameOf(n))}: ${plain(n.text)}`), '');
  if (gone.rows.length > 0) out.push(`## ${gone.title} (${gone.rows.length})`, '', ...gone.rows.map((g) => plain(`${g.package} ${versionsOf(g)}: ${g.text} (${g.numbers.join(', ')})`)).map((line) => `- ${line}`), '');
  if (snoozed.rows.length > 0) out.push(`## ${snoozed.title} (${snoozed.rows.length})`, '', ...snoozed.rows.map(({ row, text }) => `- ${plain(`${row.package} ${row.version} (${row.head.severity}): ${text}`)}`), '');
  return `${out.join('\n').trimEnd()}\n`;
}

/** `command`: what a person types for this project. */
export function formatReport(r: Report, format: Format, command = 'lay security'): string {
  if (format === 'json') return `${JSON.stringify(r, null, 2)}\n`;
  return format === 'md' ? asMarkdown(r, command) : asText(r, command);
}
