/**
 * What lay asks each service, and what it makes of the answer. An answer counts as a whole or not at all:
 * half of one would look like "nothing found" for the other half.
 */
import { compareStrings } from '../model/types.js';
import { isRecord } from '../system/runtime/util.js';
import { whyNotSendable } from './gate.js';
import { ADDRESSES, type Ask, type Body, DownloadError, fetchText } from './net.js';
import { ID, parseKev, parseMalware, parseOsv, parsePackagist } from './records.js';
import type { KevAnswer, MalwareAnswer, OsvRecord, PackagistAnswer, Question } from './types.js';

export type { Ask } from './net.js';

const MB = 1024 * 1024;
/** OSV refuses more. */
const OSV_QUESTIONS = 1000;
const OSV_PAGES = 50;
const PACKAGIST_NAMES = 500;
const AT_ONCE = 8;

/** A number OSV has for a package, and when its record last changed. */
export interface Hit {
  id: string;
  modified: string;
}

const chunks = <T>(all: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));

/** Runs `work` for every item, a few at a time. The first error ends it, and no request is started after it. */
async function forEach<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let stopped = false;
  const one = async (): Promise<void> => {
    while (!stopped && next < items.length) {
      await work(items[next++]).catch((err: unknown) => {
        stopped = true;
        throw err;
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, one));
}

/** The last gate. A mistake in front of it ends the check instead of sending something it should not. */
function mustBeSendable(question: Question): void {
  if (whyNotSendable(question)) throw new Error(`${question.ecosystem} package ${JSON.stringify(question.name.slice(0, 80))} must not be sent`);
}

const unusable = (address: string): DownloadError => new DownloadError(`${new URL(address).host} gave an answer lay cannot read`);

async function post(address: string, body: Body, maxBytes: number, ask: Ask): Promise<string> {
  const answer = await fetchText(address, { ...ask, body, maxBytes });
  // only a request with an etag can be answered that way
  if (answer === 'unchanged') throw unusable(address);
  return answer.text;
}

/** One page for each question: its hits, and where the next page starts. */
async function osvPage(questions: ReadonlyArray<Question & { token?: string }>, ask: Ask): Promise<Array<{ hits: Hit[]; token?: string }>> {
  const queries = questions.map(({ ecosystem, name, version, token }) => ({
    package: { ecosystem: ecosystem === 'npm' ? 'npm' : 'Packagist', name },
    version,
    ...(token !== undefined && { page_token: token }),
  }));
  const text = await post(ADDRESSES.osv, { json: { queries } }, 64 * MB, ask);
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    throw unusable(ADDRESSES.osv);
  }
  const results = isRecord(answer) ? answer.results : undefined;
  // the answers have no names: with one missing, every later one would belong to another package
  if (!Array.isArray(results) || results.length !== questions.length) throw unusable(ADDRESSES.osv);
  return (results as unknown[]).map((result) => {
    if (!isRecord(result)) throw unusable(ADDRESSES.osv);
    const { vulns = [], next_page_token: token } = result;
    if (!Array.isArray(vulns) || (token !== undefined && typeof token !== 'string')) throw unusable(ADDRESSES.osv);
    const hits = (vulns as unknown[]).map((v): Hit => {
      if (!isRecord(v) || typeof v.id !== 'string' || !ID.test(v.id) || typeof v.modified !== 'string') throw unusable(ADDRESSES.osv);
      return { id: v.id, modified: v.modified };
    });
    return { hits, ...(token !== undefined && token !== '' && { token }) };
  });
}

/** What OSV has about each question, in their order. */
export async function askOsv(questions: readonly Question[], ask: Ask): Promise<Hit[][]> {
  questions.forEach(mustBeSendable);
  const found = questions.map((): Hit[] => []);
  await forEach(chunks([...questions.keys()], OSV_QUESTIONS), async (chunk) => {
    let open: Array<{ i: number; token?: string }> = chunk.map((i) => ({ i }));
    for (let page = 0; open.length > 0; page++) {
      if (page === OSV_PAGES) throw unusable(ADDRESSES.osv);
      const answers = await osvPage(open.map(({ i, token }) => ({ ...questions[i], ...(token !== undefined && { token }) })), ask);
      open = open.flatMap(({ i }, at) => {
        found[i].push(...answers[at].hits);
        const { token } = answers[at];
        return token === undefined ? [] : [{ i, token }];
      });
    }
  });
  return found;
}

/** 0.6.0 did not look for a title in the text of a record. */
const isWhole = (record: OsvRecord): boolean => !record.unreadable && record.advisories.every((a) => a.title !== '');

