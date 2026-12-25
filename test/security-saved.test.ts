/** The yes to asking online, the last check, and what became of its findings: three files in the project's output folder. */
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { History } from '../src/security/history.js';
import { type Asked, Outdated, type Settings, afterYes, agreed, changeHistory, changeSettings, namesIn, openIn, readCheck, readFollowed, readHistory, readSettings, rememberKept, saveCheck, servicesFor, withKept, writeCheck, writeSettings } from '../src/security/saved.js';
import type { SavedCheck, ServiceId } from '../src/security/types.js';
import { OutputRefused, assertPlainOutput, isLayOutputFolder } from '../src/store/outdir.js';
import { withLock } from '../src/system/persist.js';
import { checkOf, installedOf, pkg } from './helpers/security-check.js';
import { osvRecord } from './helpers/security-services.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'lay-saved-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, text: string): void => writeFileSync(path.join(dir, name), text);

describe('what was agreed', () => {
  const asking = (needed: ServiceId[], sent: string[] = []) => ({ needed, sent: new Set(sent) });
  const none = { neverSend: [], kept: [] };
  const file = (): Record<string, unknown> => JSON.parse(readFileSync(path.join(dir, 'security-settings.json'), 'utf8')) as Record<string, unknown>;

  it('is kept, and "off" is too', async () => {
    expect(readSettings(dir, 'p1')).toEqual({});
    await writeSettings(dir, 'p1', { online: { at: '2026-12-24T14:05:00.000Z', services: ['osv', 'kev'], ...none } });
    expect(readSettings(dir, 'p1')).toEqual({ online: { at: '2026-12-24T14:05:00.000Z', services: ['osv', 'kev'], ...none } });
    await writeSettings(dir, 'p1', { online: 'off' });
    expect(readSettings(dir, 'p1')).toEqual({ online: 'off' });
    expect(agreed(readSettings(dir, 'p1'), asking(['osv']))).toBe(false);
    expect(agreed(readSettings(dir, 'p1'), asking([]))).toBe(false);
  });

  it.each(['', '{', '[]', 'null', '{"v":2,"security":"settings","project":"p1","online":{"at":"2026-12-24","services":["osv"]}}', '{"v":1,"security":"settings","project":"p1","online":true}', '{"v":1,"security":"settings","project":"p1","online":{"at":"2026-12-24","services":["osv","everyone"]}}', '{"v":1,"security":"settings","project":"p1","online":{"at":"2026-12-24","services":"osv"}}', '{"v":1,"security":"settings","project":"p1","online":{"at":5,"services":["osv"]}}'])('is no yes in a file lay cannot read, and not "never asked" either: %s', (text) => {
    put('security-settings.json', text);
    expect(readSettings(dir, 'p1')).toEqual({ unsure: 'lost' });
    expect(agreed(readSettings(dir, 'p1'), asking(['osv']))).toBe(false);
  });

  it('counts for one project, and each of those that share a folder keeps its own', async () => {
    const online = { at: '2026-12-24T14:05:00.000Z', services: ['osv' as const, 'kev' as const], ...none };
    await writeSettings(dir, 'p1', { online });
    expect(readSettings(dir, 'p2')).toEqual({});
    expect(agreed(readSettings(dir, 'p2'), asking(['osv']))).toBe(false);
    await writeSettings(dir, 'p2', { online: 'off' });
    await changeSettings(dir, 'p3', () => ({ daily: true }));
    expect(['p1', 'p2', 'p3', 'p4'].map((p) => readSettings(dir, p))).toEqual([{ online }, { online: 'off' }, { daily: true }, {}]);
    // the last one stands where lay 0.6 looks
    expect(file()).toMatchObject({ v: 1, project: 'p3', daily: true });
    await changeSettings(dir, 'p1', (s) => ({ ...s, daily: false }));
    expect(['p1', 'p2', 'p3'].map((p) => readSettings(dir, p))).toEqual([{ online, daily: false }, { online: 'off' }, { daily: true }]);
  });

  it('is no yes for lay 0.6, which does not know the names that have to stay here, and "off" is one for both', async () => {
    const online = { at: '2026-12-24T14:05:00.000Z', services: ['osv' as const, 'kev' as const], neverSend: [], kept: ['npm/@acme/b'] };
    await writeSettings(dir, 'p1', { online });
    expect(file()).toMatchObject({ v: 1, security: 'settings', project: 'p1', yes: online });
    expect(file()).not.toHaveProperty('online');
    expect(readSettings(dir, 'p1')).toEqual({ online });
    await writeSettings(dir, 'p1', { online: 'off' });
    expect(file()).toMatchObject({ online: 'off' });
    expect(file()).not.toHaveProperty('yes');
    // one that was cut by hand is none
    put('security-settings.json', JSON.stringify({ v: 1, security: 'settings', project: 'p1', yes: { at: online.at, services: ['osv', 'kev'] }, others: {} }));
    expect(readSettings(dir, 'p1')).toEqual({ unsure: 'lost' });
  });

  it('is lost, and not "never asked", when the file is gone and somebody was asked about this project', async () => {
    const remove = (): void => rmSync(path.join(dir, 'security-settings.json'), { force: true });
    await writeCheck(dir, { ...checkOf([pkg('npm/a@1.0.0')], {}), project: 'p1', answers: {}, failed: {} });
    // nobody was asked: there was no yes that could be lost
    expect(readSettings(dir, 'p1')).toEqual({});
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    expect([readSettings(dir, 'p1'), readSettings(dir, 'p2')]).toEqual([{ unsure: 'lost' }, {}]);
    // the check of another project took its place
    await saveCheck(dir, 'p2', checkOn(2), noon(2));
    expect(readSettings(dir, 'p1')).toEqual({ unsure: 'lost' });
    // an answer ends it
    await changeSettings(dir, 'p1', () => ({ online: 'off' }));
    expect([readSettings(dir, 'p1'), readSettings(dir, 'p2')]).toEqual([{ online: 'off' }, { unsure: 'lost' }]);
    remove();
    put('security.json', '{"v":1,"secur');
    rmSync(path.join(dir, 'security-history.json'));
    expect(readSettings(dir, 'p1')).toEqual({ unsure: 'lost' });
  });

  it.runIf(process.platform === 'win32')('stays when the folder of the project is written in other letters: Windows says it is the same one', async () => {
    await writeSettings(dir, 'shop-1', { online: 'off' });
    await saveCheck(dir, 'shop-1', checkOn(1), noon(1));
    expect(readSettings(dir, 'Shop-1')).toEqual({ online: 'off' });
    expect(known(readHistory(dir, 'Shop-1') as History)).toEqual(['A-1 start']);
    await changeSettings(dir, 'Shop-1', (s) => ({ ...s, daily: false }));
    expect(file()).toMatchObject({ project: 'Shop-1', others: {} });
    expect(known((await saveCheck(dir, 'Shop-1', checkOn(2, true), noon(2))).history)).toEqual(['A-1 start', 'B-1 advisory']);
  });

  describe('is unsure, and stays that until somebody answers or says no,', () => {
    const yes = { at: '2026-12-24T14:05:00.000Z', services: ['osv', 'kev'] };
    it.each([
      ['when the file is damaged', '{"v":1,"security":"settings","project":"p1","onl', { unsure: 'lost' }],
      ['when it holds nothing but zeros', '\0'.repeat(300), { unsure: 'lost' }],
      ['when lay 0.6 wrote it for another project', JSON.stringify({ v: 1, security: 'settings', project: 'p2', online: yes }), { unsure: 'lost' }],
      ['when it does not say for which project', JSON.stringify({ v: 1, security: 'settings', online: yes }), { unsure: 'lost' }],
      ['when it is a yes of lay 0.6', JSON.stringify({ v: 1, security: 'settings', project: 'p1', online: yes }), { online: yes, unsure: 'old' }],
    ])('%s', async (_what, text, settings) => {
      put('security-settings.json', text);
      expect(readSettings(dir, 'p1')).toEqual(settings);
      expect(agreed(readSettings(dir, 'p1'), asking([]))).toBe(false);
      // another choice is written down, by this project or another one, and it is still not known
      await changeSettings(dir, 'p1', (s) => ({ ...s, daily: false }));
      expect(readSettings(dir, 'p1')).toEqual({ ...settings, daily: false });
      await changeSettings(dir, 'p3', () => ({ online: 'off' }));
      expect(readSettings(dir, 'p1')).toEqual({ ...settings, daily: false });
      // nobody knows either what p4 had there
      expect(readSettings(dir, 'p4')).toEqual({ unsure: 'lost' });
      await changeSettings(dir, 'p1', (s) => ({ online: 'off', daily: s.daily }));
      expect(readSettings(dir, 'p1')).toEqual({ online: 'off', daily: false });
    });
  });

  const packages = [pkg('npm/a@1.0.0'), pkg('npm/@acme/b@1.0.0', { notSent: { reason: 'other-registry' } }), pkg('npm/@acme/b@2.0.0', { notSent: { reason: 'never-send' } }), pkg('npm/c@x', { notSent: { reason: 'version' } }), pkg('php/acme/d@1.0.0', { notSent: { reason: 'other-source' } }), pkg('npm/e@1.0.0', { notSent: { reason: 'not-from-registry' } }), pkg('npm/e@2.0.0')];
  const online = { at: '2026-12-24T14:05:00.000Z', services: ['osv' as const], ...none };

  it('holds as long as no name goes out that stayed here before', async () => {
    const { kept, sent } = namesIn(installedOf(packages));
    // a version that cannot be looked up says nothing about whose it is, and "e" goes out already
    expect([kept, [...sent]]).toEqual([['npm/@acme/b', 'php/acme/d'], ['npm/a', 'npm/e']]);
    const known = withKept({ online }, { neverSend: ['x'], kept, view: '' });
    expect(known).toEqual({ online: { ...online, neverSend: ['x'], kept } });
    expect(withKept(known, { neverSend: [], kept: ['npm/@acme/b'], view: '' })).toBe(known);
    // as many names as before, and another one among them
    expect(withKept(known, { neverSend: [], kept: ['npm/@acme/b', 'npm/z'], view: '' })).not.toBe(known);
    expect([['npm/a'], ['npm/a', 'npm/@acme/b'], ['npm/acme/d']].map((names) => agreed(known, asking(['osv'], names)))).toEqual([true, false, true]);
    await writeSettings(dir, 'p1', known);
    expect(readSettings(dir, 'p1')).toEqual(known);
  });

  it.each([
    ['one is kept by an entry that is gone', ['@acme/*'], ['npm/a', 'npm/@acme/new'], { names: ['npm/@acme/new'], entries: ['@acme/*'] }],
    ['the entry is gone, and nothing it was about is installed', ['@acme/*', 'nobody'], ['npm/a'], { names: [], entries: [] }],
    ['two entries were about one name', ['@acme', '@acme/n*', 'x'], ['npm/@acme/new'], { names: ['npm/@acme/new'], entries: ['@acme', '@acme/n*'] }],
  ])('and asks about the names alone that would go out: %s', (_what, neverSend, sent, open) => {
    const settings = { online: { ...online, neverSend } };
    expect(openIn(settings, asking(['osv'], sent))).toEqual({ services: [], ...open });
    expect(agreed(settings, asking(['osv'], sent))).toBe(open.names.length === 0);
  });

  describe('grows with another yes, which releases what its question named and nothing else', () => {
    const state = (settings: Settings, change: Partial<Asked> = {}) => ({ settings, needed: ['osv' as const, 'kev' as const], neverSend: [], sent: new Set(['npm/a']), kept: [], view: '', ...change });
    const later = noon(9);
    const before = { online: { ...online, neverSend: ['@acme/*', 'other'], kept: ['npm/@acme/b', 'npm/@acme/gone'] } };

    it('about a service: everything stays', () => {
      expect(afterYes(before, state(before), later)).toEqual({ online: { at: later.toISOString(), services: ['osv', 'kev'], neverSend: ['@acme/*', 'other'], kept: ['npm/@acme/b', 'npm/@acme/gone'] }, daily: true });
    });

    it('about one name: the others stay, also those that are not installed now', () => {
      const next = afterYes(before, state(before, { sent: new Set(['npm/a', 'npm/@acme/b']), kept: ['npm/new'], neverSend: ['new'] }), later);
      expect(next.online).toMatchObject({ neverSend: ['new', 'other'], kept: ['npm/@acme/gone', 'npm/new'], released: [['npm/@acme/b', ''], ['neverSend @acme/*', '']] });
      expect(agreed(next, asking(['osv'], ['npm/@acme/b']))).toBe(true);
      expect(agreed(next, asking(['osv'], ['npm/@acme/gone']))).toBe(false);
    });

    it('while another lay added a name: that one was not in the question', () => {
      const now = { online: { ...before.online, kept: [...before.online.kept, 'npm/a'] } };
      expect(agreed(afterYes(now, state(before), later), asking(['osv'], ['npm/a']))).toBe(false);
    });

    it('and is none when the settings are others by now', () => {
      for (const now of [{}, { online: 'off' as const }, { unsure: 'lost' as const }, { online: { ...before.online, at: noon(2).toISOString() } }]) expect(() => afterYes(now, state(before), later)).toThrow(Outdated);
    });

    it('and what it released is kept anew by whoever sees the project as the one who said it, not by another look at it', async () => {
      const next = afterYes(before, state(before, { sent: new Set(['npm/@acme/b']) }), later);
      const again = { neverSend: ['@acme/*'], kept: ['npm/@acme/b'] };
      expect(withKept(next, { ...again, view: 'other' })).toBe(next);
      expect(withKept(next, { ...again, view: '' }).online).toMatchObject({ neverSend: ['@acme/*', 'other'], kept: ['npm/@acme/b', 'npm/@acme/gone'], released: [] });
      await writeSettings(dir, 'p1', next);
      expect(readSettings(dir, 'p1')).toEqual(next);
    });
  });

  it('goes for a name in other letters too, as "neverSend" and the registry files do', () => {
    const settings = { online: { ...online, kept: ['npm/@Acme/B', 'npm/@Acme/C'] } };
    expect(openIn(settings, asking(['osv'], ['npm/@acme/b']))).toEqual({ services: [], entries: [], names: ['npm/@acme/b'] });
    const next = afterYes(settings, { settings, needed: ['osv'], neverSend: [], sent: new Set(['npm/@acme/b']), kept: [], view: '' }, noon(9));
    expect(next.online).toMatchObject({ kept: ['npm/@Acme/C'] });
    expect(agreed(next, asking(['osv'], ['npm/@acme/b']))).toBe(true);
  });

  it('knows the person\'s own packages as well: they stay here, and may come from a registry one day', () => {
    const own = ['npm/@acme/ui', 'npm/a'];
    // "a" is the name of a folder here, and of something else that is sent anyway
    expect(namesIn({ ...installedOf(packages), own }).kept).toEqual(['npm/@acme/b', 'npm/@acme/ui', 'php/acme/d']);
  });

  it('is not written over by a lay that only writes down what stays here', async () => {
    const more = { neverSend: ['x'], kept: ['npm/@acme/b'], view: '' };
    for (const now of [{ online: 'off' as const }, {}]) {
      await writeSettings(dir, 'p1', now);
      expect(await rememberKept(dir, 'p1', { online }, more)).toEqual(now);
      expect(readSettings(dir, 'p1')).toEqual(now);
    }
    // another yes came in between: what it did not name still has to stay, and what it released does not
    const other = { ...online, at: '2026-12-25T00:00:00.000Z', released: [['neverSend x', '']] as Array<[string, string]> };
    await writeSettings(dir, 'p1', { online: other });
    expect(await rememberKept(dir, 'p1', { online }, more)).toEqual({ online: { ...other, kept: more.kept } });
    await writeSettings(dir, 'p1', { online });
    await rememberKept(dir, 'p1', { online }, more);
    expect(readSettings(dir, 'p1')).toEqual({ online: { ...online, neverSend: ['x'], kept: more.kept } });
  });

  it('keeps the choice about the daily check beside it, whatever becomes of the yes', async () => {
    for (const settings of [{ daily: false }, { online: 'off' as const, daily: true }]) {
      await writeSettings(dir, 'p1', settings);
      expect(readSettings(dir, 'p1')).toEqual(settings);
    }
    put('security-settings.json', '{"v":1,"security":"settings","project":"p1","online":"off","daily":"often"}');
    expect(readSettings(dir, 'p1')).toEqual({ online: 'off' });
  });

  it('for npm does not cover PHP', () => {
    const yes = { online: { at: 'x', services: ['osv' as const, 'kev' as const], ...none } };
    expect(agreed(yes, asking(servicesFor(installedOf([pkg('npm/a@1.0.0')]))))).toBe(true);
    expect(agreed(yes, asking(servicesFor(installedOf([pkg('npm/a@1.0.0'), pkg('php/a/b@1.0.0')]))))).toBe(false);
  });
});

