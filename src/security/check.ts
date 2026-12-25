/** Runs a check: who is asked what, and which answer is kept when a service fails. */
import { matchInstalled, keyOf } from './match.js';
import type { Ask } from './net.js';
import { servicesFor } from './saved.js';
import { askOsv, askPackagist, fetchKev, fetchMalware, fetchRecords } from './services.js';
import type { Answers, Installed, OsvAnswer, OsvRecord, Question, SavedCheck, ServiceId } from './types.js';

/** A fixing version can have a hole of its own, whose fix can have one too. After this many, lay stops looking. */
const FIX_ROUNDS = 3;

/** Told what is being done, for a check that takes long. */
export interface Tell {
  /** Records read, of those that have to be. */
  records(read: number, of: number): void;
  /** Now the versions that fix what was found are looked up. */
  fixes(): void;
}

export interface CheckRequest extends Ask {
  installed: Installed;
  /** The last check. Its answers stay where a service fails now. */
  before?: SavedCheck;
  now: () => Date;
  tell?: Tell;
}

/** One entry for each package and version that may be sent. */
export function questionsOf(installed: Installed): Question[] {
  const all = installed.packages.filter((p) => !p.notSent).map(({ ecosystem, name, version }) => ({ ecosystem, name, version }));
  return [...new Map(all.map((q) => [keyOf(q), q])).values()];
}

/** OSV's numbers for these versions, and the records behind them. */
async function osvAnswer(questions: Question[], before: ReadonlyMap<string, OsvRecord>, ask: Ask, tell?: Tell): Promise<Pick<OsvAnswer, 'asked' | 'records'>> {
  const hits = await askOsv(questions, ask);
  const records = await fetchRecords(hits.flat(), before, ask, tell && ((read, of) => tell.records(read, of)));
  return { asked: questions.map(({ ecosystem, name, version }, i) => [ecosystem, name, version, hits[i].map((hit) => hit.id)]), records: [...records] };
}

/**
 * Asks every service this project needs. Never throws because of one: its last answer stays, with its date,
 * and `failed` says why there is no newer one.
 */
export async function runCheck({ installed, before, now, tell, ...ask }: CheckRequest): Promise<SavedCheck> {
  const at = now().toISOString();
  const last = before?.answers ?? {};
  const questions = questionsOf(installed);
  const php = [...new Set(questions.filter((q) => q.ecosystem === 'php').map((q) => q.name))];
  const services: { [id in ServiceId]: () => Promise<Required<Answers>[id]> } = {
    osv: async () => ({ at, ...(await osvAnswer(questions, new Map(last.osv?.records), ask, tell)) }),
    packagist: async () => ({ at, asked: php, ...(await askPackagist(php, ask)) }),
    'packagist-malware': async () => ({ at, ...(await fetchMalware(last['packagist-malware'], ask)) }),
    kev: async () => ({ at, ...(await fetchKev(last.kev, ask)) }),
  };

  const answers: Answers = {};
  const failed: SavedCheck['failed'] = {};
  const run = async <Id extends ServiceId>(id: Id): Promise<void> => {
    try {
      (answers as Record<Id, Required<Answers>[Id]>)[id] = await services[id]();
    } catch (err) {
      failed[id] = { at, why: (err as Error).message };
      if (last[id]) answers[id] = last[id];
    }
  };
  await Promise.all(servicesFor(installed).map(run));

  const check: SavedCheck = { v: 1, at, installed, answers, failed };
  for (let round = 0; round < FIX_ROUNDS && answers.osv && !failed.osv; round++) {
    const { wanted } = matchInstalled(check);
    if (wanted.length === 0) break;
    if (round === 0) tell?.fixes();
    const records = new Map(answers.osv.records);
    try {
      const more = await osvAnswer(wanted, new Map([...(last.osv?.records ?? []), ...records]), ask, tell);
      for (const [id, record] of more.records) records.set(id, record);
      answers.osv = { at, asked: [...answers.osv.asked, ...more.asked], records: [...records] };
    } catch {
      // only the fix is unknown then, and its row says so. What was found stays
      break;
    }
  }
  return check;
}
