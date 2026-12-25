/**
 * The security check behind the page of `lay serve`: what it shows, what its buttons do, and the check once a
 * day. Nothing of the project is read before Security is opened, and nothing is sent without the yes to the very
 * question that would be asked in that moment.
 */
import { readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { FileBusy, patiently, projectKey } from '../store/outdir.js';
import { isRecord } from '../system/runtime/util.js';
import { addSnooze, dayOf, mergeHistory, removeSnooze, snoozeOf } from './history.js';
import { type Match, matchInstalled } from './match.js';
import { AskingStopped, type Fetch } from './net.js';
import { MAX_NAMES, dailyWaits, questionFor } from './question.js';
import { firstOf, markOf, rowKey } from './report.js';
import { CHECK_FILE, HISTORY_FILE, Outdated, SETTINGS_FILE, type Seen, type Settings, afterYes, changeHistory, changeSettings, readSettings, saveCheck, withKept, withSeen } from './saved.js';
import { type Place, type Project, type State, askAll, isAgreed, isKeptAnew, readProject, readState, readToShow, reportOf } from './state.js';
import type { SavedCheck, SecurityAnswer } from './types.js';

const HOUR_MS = 3_600_000;
/** How often lay looks whether a day has passed. */
const LOOK_MS = 5 * 60_000;
/** How often it looks whether a file is another one now, while a page is open: one of lay's, or a lockfile. */
const FILES_MS = 2000;
/** How old what lay knows of the project may be when a page asks: longer when reading takes long. */
const READ_AGAIN_MS = 10_000;
const MAX_DAYS = 365;
const MAX_REASON = 500;

/** So many checks that could not be saved are kept in memory. */
const MAX_UNSAVED = 20;
const FORGETFUL = 'lay cannot write down now which names have to stay on this computer, and tries again. Until then it sends nothing.';
export const ON_THE_NETWORK = 'the buttons are off while lay listens on the network; use "lay security" in a terminal';

/** A button that did nothing, and why. `status` as in HTTP: 400 is a mistake in the request, 409 means that something changed. */
export class Refused extends Error {
  override name = 'Refused';
  constructor(
    readonly status: 400 | 403 | 409,
    message: string,
  ) {
    super(message);
  }
}

export interface SecurityService {
  answer(): SecurityAnswer;
  /** `{ yes }`: the answer to the question with this mark. `{}`: "Check now". Does not wait for the end. */
  check(body: unknown): Promise<SecurityAnswer>;
  /** `{ row, mark, until, reason }` */
  snooze(body: unknown): Promise<SecurityAnswer>;
  /** `{ row }` */
  unsnooze(body: unknown): Promise<SecurityAnswer>;
  /** `{ online: false }`, `{ daily }` or both. */
  settings(body: unknown): Promise<SecurityAnswer>;
  /** `revision` grows with everything that a page shows. `checked`: there is an answer to count. */
  brief(): { revision: number; checked: boolean };
  pageOpened(): void;
  /** Files that count for `readInstalled` have changed. */
  filesChanged(): void;
  /** Ends when no check is running. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

export interface SecurityOptions {
  place: Place;
  /** False: lay listens on the network. Then every button is off, and lay checks nothing by itself. */
  canChange: boolean;
  fetch: Fetch;
  /** How many pages are open. */
  pages: () => number;
  /** What a page shows has changed. */
  changed: () => void;
  log: (line: string) => void;
}

/** Where so many files are looked for in one folder, reading its names first is faster: most of them are not there. */
const MANY_IN_ONE = 4;

/** Which of these files, all of one folder, may be there. */
function mayBeThere(folder: string, files: string[]): string[] {
  if (files.length < MANY_IN_ONE) return files;
  try {
    const names = new Set(readdirSync(folder).map((name) => name.toLowerCase()));
    return files.filter((file) => names.has(path.basename(file).toLowerCase()));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : files;
  }
}

/** Time and size of files, in one text: another one as soon as something is written. `times`: of those that are there. */
function lookAt(files: readonly string[]): { prints: string; times: number[] } {
  const inFolder = new Map<string, string[]>();
  for (const file of files) {
    const folder = path.dirname(file);
    const list = inFolder.get(folder);
    if (list) list.push(file);
    else inFolder.set(folder, [file]);
  }
  const prints = new Map<string, string>();
  const times: number[] = [];
  for (const [folder, all] of inFolder) {
    for (const file of mayBeThere(folder, all)) {
      try {
        const stat = statSync(file, { throwIfNoEntry: false });
        if (!stat) continue;
        prints.set(file, `${stat.mtimeMs}/${stat.size}`);
        times.push(stat.mtimeMs);
      } catch {
        prints.set(file, '?');
      }
    }
  }
  return { prints: files.map((file) => prints.get(file) ?? '-').join(), times };
}
const printsOf = (files: readonly string[]): string => lookAt(files).prints;

type Kind = 'string' | 'boolean';
/** The fields of a request. One that nobody knows is a mistake, not something to pass over. */
function fieldsOf<K extends string>(body: unknown, known: Record<K, Kind>): Partial<Record<K, unknown>> {
  if (!isRecord(body)) throw new Refused(400, 'the request must be a JSON object');
  for (const [name, value] of Object.entries(body)) {
    const kind = Object.hasOwn(known, name) ? known[name as K] : undefined;
    if (kind === undefined) throw new Refused(400, 'the request has a field lay does not know');
    if (typeof value !== kind) throw new Refused(400, `"${name}" must be a ${kind}`);
  }
  return body as Partial<Record<K, unknown>>;
}

/** The day so many days from now, in the time of this computer. */
const dayIn = (now: Date, days: number): string => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 12));