describe('the services a project needs', () => {
  const need = (...packages: ReturnType<typeof pkg>[]) => servicesFor(installedOf(packages));
  const notSent = { reason: 'not-from-registry', detail: 'git' } as const;

  it('are those that hear about a package, and the malware list for every PHP package', () => {
    expect(need()).toEqual([]);
    expect(need(pkg('npm/a@1.0.0'))).toEqual(['osv', 'kev']);
    expect(need(pkg('php/a/b@1.0.0'))).toEqual(['osv', 'packagist', 'packagist-malware', 'kev']);
    expect(need(pkg('npm/a@1.0.0', { notSent }))).toEqual([]);
    expect(need(pkg('php/a/b@dev-main', { notSent }))).toEqual(['packagist-malware']);
  });
});

describe('the saved check', () => {
  it('comes back as it was', async () => {
    const check = checkOf([pkg('npm/__proto__@1.0.0'), pkg('php/a/b@1.0.0')], { osv: { 'npm/__proto__@1.0.0': ['A-1'] }, records: { 'A-1': undefined }, malware: { 'a/c': '*' } }, { failed: { kev: { at: 'x', why: 'www.cisa.gov answered 503' } } });
    expect(readCheck(dir)).toBeUndefined();
    await writeCheck(dir, check);
    expect(readCheck(dir)).toEqual(check);
  });

  it.each([
    ['nothing', ''],
    ['half a file', '{"v":1,"security":"check","at":"2026-12-24","installed":{"lockfiles":[]'],
    ['another version', '{"v":2,"security":"check"}'],
    ['no packages', '{"v":1,"security":"check","at":"2026-12-24","installed":{"lockfiles":[],"notChecked":[]},"answers":{},"failed":{}}'],
    ['strange answers', '{"v":1,"security":"check","at":"2026-12-24","installed":{"lockfiles":[],"packages":[],"notChecked":[]},"answers":{"osv":{"at":"x","asked":[]}},"failed":{}}'],
    ['a strange question', '{"v":1,"security":"check","at":"2026-12-24","installed":{"lockfiles":[],"packages":[],"notChecked":[]},"answers":{"osv":{"at":"2026-12-24","asked":[["npm","a","1.0.0"]],"records":[]}},"failed":{}}'],
  ])('is damaged, not empty, with %s in it', (_what, text) => {
    put('security.json', text);
    expect(readCheck(dir)).toBe('damaged');
  });
});

