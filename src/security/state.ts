/**
 * Everything a report and a check are made of, read from the disk in the moment it is needed: one way for the
 * command, the page and the AI tool, so that they show the same rows and nobody is asked against a "no".
 */
import { compareStrings } from '../model/types.js';
import { fileKey, patiently, prepareOutDir, projectKey } from '../store/outdir.js';
import { checkExclude, loadConfigDetailed } from '../system/runtime/config.js';
import { type Tell, runCheck } from './check.js';
import { type History, mergeHistory } from './history.js';
import { readInstalled } from './installed/index.js';
import { AskingStopped, type Fetch } from './net.js';
import { buildReport } from './report.js';
import { type Settings, agreed, namesIn, readAgreed, readCheckOf, readFollowed, readSettings, rememberKept, saveCheck, servicesFor, withKept } from './saved.js';
import type { Installed, Report, SavedCheck, ServiceId } from './types.js';

export interface Place {
  root: string;
  outDir: string;
  /** Given beside the project's own settings: an absolute path, and what is left out. */
  config?: string;
  exclude?: readonly string[];
}

/** What the lockfiles and the settings files say. Reading it takes up to a second. */
export interface Project {
  installed: Installed;
  /** Why nothing may be sent: a file that may name packages which must stay here cannot be read. */
  broken?: string;
  warnings: string[];
  /** The entries of "neverSend" in force, and those that match nothing. */
  neverSend: string[];
  unused: string[];
  /** Absolute paths of everything that can change this. */
  files: string[];
}

export interface State extends Project {
  place: Place;
  /** Its `projectKey`. */
  project: string;
  needed: ServiceId[];
  /** "npm/@acme/ui": the names a check would send, and those that stay here. */
  sent: ReadonlySet<string>;
  kept: string[];
  /** The options of `place` that can change that. */
  view: string;
  settings: Settings;
  check: SavedCheck | 'damaged' | undefined;
  history: History;
}

/** Throws only when the given config file or `exclude` cannot be used. */
export function readProject({ root, config: given, exclude = [] }: Place): Project {
  checkExclude(exclude);
  const { config, warnings, broken } = loadConfigDetailed(root, given);
  const found = readInstalled(root, { ...config, exclude: [...(config.exclude ?? []), ...exclude] });
  return { ...found, warnings, files: [...found.files, ...(given === undefined ? [] : [given])], ...(broken !== undefined && { broken }) };
}

/** In whatever way and order the options are written: the same look at the project has to have the same name. */
const viewOf = ({ config, exclude = [] }: Place): string => JSON.stringify([config === undefined ? '' : fileKey(config), ...[...new Set(exclude)].sort(compareStrings)]);

/** The project with what lay keeps about it. */
export function withSaved(place: Place, read: Project): State {
  const { root, outDir } = place;
  const project = projectKey(root);
  const check = readCheckOf(outDir, project);
  return { ...read, place, project, view: viewOf(place), needed: servicesFor(read.installed), ...namesIn(read.installed), settings: readAgreed(outDir, project, check), check, history: readFollowed(outDir, project, check) };
}

export const readState = (place: Place): State => withSaved(place, readProject(place));

const UNREAD: Project = { installed: { lockfiles: [], packages: [], notChecked: [] }, warnings: [], neverSend: [], unused: [], files: [] };

/** For showing alone. When the project cannot be read as it is now: as the last check saw it, and `broken` says why. */
export function readToShow(place: Place, read: () => Project = () => readProject(place)): State {
  let found: Project;
  try {
    found = read();
  } catch (err) {
    found = { ...UNREAD, broken: (err as Error).message };
  }
  const state = withSaved(place, found);
  const { check, broken } = state;
  return broken === undefined || check === undefined || check === 'damaged' ? state : { ...state, installed: check.installed, needed: servicesFor(check.installed), ...namesIn(check.installed) };
}