/** Whether this is a day of the calendar. */
function isDay(day: string): boolean {
  const date = new Date(`${day}T12:00:00`);
  return /^\d{4}-\d\d-\d\d$/.test(day) && !Number.isNaN(date.getTime()) && dayOf(date) === day;
}

export function openSecurity({ place, canChange, fetch, pages, changed, log }: SecurityOptions): SecurityService {
  const { root, outDir } = place;
  const project = projectKey(root);
  const saved = [CHECK_FILE, HISTORY_FILE, SETTINGS_FILE].map((name) => path.join(outDir, name));
  const end = new AbortController();

  /** The project as it was read last, or why it could not be. `until`: a look at its files takes a while, and is not needed before. */
  let known: { read: Project | Error; files: string[]; prints: string; at: number; took: number; until: number } | undefined;
  // not from 0: a page that slept while lay was started again has to see that it is another number
  let revision = Date.now();
  let prints = printsOf(saved);
  let day = dayOf(new Date());
  /** Looking at many files takes a while: then not before this time again. */
  let nextFiles = 0;
  let running: Promise<void> | undefined;
  /** Somebody agreed to more while a check was running. */
  let again = false;
  let problem: string | undefined;
  let lastTry = 0;
  /** Answers that could not be written: `checks` are all of them, the newest last, and `check` is that one. */
  let unsaved: (Pick<State, 'check' | 'history'> & { checks: SavedCheck[] }) | undefined;
  /** What was seen to stay here and is not written down yet. Until then it counts from here: the project may be another one by now. */
  let seen: Seen[] = [];
  /** It could not be written down, and lay tries again. */
  let isForgetful = false;
  let writing: Promise<void> | undefined;
  /** What was shown last, for a moment in which another program holds one of lay's files. */
  let shown: State | undefined;

  const isChecked = (all: string): boolean => all.split(',')[0] !== '-';
  const tell = (): void => {
    revision++;
    changed();
  };
  /** Tells the pages when one of lay's own files is another one now, whoever wrote it, and when a day begins: a snooze can end with it. */
  const look = (): void => {
    const [now, today] = [printsOf(saved), dayOf(new Date())];
    const isLater = today !== day && isChecked(now);
    if (now === prints && !isLater) return;
    prints = now;
    day = today;
    tell();
  };
  const filesChanged = (): void => {
    if (!known) return;
    known = undefined;
    tell();
  };
  /** Without --watch nobody else notices that a lockfile has changed. */
  const lookAtFiles = (): void => {
    const start = Date.now();
    if (!known || start < nextFiles) return;
    if (known.prints !== printsOf(known.files)) filesChanged();
    nextFiles = Date.now() + (Date.now() - start) * 20;
  };

  const readNow = (): Project | Error => {
    try {
      return readProject(place);
    } catch (err) {
      return err as Error;
    }
  };
  const isStillSo = (it: NonNullable<typeof known>): boolean => {
    const start = performance.now();
    // a new folder is in no list of files: loading the page again has to find it
    if (start - it.at > Math.max(READ_AGAIN_MS, it.took * 20)) return false;
    if (start < it.until) return true;
    const isSame = it.prints === printsOf(it.files);
    const took = performance.now() - start;
    if (took > 100) it.until = start + took * 10;
    return isSame;
  };
  const projectNow = (): Project => {
    if (!known || !isStillSo(known)) {
      const [at, start] = [performance.now(), Date.now()];
      const read = readNow();
      const files = read instanceof Error ? [place.config ?? root] : read.files;
      const { prints, times } = lookAt(files);
      // a file that was written meanwhile may have been read before that: then the next one reads again
      const isMoving = times.some((time) => time >= start && time <= Date.now());
      known = { read, files, prints: isMoving ? '' : prints, at, took: performance.now() - at, until: 0 };
    }
    if (known.read instanceof Error) throw known.read;
    return known.read;
  };

  const timeOf = ({ check }: Pick<State, 'check'>): number => (check === undefined || check === 'damaged' ? 0 : Date.parse(check.at));
  const withAllSeen = (settings: Settings): Settings => seen.reduce(withSeen, settings);
  /** With everything that only this lay knows. */
  const withOwn = (state: State): State => ({ ...state, settings: withAllSeen(state.settings), ...(unsaved && timeOf(unsaved) >= timeOf(state) && { check: unsaved.check, history: unsaved.history }) });
  const stateNow = (): State => withOwn(readToShow(place, projectNow));
  /** What a button and a check go by. */
  const stateToSend = async (): Promise<State> => withOwn(await patiently(() => readState(place)));
  /** Only for showing: a button and the daily check read what is there, or fail. */
  const stateToShow = (): State => {
    try {
      return (shown = stateNow());
    } catch (err) {
      if (!(err instanceof FileBusy) || !shown) throw err;
      return withOwn(shown);
    }
  };

  /** What stays here now is asked about on the day it would be sent. Also on the network: it gives nobody a right, and takes one from no one. */
  const writeDown = ({ settings, neverSend, kept, view }: State): void => {
    seen.push({ settings, neverSend, kept, view });
    void writeSeen();
  };
  const writeSeen = async (): Promise<void> => {
    if (writing || seen.length === 0 || end.signal.aborted) return writing;
    let written: Seen[] = [];
    writing = changeSettings(outDir, project, (settings) => {
      written = [...seen];
      return withAllSeen(settings);
    }).then(
      () => {
        seen = seen.filter((s) => !written.includes(s));
        return false;
      },
      (err: Error) => {
        if (!isForgetful) log(`security: lay could not write down which names have to stay on this computer: ${err.message}`);
        return true;
      },
    ).then((failed) => {
      writing = undefined;
      if (failed === isForgetful) return;
      isForgetful = failed;
      tell();
    });
    return writing;
  };

  const answer = (): SecurityAnswer => {
    const now = new Date();
    const state = stateToShow();
    if (isKeptAnew(state)) writeDown(state);
    const { broken, installed, settings, warnings, unused } = state;
    const why = broken !== undefined ? `${broken}. Until that is repaired nothing can be sent: the file may name packages that must stay here.` : isForgetful ? FORGETFUL : problem;
    const offer = canChange ? questionFor(state) : undefined;
    const waits = dailyWaits(state);
    return {
      ...reportOf(state, now),
      ...(running && { busy: true as const }),
      ...(why !== undefined && { problem: why }),
      notes: [...warnings, ...(unused.length > 0 ? [`No installed package matches these entries of "neverSend": ${firstOf(unused, MAX_NAMES)}`] : []), ...(waits === undefined ? [] : [waits])],
      canChange,
      ...(!canChange && { whyNot: ON_THE_NETWORK }),
      canCheck: canChange && broken === undefined && installed.lockfiles.length > 0 && isAgreed(state),
      online: settings.online === undefined || settings.unsure ? 'never' : settings.online === 'off' ? 'off' : 'on',
      daily: settings.daily ?? false,
      ...(offer && { offer }),
      days: { first: dayIn(now, 1), last: dayIn(now, MAX_DAYS) },
    };
  };

  /** What only this lay knows goes to the disk before the next check: otherwise nobody hears that it is gone. */
  const saveFirst = async (): Promise<void> => {
    const newest = unsaved?.checks.at(-1);
    if (!unsaved || !newest) return;
    await saveCheck(outDir, project, newest, new Date(), unsaved.checks.slice(0, -1)).then(() => (unsaved = undefined), () => undefined);
  };
  const run = async (given: State): Promise<void> => {
    lastTry = Date.now();
    try {
      let state = given;
      if (seen.length > 0 || unsaved) {
        await writeSeen();
        if (isForgetful) throw new Error('nothing was sent, because lay could not write down which names have to stay on this computer');
        await saveFirst();
        state = await stateToSend();
      }
      const earlier = unsaved?.checks ?? [];
      const after = await askAll(state, { fetch, now: () => new Date(), signal: end.signal, earlier, known: withAllSeen });
      problem = after.unsaved && `The check worked, and ${after.unsaved}`;
      const { check, history } = after;
      unsaved = after.unsaved === undefined || typeof check !== 'object' ? undefined : { check, history, checks: [...earlier, check].slice(-MAX_UNSAVED) };
      if (problem !== undefined) log(`security: ${problem}`);
    } catch (err) {
      if (err instanceof AskingStopped && err.isWanted) return;
      problem = `The last check did not work: ${(err as Error).message}`;
      log(`security: ${problem}`);
    }
  };
  /** One check at a time. */
  const start = (state: State): void => {
    if (running || end.signal.aborted) return;
    running = run(state).then(() => {
      running = undefined;
      if (again && !end.signal.aborted) {
        again = false;
        startIfAgreed();
      }
      prints = printsOf(saved);
      tell();
    });
    tell();
  };
  const isReady = (state: State): boolean => state.broken === undefined && state.installed.lockfiles.length > 0 && isAgreed(state);
  function startIfAgreed(): void {
    try {
      const state = withOwn(readState(place));
      if (isReady(state)) start(state);
    } catch (err) {
      problem = `The last check did not work: ${(err as Error).message}`;
      log(`security: ${problem}`);
    }
  }

  const askDaily = (): void => {
    if (!canChange || running || isForgetful || end.signal.aborted || pages() === 0) return;
    const settings = readSettings(outDir, project);
    if (!settings.daily || typeof settings.online !== 'object') return;
    const now = new Date();
    const state = stateNow();
    // a check of the future comes from a clock that was wrong
    const checked = timeOf(state) <= now.getTime() ? timeOf(state) : 0;
    const { check, needed } = state;
    const nobody = check !== undefined && check !== 'damaged' && checked >= lastTry && needed.length > 0 && needed.every((id) => check.failed[id]);
    if (now.getTime() - Math.max(checked, Math.min(lastTry, now.getTime())) < (nobody ? HOUR_MS : 24 * HOUR_MS)) return;
    if (isReady(state)) startIfAgreed();
  };

  /** Nobody waits for its answer: what goes wrong must not end lay. */
  const lookDaily = (): void => {
    try {
      askDaily();
    } catch (err) {
      log(`security: the daily check could not begin: ${(err as Error).message}`);
    }
  };

  const change = <T>(work: () => T): T => {
    if (!canChange) throw new Refused(403, ON_THE_NETWORK);
    return work();
  };
  const keep = async (next: (saved: Settings) => Settings): Promise<Settings> => {
    const settings = await changeSettings(outDir, project, next);
    look();
    return settings;
  };

  const keepHistory = async (next: Parameters<typeof changeHistory>[3]): Promise<void> => {
    const history = await changeHistory(outDir, project, new Date(), next);
    // a check that is only here goes on top of what is on the disk now
    if (unsaved) unsaved = { ...unsaved, history: unsaved.checks.reduce((h, check) => (h.check && Date.parse(check.at) < Date.parse(h.check) ? h : mergeHistory(h, check)), history) };
    look();
  };

  /** The row a button was pressed for, as it is now. */
  const matchOf = (state: State, key: unknown): Match => {
    const { check, installed } = state;
    const rows = check === undefined || check === 'damaged' ? [] : matchInstalled({ ...check, installed }).rows;
    const match = rows.find((m) => rowKey(m) === key);
    if (!match) throw new Refused(409, 'the list has changed: this package is not in it any more');
    return match;
  };

  const daily = setInterval(lookDaily, LOOK_MS);
  const files = setInterval(() => {
    void writeSeen();
    if (pages() === 0) return;
    look();
    lookAtFiles();
  }, FILES_MS);
  daily.unref?.();
  files.unref?.();

  return {
    answer,

    check: (body) =>
      change(async () => {
        const { yes } = fieldsOf(body, { yes: 'string' });
        const state = await stateToSend();
        const told = [...seen];
        known = undefined;
        if (state.broken !== undefined) throw new Refused(409, `${state.broken}. Nothing was sent: that file may name packages that must stay here`);
        if (state.installed.lockfiles.length === 0) throw new Refused(409, 'no lockfile lay can read was found, so there is nothing to ask');
        if (yes === undefined) {
          if (!isAgreed(state)) throw new Refused(409, 'nothing was sent: lay needs your answer to its question first');
          start(state);
          return answer();
        }
        const question = questionFor(state);
        if (question?.mark !== yes) throw new Refused(409, 'nothing was sent: the question has changed, so read it again');
        if (question.no !== undefined) {
          await keep((saved) => ({ ...withKept(saved, state), daily: true }));
          lookDaily();
          return answer();
        }
        await keep((saved) => afterYes(saved, state, new Date())).catch((err: unknown) => {
          throw err instanceof Outdated ? new Refused(409, `nothing was sent: ${err.message}, so read it again`) : err;
        });
        // the yes has them, or has released them. What was seen since then is not in it, and that can be a while
        seen = seen.filter((s) => !told.includes(s));
        if (running) again = true;
        else startIfAgreed();
        return answer();
      }),

    snooze: (body) =>
      change(async () => {
        const { row, mark, until, reason: given } = fieldsOf(body, { row: 'string', mark: 'string', until: 'string', reason: 'string' });
        const now = new Date();
        const reason = String(given ?? '').trim();
        const [first, last] = [dayIn(now, 1), dayIn(now, MAX_DAYS)];
        if (row === undefined || mark === undefined) throw new Refused(400, 'the request does not say which row');
        if (reason === '' || reason.length > MAX_REASON) throw new Refused(400, reason === '' ? 'write down a reason' : `the reason is longer than ${MAX_REASON} characters`);
        if (typeof until !== 'string' || !isDay(until) || until < first || until > last) throw new Refused(400, `choose a day from ${first} to ${last}`);
        const match = matchOf(await patiently(stateNow), row);
        if (markOf(match) !== mark) throw new Refused(409, 'what is known about this package has changed: read it again first');
        if (match.advisories.some((j) => j.malware)) throw new Refused(400, 'a malicious package cannot be snoozed');
        await keepHistory((h) => addSnooze(h, match, { until, reason, at: now.toISOString() }));
        return answer();
      }),

    unsnooze: (body) =>
      change(async () => {
        const { row } = fieldsOf(body, { row: 'string' });
        if (row === undefined) throw new Refused(400, 'the request does not say which row');
        const now = new Date();
        const state = await patiently(stateNow);
        const match = matchOf(state, row);
        if (!snoozeOf(state.history, match, now)) throw new Refused(409, 'this package is not snoozed any more');
        await keepHistory((h) => removeSnooze(h, match, state.installed));
        return answer();
      }),

    settings: (body) =>
      change(async () => {
        const { online, daily: isDaily } = fieldsOf(body, { online: 'boolean', daily: 'boolean' });
        if (online === true) throw new Refused(400, 'asking online is switched on by answering its question');
        if (online === undefined && isDaily === undefined) throw new Refused(400, 'the request changes nothing');
        await keep((saved) => ({ ...saved, ...(online === false && { online: 'off' as const }), ...(isDaily !== undefined && { daily: isDaily as boolean }) }));
        lookDaily();
        return answer();
      }),

    brief() {
      look();
      return { revision, checked: isChecked(prints) };
    },

    pageOpened: lookDaily,

    filesChanged,

    async idle() {
      while (running) await running;
    },

    async close() {
      end.abort();
      clearInterval(daily);
      clearInterval(files);
      while (running) await running;
      await writing;
    },
  };
}