/** The check of a day in January 2027: package a has A-1, and with `more` B-1 as well. */
function checkOn(day: number, more = false): SavedCheck {
  const at = `2027-01-${String(day).padStart(2, '0')}T12:00:00.000Z`;
  const check = checkOf([pkg('npm/a@1.0.0'), pkg('npm/b@1.0.0')], { osv: { 'npm/a@1.0.0': ['A-1'], 'npm/b@1.0.0': more ? ['B-1'] : [] }, records: { 'A-1': osvRecord('A-1', 'a'), 'B-1': osvRecord('B-1', 'b') } }, { at });
  for (const answer of Object.values(check.answers)) answer.at = at;
  return check;
}
const noon = (day: number): Date => new Date(`2027-01-${String(day).padStart(2, '0')}T12:00:00.000Z`);
const known = (h: History): string[] => h.seen.map((s) => `${s.id} ${s.why}`);

describe('the history', () => {
  it('comes back as it was, for its own project', async () => {
    expect(readHistory(dir, 'p1')).toBeUndefined();
    const { history } = await saveCheck(dir, 'p1', checkOn(1), noon(1));
    expect(known(history)).toEqual(['A-1 start']);
    expect(readHistory(dir, 'p1')).toEqual(history);
    expect(readHistory(dir, 'p2')).toBeUndefined();
    expect(readCheck(dir)).toMatchObject({ project: 'p1', at: checkOn(1).at });
  });

  it('starts with the check of an older lay in the folder of the project, and not in one that others may share', async () => {
    const own = path.join(dir, 'p1');
    await writeCheck(own, checkOn(1));
    expect(readFollowed(own, 'p1').seen).toHaveLength(1);
    expect(existsSync(path.join(own, 'security-history.json'))).toBe(false);
    expect(known((await saveCheck(own, 'p1', checkOn(2, true), noon(2))).history)).toEqual(['A-1 start', 'B-1 advisory']);
    await writeCheck(dir, checkOn(1));
    expect(known((await saveCheck(dir, 'p1', checkOn(2, true), noon(2))).history)).toEqual(['A-1 start', 'B-1 start']);
  });

  it('does not take the check of another project for its own', async () => {
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    const { history } = await saveCheck(dir, 'p2', checkOn(2, true), noon(2));
    expect([known(history), readCheck(dir)]).toEqual([['A-1 start', 'B-1 start'], { ...checkOn(2, true), project: 'p2' }]);
    // what p1 knew stays, as it was
    expect([known(readFollowed(dir, 'p1')), readFollowed(dir, 'p1').check]).toEqual([['A-1 start'], checkOn(1).at]);
    await changeHistory(dir, 'p1', noon(3), (h) => ({ ...h, snoozes: [] }));
    expect([known(readHistory(dir, 'p1') as History), known(readHistory(dir, 'p2') as History)]).toEqual([['A-1 start'], ['A-1 start', 'B-1 start']]);
  });

  it('is not turned back by a slower check that began earlier', async () => {
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    await saveCheck(dir, 'p1', checkOn(3, true), noon(3));
    const late = await saveCheck(dir, 'p1', checkOn(2), noon(3));
    expect([late.check.at, readCheck(dir)]).toEqual([checkOn(3).at, { ...checkOn(3, true), project: 'p1' }]);
    expect(known(readHistory(dir, 'p1') as History)).toEqual(['A-1 start', 'B-1 advisory']);
  });

  it('is not turned back either when another project has checked since, in the same folder', async () => {
    await saveCheck(dir, 'p1', checkOn(3, true), noon(3));
    await saveCheck(dir, 'p2', checkOn(4), noon(4));
    const late = await saveCheck(dir, 'p1', checkOn(2), noon(4));
    // the person sees what was just asked, and nothing of it is kept
    expect([late.check.at, known(late.history)]).toEqual([checkOn(2).at, ['A-1 start', 'B-1 start']]);
    expect([readCheck(dir), known(readHistory(dir, 'p1') as History)]).toEqual([{ ...checkOn(4), project: 'p2' }, ['A-1 start', 'B-1 start']]);
  });

  it('gets the checks that could not be saved before, each at its place', async () => {
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    const { check, history } = await saveCheck(dir, 'p1', checkOn(4), noon(4), [checkOn(2, true), checkOn(3, true)]);
    expect([check.at, history.check, known(history)]).toEqual([checkOn(4).at, checkOn(4).at, ['A-1 start']]);
    expect(history.gone.map((g) => [g.id, g.at])).toEqual([['B-1', checkOn(4).at]]);
    // a check of the terminal came in between: what is older than that one says nothing new
    await saveCheck(dir, 'p1', checkOn(6), noon(6));
    const after = await saveCheck(dir, 'p1', checkOn(7), noon(7), [checkOn(5, true)]);
    expect(after.history.gone.map((g) => [g.id, g.at])).toEqual([['B-1', checkOn(4).at]]);
  });

  it('takes a new check although the last one has a date of the future', async () => {
    await saveCheck(dir, 'p1', checkOn(20), noon(1));
    const { check, history } = await saveCheck(dir, 'p1', checkOn(2, true), noon(2));
    expect([check.at, known(history), history.seen.map((s) => s.first)]).toEqual([checkOn(2).at, ['A-1 start', 'B-1 advisory'], [checkOn(2).at, checkOn(2).at]]);
  });

  it('is not written again when nothing changes', async () => {
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    const file = path.join(dir, 'security-history.json');
    utimesSync(file, noon(1), noon(1));
    await changeHistory(dir, 'p1', noon(1), (h) => h);
    expect(statSync(file).mtimeMs).toBe(noon(1).getTime());
  });

  it('keeps every change when many are made at once', async () => {
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    const snooze = (n: number) => ({ ecosystem: 'npm' as const, package: `p${n}`, version: '1.0.0', findings: [], until: '2027-02-01', reason: 'x', at: checkOn(1).at });
    await Promise.all(Array.from({ length: 12 }, (_, n) => changeHistory(dir, 'p1', noon(1), (h) => ({ ...h, snoozes: [...h.snoozes, snooze(n)] }))));
    expect((readHistory(dir, 'p1') as History).snoozes).toHaveLength(12);
    expect(readdirSync(dir).sort()).toEqual(['.gitignore', '.lay-output', 'security-history.json', 'security.json'].filter((f) => existsSync(path.join(dir, f))));
  });

  it.each([
    ['half a file', '{"v":1,"security":"history","project":"p1","check":"2027-01-01"'],
    ['a strange finding', '{"v":1,"security":"history","project":"p1","check":"2027-01-01T12:00:00Z","places":[],"members":[],"packages":[],"waiting":[],"seen":[{"package":"a"}],"gone":[],"snoozes":[]}'],
    ['a snooze without an end', '{"v":1,"security":"history","project":"p1","check":"2027-01-01T12:00:00Z","places":[],"members":[],"packages":[],"waiting":[],"seen":[],"gone":[],"snoozes":[{"ecosystem":"npm","package":"a","findings":[],"until":"never","reason":"x","at":"2027-01-01"}]}'],
  ])('with %s in it is kept beside a new one, and that is said', async (_what, text) => {
    put('security-history.json', text);
    await writeCheck(dir, { ...checkOn(1), project: 'p1' });
    expect(readHistory(dir, 'p1')).toBe('damaged');
    // reading changes no file, and says nothing of one that was put aside
    const shown = readFollowed(dir, 'p1');
    expect([shown.unread, shown.damaged, known(shown)]).toEqual(['aside', undefined, ['A-1 start']]);
    expect(readFileSync(path.join(dir, 'security-history.json'), 'utf8')).toBe(text);
    const { history } = await saveCheck(dir, 'p1', checkOn(2, true), noon(2));
    expect([history.damaged, known(history)]).toEqual([noon(2).toISOString(), ['A-1 start', 'B-1 advisory']]);
    expect(readFileSync(path.join(dir, 'security-history.json.bad'), 'utf8')).toBe(text);
    expect((readHistory(dir, 'p1') as History).damaged).toBe(noon(2).toISOString());
    expect(() => assertPlainOutput(dir)).not.toThrow();
    expect(isLayOutputFolder(dir)).toBe(true);
  });
});

