/**
 * What the security check keeps in the project's output folder: the yes to asking online, and the last
 * check. Two files, so that a check that is still running cannot undo a no.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { assertOwnFile, assertPlainFile, prepareOutDir } from '../store/outdir.js';
import { writeFileAtomic } from '../system/persist.js';
import { isRecord } from '../system/runtime/util.js';
import type { Answers, Installed, SavedCheck, ServiceId } from './types.js';

export const CHECK_FILE = 'security.json';
export const SETTINGS_FILE = 'security-settings.json';

export const SERVICES: readonly ServiceId[] = ['osv', 'packagist', 'packagist-malware', 'kev'];

export interface Settings {
  /** Which services may be asked, since when. 'off': nobody, and lay does not ask the person either. */
  online?: { at: string; services: ServiceId[] } | 'off';
}

/** The services this project needs an answer of. Whatever is not sent needs only Packagist's list of malware. */
export function servicesFor(installed: Installed): ServiceId[] {
  const php = installed.packages.filter((p) => p.ecosystem === 'php');
  const need: Record<ServiceId, boolean> = {
    osv: installed.packages.some((p) => !p.notSent),
    packagist: php.some((p) => !p.notSent),
    'packagist-malware': php.length > 0,
    kev: installed.packages.some((p) => !p.notSent),
  };
  return SERVICES.filter((id) => need[id]);
}

/** Whether the person said yes to every service in `needed`. */
export const agreed = ({ online }: Settings, needed: readonly ServiceId[]): boolean => typeof online === 'object' && needed.every((id) => online.services.includes(id));

/** The value in a file of lay, undefined without a file, 'damaged' when it is not one. */
function read(file: string, what: string): Record<string, unknown> | 'damaged' | undefined {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : 'damaged';
  }
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) && value.v === 1 && value.security === what ? value : 'damaged';
  } catch {
    return 'damaged';
  }
}

async function write(outDir: string, name: string, value: object): Promise<void> {
  await prepareOutDir(outDir);
  const file = path.join(outDir, name);
  assertPlainFile(file);
  assertOwnFile(file);
  await writeFileAtomic(file, `${JSON.stringify(value)}\n`);
}

const isText = (value: unknown): value is string => typeof value === 'string';
const listOf = (value: unknown, is: (item: unknown) => boolean): boolean => Array.isArray(value) && value.every(is);
const isDate = (value: unknown): boolean => isText(value) && !Number.isNaN(Date.parse(value));

/**
 * What was agreed for this project (its `projectKey`). A file that cannot be read agrees to nothing, and
 * neither does the yes for another project that writes to the same folder.
 */
export function readSettings(outDir: string, project: string): Settings {
  const value = read(path.join(outDir, SETTINGS_FILE), 'settings');
  if (value === undefined || value === 'damaged' || value.project !== project) return {};
  const { online } = value;
  if (online === 'off') return { online };
  if (!isRecord(online) || !isDate(online.at) || !listOf(online.services, (id) => SERVICES.includes(id as ServiceId))) return {};
  return { online: { at: online.at as string, services: online.services as ServiceId[] } };
}

export const writeSettings = (outDir: string, project: string, settings: Settings): Promise<void> => write(outDir, SETTINGS_FILE, { v: 1, security: 'settings', project, ...settings });

const isPackage = (p: unknown): boolean => isRecord(p) && (p.ecosystem === 'npm' || p.ecosystem === 'php') && isText(p.name) && isText(p.version) && isText(p.lockfile) && typeof p.line === 'number' && listOf(p.parents, isText);
const isAdvisory = (a: unknown): boolean => isRecord(a) && isText(a.id) && isText(a.name) && isText(a.title) && isText(a.url) && isText(a.severity) && listOf(a.aliases, isText) && isRecord(a.affected);
const isPair = (value: unknown, is: (second: unknown) => boolean): boolean => Array.isArray(value) && value.length === 2 && isText(value[0]) && is(value[1]);

const ANSWERS: { [id in ServiceId]: (a: Record<string, unknown>) => boolean } = {
  osv: (a) =>
    listOf(a.asked, (q) => Array.isArray(q) && q.length === 4 && q.slice(0, 3).every(isText) && listOf(q[3], isText)) &&
    listOf(a.records, (r) => isPair(r, (record) => isRecord(record) && isText(record.modified) && listOf(record.advisories, isAdvisory))),
  packagist: (a) => listOf(a.asked, isText) && listOf(a.advisories, isAdvisory) && listOf(a.unreadable, isText),
  'packagist-malware': (a) => listOf(a.advisories, isAdvisory) && listOf(a.unreadable, isText),
  kev: (a) => isText(a.date) && listOf(a.cves, isText),
};

/** The last check. 'damaged' is not "no check": what it said is lost, and that has to be said. */
export function readCheck(outDir: string): SavedCheck | 'damaged' | undefined {
  const value = read(path.join(outDir, CHECK_FILE), 'check');
  if (value === undefined || value === 'damaged') return value;
  const { at, installed, answers, failed } = value;
  const whole =
    isDate(at) &&
    isRecord(installed) &&
    listOf(installed.lockfiles, (l) => isRecord(l) && isText(l.file)) &&
    listOf(installed.packages, isPackage) &&
    listOf(installed.notChecked, (n) => isRecord(n) && isText(n.what) && isText(n.reason)) &&
    isRecord(answers) &&
    Object.entries(answers).every(([id, a]) => id in ANSWERS && isRecord(a) && isDate(a.at) && ANSWERS[id as ServiceId](a)) &&
    isRecord(failed) &&
    Object.values(failed).every((f) => isRecord(f) && isText(f.at) && isText(f.why));
  if (!whole) return 'damaged';
  return { v: 1, at: at as string, installed: installed as unknown as Installed, answers: answers as Answers, failed: failed as SavedCheck['failed'] };
}

export const writeCheck = (outDir: string, { v, at, installed, answers, failed }: SavedCheck): Promise<void> => write(outDir, CHECK_FILE, { v, security: 'check', at, installed, answers, failed });