/** The records of `hits`. One of `before` is kept when nothing changed. `tell`: how many are read, of those that have to be. */
export async function fetchRecords(hits: readonly Hit[], before: ReadonlyMap<string, OsvRecord>, ask: Ask, tell?: (read: number, of: number) => void): Promise<Map<string, OsvRecord>> {
  const wanted = new Map(hits.map((hit) => [hit.id, hit.modified]));
  const got = new Map<string, OsvRecord>();
  for (const [id, modified] of wanted) {
    const known = before.get(id);
    if (known && known.modified === modified && isWhole(known)) got.set(id, known);
  }
  const missing = [...wanted].filter(([id]) => !got.has(id));
  let read = 0;
  if (missing.length > 0) tell?.(0, missing.length);
  await forEach(missing, async ([id, modified]) => {
    const answer = await fetchText(ADDRESSES.osvRecord(id), { ...ask, maxBytes: 32 * MB }).catch((err: unknown) => {
      // listed and not there: said as unreadable, and asked for again next time
      if (err instanceof DownloadError && err.status === 404) return undefined;
      throw err;
    });
    const parsed = answer === undefined || answer === 'unchanged' ? undefined : parseOsv(answer.text);
    if (!parsed || parsed.id !== id) got.set(id, { modified, advisories: [], unreadable: true, ...(answer === undefined && { missing: true }) });
    else got.set(id, { modified, advisories: parsed.advisories, ...(parsed.withdrawn && { withdrawn: true }), ...(parsed.unreadable !== undefined && { unreadable: true }) });
    tell?.(++read, missing.length);
  });
  return new Map([...wanted.keys()].map((id) => [id, got.get(id)!]));
}

/** Everything Packagist has about these packages, whatever their version. */
export async function askPackagist(names: readonly string[], ask: Ask): Promise<Pick<PackagistAnswer, 'advisories' | 'unreadable'>> {
  for (const name of names) mustBeSendable({ ecosystem: 'php', name, version: '1.0.0' });
  const parts = chunks(names, PACKAGIST_NAMES);
  const answers = new Map<string[], ReturnType<typeof parsePackagist>>();
  await forEach(parts, async (part) => {
    const text = await post(ADDRESSES.packagist, { form: part.map((name) => ['packages[]', name]) }, 64 * MB, ask);
    const asked = new Set(part);
    const { advisories, unreadable } = parsePackagist(text);
    answers.set(part, { advisories: advisories.filter((a) => asked.has(a.name)), unreadable: unreadable.filter((name) => asked.has(name)) });
  });
  const all = parts.map((part) => answers.get(part)!);
  return { advisories: all.flatMap((a) => a.advisories), unreadable: [...new Set(all.flatMap((a) => a.unreadable))] };
}

type WithoutDate<T> = Omit<T, 'at'>;

/** Packagist's list of malware. */
export async function fetchMalware(before: MalwareAnswer | undefined, ask: Ask): Promise<WithoutDate<MalwareAnswer>> {
  const answer = await fetchText(ADDRESSES.packagistMalware, { ...ask, maxBytes: 16 * MB, ...(before?.etag !== undefined && { etag: before.etag }) });
  if (answer === 'unchanged') return { etag: before!.etag, advisories: before!.advisories, unreadable: before!.unreadable };
  const list = parseMalware(answer.text);
  // it would take every finding away, and the last list is better than that
  if (list.advisories.length + list.unreadable.length === 0) throw new Error("Packagist's list of malware is empty");
  return { ...(answer.etag !== undefined && { etag: answer.etag }), ...list };
}

/** CISA's list of vulnerabilities that are known to be exploited. */
export async function fetchKev(before: KevAnswer | undefined, ask: Ask): Promise<WithoutDate<KevAnswer>> {
  const answer = await fetchText(ADDRESSES.kev, { ...ask, maxBytes: 32 * MB, ...(before?.etag !== undefined && { etag: before.etag }) });
  if (answer === 'unchanged') return { etag: before!.etag, date: before!.date, cves: before!.cves };
  const { date, cves, unreadable } = parseKev(answer.text);
  // an entry without its number is a vulnerability lay would not mark, and nobody would know which
  if (cves.size === 0 || unreadable.length > 0) throw new Error(cves.size === 0 ? 'the list of CISA is empty' : `the list of CISA has ${unreadable.length} entries lay cannot read`);
  return { ...(answer.etag !== undefined && { etag: answer.etag }), date, cves: [...cves.keys()].sort(compareStrings) };
}