describe('a damaged history', () => {
  const file = (name = ''): string => path.join(dir, `security-history.json${name}`);
  const cut = (): string => {
    const text = readFileSync(file(), 'utf8').slice(0, -30);
    writeFileSync(file(), text);
    return text;
  };

  it('is put aside beside the one before it, and once', async () => {
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    const first = cut();
    await saveCheck(dir, 'p1', checkOn(2, true), noon(2));
    const second = cut();
    await saveCheck(dir, 'p1', checkOn(3, true), noon(3));
    expect(readFileSync(file('.bad'), 'utf8')).toBe(`${first}\n${second}`);
    writeFileSync(file(), second);
    await saveCheck(dir, 'p1', checkOn(4, true), noon(4));
    expect(readFileSync(file('.bad'), 'utf8')).toBe(`${first}\n${second}`);
  });

  it('is said to every project that was in it, however late somebody looks', async () => {
    await saveCheck(dir, 'p2', checkOn(1), noon(1));
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    cut();
    await saveCheck(dir, 'p1', checkOn(2), noon(2));
    expect(readFollowed(dir, 'p2')).toMatchObject({ damaged: expect.any(String) as string, isUnheard: true });
    expect(readFollowed(dir, 'p1')).not.toHaveProperty('isUnheard');
    // from here the days count for this one
    const { history } = await saveCheck(dir, 'p2', checkOn(20), noon(20));
    expect(history.damaged).toBe(noon(20).toISOString());
    expect(history).not.toHaveProperty('isUnheard');
    expect(readFollowed(dir, 'p2')).toEqual(history);
  });
});