/** Whether lay may ask everyone this project needs, as it is now, and send what it would send. */
export const isAgreed = (state: State): boolean => state.needed.length === 0 || agreed(state.settings, state);

/** Whether something stays here now that the yes does not know of yet. */
export const isKeptAnew = (state: State): boolean => withKept(state.settings, state) !== state.settings;

/** Writes that down: when it would be sent one day, lay asks again. */
export async function remember(state: State): Promise<State> {
  try {
    return { ...state, settings: await rememberKept(state.place.outDir, state.project, state.settings, state) };
  } catch (err) {
    throw new Error(`lay could not write down which names have to stay on this computer: ${(err as Error).message}`);
  }
}

export const reportOf = ({ check, installed, history, settings }: State, now: Date): Report => buildReport({ check, installed, history, now, off: settings.online === 'off' });

export interface Asking {
  fetch: Fetch;
  now: () => Date;
  tell?: Tell;
  /** The end of lay ends the check. */
  signal?: AbortSignal;
  /** Checks from before that are only here: they are saved with this one. */
  earlier?: readonly SavedCheck[];
  /** The settings on the disk with what only this lay knows yet of the names that have to stay here. */
  known?: (saved: Settings) => Settings;
}

/**
 * Asks everyone, and keeps the answers. Nothing is sent unless the yes covers what this state needs; the yes is
 * looked at again before every request. `unsaved`: why the answers are only here and not on the disk.
 */
export async function askAll(state: State, { fetch, now, tell, signal, earlier, known = (saved) => saved }: Asking): Promise<State & { unsaved?: string }> {
  const { place, project, installed, check: last } = state;
  if (state.broken !== undefined) throw new Error(`${state.broken}. Nothing was sent: that file may name packages that must stay here`);
  if (!isAgreed(state)) throw new Error('nothing was sent: nobody agreed to it');
  let stopped: AskingStopped | undefined;
  /** Why lay may not go on. */
  const whyNot = async (): Promise<AskingStopped | undefined> => {
    if (signal?.aborted) return new AskingStopped('lay ended while it was asking.');
    if (state.needed.length === 0) return undefined;
    try {
      const settings = known(await patiently(() => readSettings(place.outDir, project)));
      if (agreed(settings, state)) return undefined;
      if (settings.online === 'off') return new AskingStopped('Asking online was switched off while lay was asking, so it stopped.');
      return new AskingStopped('While lay was asking, something of it turned out to have to stay on this computer, so it stopped.', false);
    } catch (err) {
      return new AskingStopped(`lay could not read whether it may go on asking, so it stopped: ${(err as Error).message}`, false);
    }
  };
  const look = async (): Promise<void> => {
    stopped ??= await whyNot();
    if (stopped) throw stopped;
  };
  // before anything is sent: what cannot be written down would go out one day without a question, and answers nobody can keep are not worth it
  await patiently(() => prepareOutDir(place.outDir));
  if (isKeptAnew(state)) await remember(state);
  const watched: Fetch = async (url, init = {}) => {
    await look();
    try {
      return await fetch(url, { ...init, ...(signal && { signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal }) });
    } catch (err) {
      if (signal?.aborted) await look();
      throw err;
    }
  };
  const made = await runCheck({ installed, ...(last !== undefined && last !== 'damaged' && { before: last }), seen: state.history.seen, fetch: watched, now, ...(tell && { tell }) });
  // half an answer is none
  await look();
  const scope = { ...(place.config !== undefined && { config: place.config }), ...(place.exclude?.length && { exclude: [...place.exclude] }) };
  const check: SavedCheck = { ...made, project, ...(Object.keys(scope).length > 0 && { scope }) };
  try {
    return { ...state, ...(await saveCheck(place.outDir, project, check, now(), earlier)) };
  } catch (err) {
    return { ...state, check, history: mergeHistory(state.history, check), unsaved: `the answers could not be saved: ${(err as Error).message}` };
  }
}
