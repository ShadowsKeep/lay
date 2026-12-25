/** What a person is told before lay asks anyone online, in the terminal and on the page. */
import { createHash } from 'node:crypto';
import { compareStrings } from '../model/types.js';
import { questionsOf } from './check.js';
import { count, firstOf } from './report.js';
import { type Settings, openIn } from './saved.js';
import { type State, isAgreed } from './state.js';
import type { Installed, Offer, ServiceId } from './types.js';

const SHORT: Record<ServiceId, string> = { osv: 'OSV', packagist: 'Packagist', 'packagist-malware': 'Packagist', kev: 'CISA' };
export const MAX_NAMES = 10;

/** "OSV, Packagist and CISA" */
export const namesOf = (services: readonly ServiceId[]): string => [...new Set(services.map((id) => SHORT[id]))].join(', ').replace(/, ([^,]+)$/, ' and $1');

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

/** Said with the yes, wherever it is given, unless the person has switched it off. */
export const ABOUT_DAILY = 'With it lay also asks again by itself, once a day while its page is open.';

const UNSURE: Record<NonNullable<Settings['unsure']>, string> = {
  lost: 'lay cannot read any more what was agreed here before, so it does not know which names had to stay on this computer until now.',
  old: 'You said yes to lay 0.6, which did not write down which names have to stay on this computer.',
};

/** What had to stay on this computer until now, and would be sent. Every name: the yes releases what stands here, and nothing else. Empty: nothing. */
export function aboutKept(state: State): string[] {
  const { settings } = state;
  const { entries, names } = openIn(settings, state);
  return [
    ...(settings.unsure ? [UNSURE[settings.unsure]] : []),
    ...(entries.length > 0 ? [`No longer in "neverSend": ${entries.join(', ')}`] : []),
    ...(names.length > 0 ? [`Held back until now, and sent with your yes: ${names.map((name) => name.slice(name.indexOf('/') + 1)).join(', ')}`] : []),
  ];
}

/** What the page asks now, if anything. Only the answer to exactly these words is a yes. */
export function questionFor(state: State): Offer | undefined {
  const { settings, needed, installed, broken, project, sent } = state;
  if (broken !== undefined || installed.lockfiles.length === 0 || needed.length === 0) return undefined;
  const isOn = typeof settings.online === 'object' && !settings.unsure;
  let words: Omit<Offer, 'mark'>;
  if (isAgreed(state)) {
    if (settings.daily !== undefined) return undefined;
    words = { title: 'Ask again once a day?', lines: [`lay then asks ${namesOf(needed)} again by itself, once a day while its page is open. Until you answer, it asks only when you press "Check now".`], button: 'Yes, once a day', no: 'No' };
  } else {
    const { services } = openIn(state.settings, state);
    const kept = aboutKept(state);
    words = {
      title: !isOn ? 'Look up known vulnerabilities online?' : kept.length > 0 ? 'Send names that were held back until now?' : `Ask ${namesOf(services)} as well?`,
      lines: [
        'lay asks public services which of the installed packages have known vulnerabilities. Nothing is sent before you press the button.',
        ...kept,
        '',
        ...aboutSending(installed, needed),
        'To keep a name on this computer, first put it in lay.config.json: {"security":{"neverSend":["@acme/*"]}}',
        '',
        `Your yes counts for this project until you switch asking online off.${settings.daily === false ? '' : ` ${ABOUT_DAILY} That can be switched off by itself.`}`,
      ],
      button: `Ask ${namesOf(needed)}`,
    };
  }
  // the words only count the names: another one in the place of one that is gone is another question
  return { mark: createHash('sha256').update(JSON.stringify([project, words, [...sent].sort(compareStrings)])).digest('hex').slice(0, 16), ...words };
}

/** Why the daily check does not come, when it is switched on and lay needs an answer first. */
export function dailyWaits(state: State): string | undefined {
  const { settings, broken } = state;
  if (broken !== undefined || !settings.daily || !(typeof settings.online === 'object' || settings.unsure) || isAgreed(state)) return undefined;
  const { services } = openIn(state.settings, state);
  return `The daily check waits for your answer${services.length > 0 && !settings.unsure ? ` about ${namesOf(services)}` : ''}.`;
}