describe('what a power loss leaves behind', () => {
  it.each(['security.json', 'security-settings.json', 'security-history.json'])('is no reason to stop: %s with nothing but zeros in it', async (name) => {
    put(name, '\0'.repeat(9000));
    expect(() => assertPlainOutput(dir)).not.toThrow();
    await saveCheck(dir, 'p1', checkOn(1), noon(1));
    await writeSettings(dir, 'p1', { online: 'off' });
    expect([readCheck(dir), readHistory(dir, 'p1'), readSettings(dir, 'p1')]).toMatchObject([{ at: checkOn(1).at }, { check: checkOn(1).at }, { online: 'off' }]);
  });

  it('is not somebody else\'s file that only begins with zeros', () => {
    put('security.json', `${'\0'.repeat(9000)}mine`);
    expect(() => assertPlainOutput(dir)).toThrow(OutputRefused);
  });
});

describe('a lock', () => {
  const file = () => path.join(dir, 'x.json');

  it('lets one in after the other', async () => {
    const order: string[] = [];
    const one = async (name: string): Promise<void> => {
      order.push(`${name} in`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push(`${name} out`);
    };
    await Promise.all(['a', 'b', 'c'].map((name) => withLock(file(), () => one(name))));
    expect(order.filter((_, i) => i % 2 === 0).map((s) => s[0])).toEqual(order.filter((_, i) => i % 2 === 1).map((s) => s[0]));
    expect(readdirSync(dir)).toEqual([]);
  });

  it('is given back when the work fails', async () => {
    await expect(withLock(file(), () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await withLock(file(), () => Promise.resolve(5))).toBe(5);
  });

  it('that was left behind is taken, and one in use is waited for and then named', async () => {
    put('x.json.lock', '');
    await expect(withLock(file(), () => Promise.resolve(1), 50)).rejects.toThrow('another lay is writing x.json. Try again');
    utimesSync(path.join(dir, 'x.json.lock'), noon(1), noon(1));
    expect(await withLock(file(), () => Promise.resolve(1), 50)).toBe(1);
  });
});

describe('these files belong to lay', () => {
  it('so a folder that holds only them is one of lay', async () => {
    await writeSettings(dir, 'p1', { online: 'off' });
    expect(isLayOutputFolder(dir)).toBe(true);
    rmSync(path.join(dir, 'security-settings.json'));
    await writeCheck(dir, checkOf([]));
    expect(isLayOutputFolder(dir)).toBe(true);
    expect(() => assertPlainOutput(dir)).not.toThrow();
    rmSync(path.join(dir, '.lay-output'));
    // what a computer that was switched off leaves behind
    put('security.json.123.0a1b2c3d.tmp', 'half');
    put('security-history.json.123.0a1b2c3d.tmp', 'half');
    put('security-history.json.lock', '');
    utimesSync(path.join(dir, 'security-history.json.lock'), noon(1), noon(1));
    put('security-history.json.bad', 'half');
    expect(isLayOutputFolder(dir)).toBe(true);
    rmSync(path.join(dir, 'security.json'));
    await changeHistory(dir, 'p1', noon(1), (h) => h);
    rmSync(path.join(dir, '.lay-output'));
    expect(isLayOutputFolder(dir)).toBe(true);
  });

  it.each(['security.json', 'security-settings.json', 'security-history.json'])('and %s of somebody else is never replaced', async (name) => {
    put(name, '{"mine":true}');
    expect(isLayOutputFolder(dir)).toBe(false);
    expect(() => assertPlainOutput(dir)).toThrow(OutputRefused);
    const write = { 'security.json': () => writeCheck(dir, checkOf([])), 'security-settings.json': () => writeSettings(dir, 'p1', {}), 'security-history.json': () => saveCheck(dir, 'p1', checkOf([]), noon(1)) };
    await expect(write[name as keyof typeof write]()).rejects.toThrow(OutputRefused);
    expect(readFileSync(path.join(dir, name), 'utf8')).toBe('{"mine":true}');
  });

  it('and neither is one that also has another name', async () => {
    mkdirSync(path.join(dir, 'other'));
    await writeCheck(path.join(dir, 'other'), checkOf([]));
    linkSync(path.join(dir, 'other/security.json'), path.join(dir, 'security.json'));
    await expect(writeCheck(dir, checkOf([]))).rejects.toThrow(/hard link/);
  });
});
