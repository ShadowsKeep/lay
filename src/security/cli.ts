/** `lay security`: reads the lockfiles, asks online after a yes, prints the report, and says how it ended. */
import { statSync } from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { readArgs } from '../args.js';
import { compareStrings } from '../model/types.js';
import { patiently, projectKey, resolveOutDir } from '../store/outdir.js';
import { type Tell, questionsOf } from './check.js';
import { AskingStopped, type Fetch } from './net.js';
import { ABOUT_DAILY, MAX_NAMES, aboutKept, aboutSending, namesOf } from './question.js';
import { OLD_DAYS, count, firstOf } from './report.js';
import { Outdated, afterYes, changeSettings, readSettings } from './saved.js';
import { type State, askAll, isAgreed, isKeptAnew, readState, remember, reportOf } from './state.js';
import { FORMATS, type Format, formatReport } from './text.js';
import type { Report, ReportRow } from './types.js';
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
  const hidden = r.snoozed.rows.filter(({ row }) => levelOf(row) <= LEVELS.indexOf(failOn) && !isLeftOut(row)).length;
  if (hidden > 0) why.push(`${count(hidden, 'finding')} ${hidden === 1 ? 'is snoozed, and does' : 'are snoozed, and do'} not count.`);
  if (findings > 0) why.push(`${count(findings, 'finding')} at or above "${failOn}".`);

  const late = r.services.filter((s) => s.state !== 'ok');
  for (const s of late) why.push(`${s.label} could not be asked, or its answer is older than ${OLD_DAYS} days.`);
  const open = [...names].filter((name) => !accepted.includes(name)).sort(compareStrings);
  if (open.length > 0) {
    why.push(`${count(open.length, 'thing')} ${open.length === 1 ? 'is' : 'are'} not checked: ${firstOf(open, 5)}. To accept one, give its exact name: --accept-unchecked "${open[0]}"`);
  }
  return { code: findings > 0 ? 1 : late.length > 0 || open.length > 0 ? 2 : 0, why };
}

const namesDaily = ({ settings }: State): boolean => settings.daily !== false;
const aboutDaily = (command: string): string => `${ABOUT_DAILY} To switch only that off: ${command} --daily off`;

/** The command as it was typed, to copy: with the options that decide whose settings are meant, and what is sent. */
const commandFor = (folder: string | undefined, { out, config, exclude = [] }: { out?: string; config?: string; exclude?: string[] }): string => {
  const quoted = (text: string): string => (/^[\w./:\\@+~-]+$/.test(text) ? text : `"${text}"`);
  const options = [['--out', out], ['--config', config], ...exclude.map((x) => ['--exclude', x])].flatMap(([name, value]) => (value === undefined ? [] : [`${name} ${quoted(value)}`]));
  return ['lay security', ...(folder === undefined ? [] : [quoted(folder)]), ...options].join(' ');
};

const consentText = (state: State, command: string): string =>
  [
    typeof state.settings.online === 'object' || state.settings.unsure ? 'lay security needs a new answer before it asks online again.' : `lay security looks up known vulnerabilities online.${state.check === undefined ? ' Nothing has been sent yet.' : ''}`,
    ...aboutKept(state),
    '',
    ...aboutSending(state.installed, state.needed),
    'To keep a name on this computer, answer no and put it in lay.config.json: {"security":{"neverSend":["@acme/*"]}}',
    '',
    `A yes counts for this project until you run: ${command} --online off`,
    ...(namesDaily(state) ? [aboutDaily(command)] : []),
    '',
    'Ask them? [y/N] ',
  ].join('\n');

