/** `lay security`: reads the lockfiles, asks online after a yes, prints the report, and says how it ended. */
import { statSync } from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { readArgs } from '../args.js';
import { compareStrings } from '../model/types.js';
import { projectKey, resolveOutDir } from '../store/outdir.js';
import { loadConfigDetailed } from '../system/runtime/config.js';
import { type Tell, questionsOf, runCheck } from './check.js';
import { readInstalled } from './installed/index.js';
import type { Fetch } from './net.js';
import { OLD_DAYS, buildReport, count, firstOf } from './report.js';
import { SERVICES, type Settings, agreed, readCheck, readSettings, servicesFor, writeCheck, writeSettings } from './saved.js';
import { FORMATS, type Format, formatReport } from './text.js';
import type { Installed, Report, ReportRow, ServiceId } from './types.js';
import { SECURITY_USAGE } from './usage.js';

export interface SecurityIO {
  stdout(text: string): void;
  stderr(text: string): void;
  cwd: string;
  /** Asks the person. Undefined when there is no terminal to ask in. */
  ask?: (question: string) => Promise<string | undefined>;
  fetch?: Fetch;
}

/** One scale: each level holds the ones before it. */
const LEVELS = ['malware', 'exploited', 'critical', 'high'] as const;
export type FailOn = (typeof LEVELS)[number];

/** The first level this row counts for. Not rated can be anything, so it counts as critical. */
function levelOf(row: ReportRow): number {
  if (row.malware) return 0;
  if (row.exploited) return 1;
  return row.severity === 'critical' || row.severity === 'unrated' ? 2 : row.severity === 'high' ? 3 : LEVELS.length;
}

/** A check of fewer records is done before anyone wonders. */
const MANY_RECORDS = 25;
const TELL_EVERY_MS = 5000;

/** Says what a long check is doing, a line at a time: stderr can be a file. */
export function progress(say: (line: string) => void, now: () => number = Date.now): Tell {
  let long = false;
  let last = 0;
  return {
    records(read, of) {
      if (of < MANY_RECORDS) return;
      if (read === 0) {
        say(`Reading ${count(of, 'advisory', 'advisories')}...`);
        long = true;
        last = now();
      } else if (read < of && now() - last >= TELL_EVERY_MS) {
        say(`  ${read} of ${of}`);
        last = now();
      }
    },
    fixes() {
      if (long) say('Looking for versions that fix them...');
    },
  };
}

/** How the command ends, and why, one sentence each. */
export function exitCode(r: Report, failOn: FailOn | undefined, accepted: readonly string[]): { code: 0 | 1 | 2; why: string[] } {
  if (!r.ran) return { code: 2, why: [] };
  const names = new Set(r.notChecked.map((n) => n.what));
  const why = accepted.filter((name) => !names.has(name)).map((name) => `"${name}" is not in the list of what is not checked.`);
  if (failOn === undefined) return { code: 0, why };

  const counted = r.groups.flatMap((g) => g.rows).filter((row) => levelOf(row) <= LEVELS.indexOf(failOn));
  // malware runs when it is installed, and what is exploited is worth a look anywhere
  const isLeftOut = (row: ReportRow): boolean => row.dev && !row.malware && !row.exploited;
  const leftOut = counted.filter(isLeftOut).length;
  const findings = counted.length - leftOut;
  if (leftOut > 0) why.push(`${count(leftOut, 'finding')} ${leftOut === 1 ? 'is for development only, and does' : 'are for development only, and do'} not count.`);
  if (findings > 0) why.push(`${count(findings, 'finding')} at or above "${failOn}".`);

  const late = r.services.filter((s) => s.state !== 'ok');
  for (const s of late) why.push(`${s.label} could not be asked, or its answer is older than ${OLD_DAYS} days.`);
  const open = [...names].filter((name) => !accepted.includes(name)).sort(compareStrings);
  if (open.length > 0) {
    why.push(`${count(open.length, 'thing')} ${open.length === 1 ? 'is' : 'are'} not checked: ${firstOf(open, 5)}. To accept one, give its exact name: --accept-unchecked "${open[0]}"`);
  }
  return { code: findings > 0 ? 1 : late.length > 0 || open.length > 0 ? 2 : 0, why };
}