/** For a script: nobody reads there that something private would go out now. */
const refusal = (state: State, command: string): string =>
  ['lay: nothing was sent, because lay needs an answer first.', ...aboutKept(state), `To send that too, answer the question of this command in a terminal: ${command}`, `Or start anew: ${command} --online off, and then ${command} --online on`, 'To keep it here, name it in lay.config.json: {"security":{"neverSend":["@acme/*"]}}'].join('\n');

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
      daily: { type: 'string' },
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
  const daily = oneOf('daily', values.daily, ['on', 'off'] as const);
  const failOn = oneOf('fail-on', values['fail-on'], LEVELS);
  if (positionals.length > 1) throw new Error(`one folder at a time (got ${positionals.length})`);
  const root = folder(io.cwd, positionals[0]);
  const command = commandFor(positionals[0], values);
  const outDir = await patiently(() => resolveOutDir({ root, out: values.out, cwd: io.cwd }));
  const project = projectKey(root);
  // before anything that can go wrong: whoever says "off" must be able to rely on it
  if (online === 'off' || daily !== undefined) {
    await changeSettings(outDir, project, (given) => ({ ...given, ...(online === 'off' && { online }), ...(daily !== undefined && { daily: daily === 'on' }) }));
  }
  const config = values.config === undefined ? undefined : path.resolve(io.cwd, values.config);
  const read = async (): Promise<State> => {
    const now = await patiently(() => readState({ root, outDir, ...(config !== undefined && { config }), ...(values.exclude && { exclude: values.exclude }) }));
    if (now.broken !== undefined) throw new Error(`${now.broken}. Nothing was sent: that file may name packages that must stay here`);
    // also when this run asks nobody in the end: the next one may find another project
    return isKeptAnew(now) ? remember(now) : now;
  };
  let state = await read();
  for (const warning of state.warnings) io.stderr(`lay: warning: ${warning}\n`);
  if (state.unused.length > 0) io.stderr(`lay: no installed package matches these entries of "neverSend": ${firstOf(state.unused, MAX_NAMES)}\n`);
  const yes = async (): Promise<void> => {
    await changeSettings(outDir, project, (saved) => afterYes(saved, state, new Date()));
    // that can take a while, and the project may be another one now
    state = await read();
  };
  if (online === 'on' && !(typeof state.settings.online === 'object' && isAgreed(state))) {
    if (aboutKept(state).length > 0) {
      io.stderr(`${refusal(state, command)}\n`);
      return 2;
    }
    // the same words as in the question: nobody reads one in a script
    if (state.needed.length > 0) io.stderr(`${[...aboutSending(state.installed, state.needed), ...(namesDaily(state) ? [aboutDaily(command)] : [])].join('\n')}\n\n`);
    await yes();
  }

  while (state.settings.online !== 'off' && !isAgreed(state)) {
    const question = consentText(state, command);
    const answer = await (io.ask ?? askInTerminal)(question);
    if (answer === undefined) {
      io.stderr(aboutKept(state).length > 0 ? `${refusal(state, command)}\n` : `lay: nothing was sent: lay asks first, and there is no terminal here. To agree for this project, run: ${command} --online on\n`);
      return 2;
    }
    if (!/^\s*y(?:es)?\s*$/i.test(answer)) {
      io.stderr('Nothing was sent.\n');
      break;
    }
    // the answer is to what was read: somebody may have put a name into "neverSend" meanwhile
    const now = await read();
    const isSame = consentText(now, command) === question && [...now.sent].join() === [...state.sent].join();
    state = now;
    try {
      if (!isSame) throw new Outdated();
      await yes();
    } catch (err) {
      if (!(err instanceof Outdated)) throw err;
      io.stderr('What lay would send has changed while the question was open, so nothing was sent.\n');
      state = await read();
    }
  }
  const { installed, needed } = state;
  if (daily === 'on' && typeof state.settings.online !== 'object') io.stderr(`lay: the daily check needs asking online, which is off. To turn it on: ${command} --online on\n`);

  if (installed.lockfiles.length > 0 && isAgreed(state)) {
    if (needed.length > 0) io.stderr(`Asking ${namesOf(needed)} about ${count(questionsOf(installed).length, 'package')}...\n`);
    try {
      const after = await askAll(state, { fetch: io.fetch ?? globalThis.fetch, now: () => new Date(), tell: progress((line) => io.stderr(`${line}\n`)) });
      if (after.unsaved !== undefined) io.stderr(`lay: warning: ${after.unsaved}\n`);
      state = after;
    } catch (err) {
      if (!(err instanceof AskingStopped)) throw err;
      io.stderr(`lay: ${err.message}\n`);
      // only for the words of the report: as it was, when nobody can read it now
      const settings = await patiently(() => readSettings(outDir, project)).catch(() => state.settings);
      state = { ...state, settings };
    }
  }

  const report = reportOf(state, new Date());
  io.stdout(formatReport(report, format, command));
  const { code, why } = exitCode(report, failOn, values['accept-unchecked'] ?? []);
  for (const line of why) io.stderr(`lay: ${line}\n`);
  return code;
}