const SHORT: Record<ServiceId, string> = { osv: 'OSV', packagist: 'Packagist', 'packagist-malware': 'Packagist', kev: 'CISA' };
const MAX_NAMES = 10;

/** Everything a person should know before the first request. */
export function aboutSending(installed: Installed, needed: readonly ServiceId[]): string[] {
  const questions = questionsOf(installed);
  const php = new Set(questions.filter((q) => q.ecosystem === 'php').map((q) => q.name)).size;
  const kept = new Set(installed.packages.filter((p) => p.notSent).map((p) => `${p.ecosystem}/${p.name}`)).size;
  const unknown = [...new Set(installed.packages.filter((p) => p.originUnknown && !p.notSent).map((p) => p.name))].sort(compareStrings);
  const plain = unknown.filter((name) => !name.startsWith('@'));
  // every scope, however many: a private one must not be behind "and 5 more"
  const scopes = [...new Set(unknown.filter((name) => name.startsWith('@')).map((name) => name.slice(0, name.indexOf('/'))))];
  const places = [...(plain.length > 0 ? [firstOf(plain, MAX_NAMES)] : []), ...(scopes.length > 0 ? [`all in ${scopes.join(', ')}`] : [])];
  const lists = [
    ...(needed.includes('packagist-malware') ? ["  Packagist's list of malware (repo.packagist.org)"] : []),
    ...(needed.includes('kev') ? ["  CISA's list of exploited vulnerabilities (www.cisa.gov)"] : []),
  ];
  return [
    ...(questions.length > 0
      ? [
          `It sends the names and versions of ${count(questions.length, 'installed package')}, and nothing else about this project:`,
          `  OSV (api.osv.dev): ${count(questions.length, 'name with its version', 'names with their versions')}`,
          ...(needed.includes('packagist') ? [`  Packagist (packagist.org): ${count(php, 'PHP name')}`] : []),
        ]
      : ['It sends nothing about this project.']),
    `It also downloads ${lists.length === 1 ? 'one public list' : 'two public lists'}:`,
    ...lists,
    'Each of them sees the internet address of this computer.',
    '',
    ...(kept === 1 ? ['1 package is not sent, because it is private or does not come from the public registry.'] : []),
    ...(kept > 1 ? [`${kept} packages are not sent, because they are private or do not come from the public registry.`] : []),
    ...(questions.length > 0 ? ['Private packages are left out as far as lay can recognise them. One on the public npm registry looks like any other.'] : []),
    ...(unknown.length > 0 ? [`The lockfile does not say where ${unknown.length} of the packages ${unknown.length === 1 ? 'comes' : 'come'} from. Check that none is private: ${places.join(', and ')}`] : []),
  ];
}

export const consentText = (installed: Installed, needed: readonly ServiceId[]): string =>
  [
    'lay security looks up known vulnerabilities online. Nothing has been sent yet.',
    '',
    ...aboutSending(installed, needed),
    'To keep a name on this computer, answer no and put it in lay.config.json: {"security":{"neverSend":["@acme/*"]}}',
    '',
    'A yes counts for this project until you run: lay security --online off',
    '',
    'Ask them? [y/N] ',
  ].join('\n');

/** Undefined without a terminal: a script gets no question it cannot answer. */
function askInTerminal(question: string): Promise<string | undefined> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return Promise.resolve(undefined);
  // on stderr: stdout is for the report
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    // Ctrl+C and the end of the input are a no
    terminal.once('close', () => resolve(''));
    terminal.once('SIGINT', () => terminal.close());
    terminal.question(question, (answer) => {
      resolve(answer);
      terminal.close();
    });
  });
}

function oneOf<T extends string>(option: string, value: string | undefined, all: readonly T[]): T | undefined {
  if (value === undefined || (all as readonly string[]).includes(value)) return value as T | undefined;
  throw new Error(`--${option} must be one of ${all.join(', ')} (got "${value}")`);
}

function refuse(why: string): never {
  throw new Error(`${why}. Nothing was sent: that file may name packages that must stay here`);
}

function folder(cwd: string, given: string | undefined): string {
  const root = path.resolve(cwd, given ?? '.');
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a directory: ${root}`);
  return root;
}

/** Throws for wrong use, which the caller ends with 2. */
export async function runSecurityCommand(args: string[], io: SecurityIO): Promise<number> {
  const { values, positionals } = readArgs({
    args,
    allowPositionals: true,
    options: {
      format: { type: 'string', short: 'f' },
      json: { type: 'boolean' },
      online: { type: 'string' },
      'fail-on': { type: 'string' },
      'accept-unchecked': { type: 'string', multiple: true },
      out: { type: 'string' },
      config: { type: 'string' },
      exclude: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    io.stdout(SECURITY_USAGE);
    return 0;
  }
  const format: Format = oneOf('format', values.json ? 'json' : values.format, FORMATS) ?? 'text';
  const online = oneOf('online', values.online, ['on', 'off'] as const);
  const failOn = oneOf('fail-on', values['fail-on'], LEVELS);
  if (positionals.length > 1) throw new Error(`one folder at a time (got ${positionals.length})`);
  const root = folder(io.cwd, positionals[0]);
  const outDir = resolveOutDir({ root, out: values.out, cwd: io.cwd });
  const project = projectKey(root);
  // before anything that can go wrong: whoever says "off" must be able to rely on it
  if (online === 'off') await writeSettings(outDir, project, { online: 'off' });
  const { config, warnings, broken } = loadConfigDetailed(root, values.config === undefined ? undefined : path.resolve(io.cwd, values.config));
  if (broken !== undefined) refuse(broken);
  for (const warning of warnings) io.stderr(`lay: warning: ${warning}\n`);
  const { installed, broken: unreadable, unused } = readInstalled(root, { ...config, exclude: [...(config.exclude ?? []), ...(values.exclude ?? [])] });
  if (unreadable !== undefined) refuse(unreadable);
  if (unused.length > 0) io.stderr(`lay: no installed package matches these entries of "neverSend": ${firstOf(unused, MAX_NAMES)}\n`);
  const needed = servicesFor(installed);
  let settings = readSettings(outDir, project);
  const say = async (to: Settings): Promise<void> => {
    settings = to;
    await writeSettings(outDir, project, to);
  };
  const before = typeof settings.online === 'object' ? settings.online.services : [];
  const yes = (): Settings => ({ online: { at: new Date().toISOString(), services: SERVICES.filter((id) => before.includes(id) || needed.includes(id)) } });
  if (online === 'on') {
    // the same words as in the question: nobody reads one in a script
    if (needed.length > 0 && !agreed(settings, needed)) io.stderr(`${aboutSending(installed, needed).join('\n')}\n\n`);
    await say(yes());
  }

  if (needed.length > 0 && settings.online !== 'off' && !agreed(settings, needed)) {
    const answer = await (io.ask ?? askInTerminal)(consentText(installed, needed));
    if (answer === undefined) {
      io.stderr(`lay: nothing was sent: lay asks first, and there is no terminal here. To agree for this project, run: lay security --online on\n`);
      return 2;
    }
    if (/^\s*y(?:es)?\s*$/i.test(answer)) await say(yes());
    else io.stderr('Nothing was sent.\n');
  }

  let check = readCheck(outDir);
  if (installed.lockfiles.length > 0 && (needed.length === 0 || agreed(settings, needed))) {
    const names = [...new Set(needed.map((id) => SHORT[id]))];
    if (names.length > 0) io.stderr(`Asking ${names.join(', ').replace(/, ([^,]+)$/, ' and $1')} about ${count(questionsOf(installed).length, 'package')}...\n`);
    check = await runCheck({ installed, ...(check !== undefined && check !== 'damaged' && { before: check }), fetch: io.fetch ?? globalThis.fetch, now: () => new Date(), tell: progress((line) => io.stderr(`${line}\n`)) });
    await writeCheck(outDir, check);
  } else if (settings.online === 'off' && needed.length > 0) {
    io.stderr('Asking online is off for this project. To turn it on: lay security --online on\n');
  }

  const report = buildReport({ check, installed, now: new Date(), off: settings.online === 'off' });
  io.stdout(formatReport(report, format));
  const { code, why } = exitCode(report, failOn, values['accept-unchecked'] ?? []);
  for (const line of why) io.stderr(`lay: ${line}\n`);
  return code;
}
