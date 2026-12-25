/** Another program (a virus scanner, a backup, an editor) holds one of lay's own files open: Windows then lets nobody read it. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { openLiveStore } from '../src/live/store.js';
import { type History, addSnooze } from '../src/security/history.js';
import { matchInstalled } from '../src/security/match.js';
import { changeHistory, changeSettings, readHistory, readSettings, rememberKept, saveCheck, writeSettings } from '../src/security/saved.js';
import { type SecurityService, openSecurity } from '../src/security/service.js';
import { FileBusy, assertPlainOutput, defaultOutDir, projectKey } from '../src/store/outdir.js';
import { withLock } from '../src/system/persist.js';
import { checkOf, pkg } from './helpers/security-check.js';
import { osvRecord, services, world } from './helpers/security-services.js';

/** File name -> until when nobody can open it, or put another one in its place. */
const { held, stuck, code } = vi.hoisted(() => ({ held: new Map<string, number>(), stuck: new Map<string, number>(), code: { is: 'EBUSY' } }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const refuse = (file: unknown, list = held): void => {
    const name = String(file).replaceAll('\\', '/').split('/').at(-1)!;
    if ((list.get(name) ?? 0) > Date.now()) throw Object.assign(new Error(`${code.is}: resource busy or locked, open '${String(file)}'`), { code: code.is });
  };
  const readFileSync = ((file: string, ...rest: []) => (refuse(file), fs.readFileSync(file, ...rest))) as typeof fs.readFileSync;
  const openSync = ((file: string, ...rest: [string]) => (refuse(file), fs.openSync(file, ...rest))) as typeof fs.openSync;
  const promises = {
    ...fs.promises,
    rename: async (from: string, to: string) => (refuse(from, stuck), refuse(to, stuck), fs.promises.rename(from, to)),
    writeFile: (async (file: string, ...rest: [string]) => (refuse(file, stuck), fs.promises.writeFile(file, ...rest))) as typeof fs.promises.writeFile,
  };
  return { ...fs, readFileSync, openSync, promises, default: { ...fs, readFileSync, openSync, promises } };
});
const hold = (name: string, ms: number): void => void held.set(name, Date.now() + ms);
/** It can be read, and not be written. */
const stick = (name: string, ms: number): void => void stuck.set(name, Date.now() + ms);

let base: string;
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'lay-busy-'));
  held.clear();
  stuck.clear();
  code.is = 'EBUSY';
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

const a = pkg('npm/a@1.0.0');
const found = checkOf([a, pkg('npm/b@1.0.0')], { osv: { 'npm/a@1.0.0': ['A-1'], 'npm/b@1.0.0': ['B-1'] }, records: { 'A-1': osvRecord('A-1', 'a'), 'B-1': osvRecord('B-1', 'b') } });
const now = new Date('2026-12-25T10:00:00.000Z');
const snooze = (i: number, reason: string) => (h: History): History => addSnooze(h, matchInstalled(found).rows[i], { until: '2027-06-01', reason, at: now.toISOString() });
const reasons = (): string[] | string | undefined => {
  const h = readHistory(base, 'p');
  return typeof h === 'object' ? h.snoozes.map((s) => s.reason) : h;
};

describe('the history', () => {
  beforeEach(async () => {
    await saveCheck(base, 'p', found, now);
    await changeHistory(base, 'p', now, snooze(0, 'first'));
  });

  it.each([100, 300, 420, 900])('held for %i ms keeps everything that is in it', async (ms) => {
    hold('security-history.json', ms);
    await changeHistory(base, 'p', now, snooze(1, 'second'));
    expect(reasons()).toEqual(['first', 'second']);
    expect((readHistory(base, 'p') as History).damaged).toBeUndefined();
    expect(existsSync(path.join(base, 'security-history.json.bad'))).toBe(false);
  });

  it('held for longer is left alone, and the reason is not "damaged"', async () => {
    hold('security-history.json', 60_000);
    await expect(changeHistory(base, 'p', now, snooze(1, 'second'))).rejects.toThrow(/security-history\.json cannot be opened \(EBUSY\): another program may be using it/);
    expect(() => readHistory(base, 'p')).toThrow(/cannot be opened/);
    held.clear();
    expect(reasons()).toEqual(['first']);
  });

  it('that really is damaged is still put aside', async () => {
    writeFileSync(path.join(base, 'security-history.json'), '{"v":1,"security":"history","project":"p","sno');
    await changeHistory(base, 'p', now, snooze(1, 'second'));
    expect(reasons()).toEqual(['second']);
    expect(existsSync(path.join(base, 'security-history.json.bad'))).toBe(true);
  });

  it('that is damaged is still known to be, when the new one cannot take its place at once', async () => {
    writeFileSync(path.join(base, 'security-history.json'), '{"v":1,"security":"history","project":"p","sno');
    stick('security-history.json', 60_000);
    await expect(changeHistory(base, 'p', now, snooze(1, 'second'))).rejects.toThrow(/another program may be using it/);
    expect(readHistory(base, 'p')).toBe('damaged');
    stuck.clear();
    await changeHistory(base, 'p', now, snooze(1, 'second'));
    expect(readHistory(base, 'p')).toMatchObject({ damaged: now.toISOString(), snoozes: [{ reason: 'second' }] });
    expect(readFileSync(path.join(base, 'security-history.json.bad'), 'utf8')).toContain('"sno');
  });

  it('is written although another program refuses that for a second and a half', async () => {
    stick('security-history.json', 1500);
    await changeHistory(base, 'p', now, snooze(1, 'second'));
    expect(reasons()).toEqual(['first', 'second']);
  });

  it.each(['EMFILE', 'EIO'])('that cannot be read for another reason (%s) is not damaged either', async (reason) => {
    code.is = reason;
    hold('security-history.json', 300);
    expect(() => readHistory(base, 'p')).toThrow(FileBusy);
    await changeHistory(base, 'p', now, snooze(1, 'second'));
    expect(reasons()).toEqual(['first', 'second']);
  });

  it('that is held does not stop a scan, which writes other files', () => {
    hold('security-history.json', 60_000);
    expect(() => assertPlainOutput(base)).not.toThrow();
    hold('model.ndjson', 60_000);
    writeFileSync(path.join(base, 'model.ndjson'), '');
    expect(() => assertPlainOutput(base)).toThrow(/another program may be using it/);
  });
});

it('lines of a live source wait for a file that is held, and nothing else does', async () => {
  const say = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const day = `${new Date().toISOString().slice(0, 10)}.ndjson`;
  const store = await openLiveStore({ dir: path.join(base, 'live'), flushMs: 20 });
  const seen = (host: string) => [{ ts: new Date().toISOString(), source: { collector: 'node', service: 'api' }, kind: 'http-out' as const, method: 'GET', host, path: '/', status: 200, durationMs: 1, ok: true, count: 1 }];
  try {
    store.add(seen('one.example'));
    await vi.waitFor(() => expect(readFileSync(path.join(base, 'live', day), 'utf8')).toContain('one.example'));
    hold(day, 60_000);
    store.add(seen('two.example'));
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    await vi.waitFor(() => expect(say.mock.calls.join()).toContain('another program may be using it'), { timeout: 5000 });
    clearInterval(timer);
    // it stood still for nobody meanwhile, and says it once
    expect(ticks).toBeGreaterThan(10);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(say).toHaveBeenCalledTimes(1);
    held.clear();
    await vi.waitFor(() => expect(readFileSync(path.join(base, 'live', day), 'utf8')).toContain('two.example'));
  } finally {
    say.mockRestore();
    held.clear();
    await store.close();
  }
});

describe('a lay that stands still while it writes', () => {
  const file = (name: string): string => path.join(base, name);
  /** As if this lay had slept for long: another one took the lock over, wrote its own file, and gave the lock back. */
  const takeOver = (name: string, text: string): void => {
    writeFileSync(file(`${name}.lock`), 'another lay');
    writeFileSync(file(name), text);
    // a moment later: the one that slept may just have looked at the lock, before the other one came
    setTimeout(() => stuck.clear(), 200);
    setTimeout(() => rmSync(file(`${name}.lock`), { force: true }), 700);
  };
  const online = { at: '2026-12-24T10:00:00.000Z', services: ['osv' as const], neverSend: [], kept: [] };

  it('puts nothing over the "no" of another one', async () => {
    await writeSettings(base, 'p', { online });
    stick('security-settings.json', 60_000);
    const late = changeSettings(base, 'p', (s) => ({ ...s, daily: false }));
    await vi.waitFor(() => expect(readdirSync(base).some((f) => /settings\.json\..*tmp$/.test(f))).toBe(true));
    takeOver('security-settings.json', '{"v":1,"security":"settings","project":"p","online":"off","others":{}}');
    // it begins again with what the other one wrote
    await late;
    expect(readSettings(base, 'p')).toEqual({ online: 'off', daily: false });
  });

  it('does not put the history of another one aside as a damaged one', async () => {
    await saveCheck(base, 'p', found, now);
    const whole = readFileSync(file('security-history.json'), 'utf8');
    writeFileSync(file('security-history.json'), '{"v":1,"security":"history","project":"p","sno');
    stick('security.json', 60_000);
    const late = saveCheck(base, 'p', { ...found, at: '2026-12-25T09:59:00.000Z' }, now);
    await vi.waitFor(() => expect(readdirSync(base).some((f) => /security\.json\..*tmp$/.test(f))).toBe(true));
    takeOver('security-history.json', whole);
    await late;
    expect(existsSync(file('security-history.json.bad'))).toBe(false);
  });
});

describe('a lock', () => {
  const file = (): string => path.join(base, 'x.json');
  const lock = (): string => `${file()}.lock`;
  const old = new Date(Date.now() - 60_000);
  const ms = async (work: () => Promise<unknown>): Promise<number> => {
    const start = performance.now();
    await work();
    return performance.now() - start;
  };

  it('that was left behind and cannot be taken away is waited for, and not for ever', async () => {
    writeFileSync(lock(), 'x');
    utimesSync(lock(), old, old);
    stick('x.json.lock', 60_000);
    await expect(withLock(file(), () => Promise.resolve(1), 200)).rejects.toThrow();
  });

  it('that nobody may make here is given up after a second', async () => {
    code.is = 'EPERM';
    stick('x.json.lock', 60_000);
    expect(await ms(() => expect(withLock(file(), () => Promise.resolve(1))).rejects.toThrow(/EPERM/))).toBeLessThan(5000);
  });

  it('that another lay took over is noticed before anything is written, and stays with that one', async () => {
    const wrote: string[] = [];
    let go = (): void => undefined;
    const asleep = new Promise<void>((resolve) => (go = resolve));
    const first = withLock(file(), async (isStillMine) => {
      await asleep;
      await isStillMine();
      wrote.push('first');
    });
    await vi.waitFor(() => expect(existsSync(lock())).toBe(true));
    utimesSync(lock(), old, old);
    await withLock(file(), async (isStillMine) => {
      go();
      await expect(first).rejects.toThrow(FileBusy);
      // it did not take the lock of this one away
      await isStillMine();
      wrote.push('second');
    });
    expect(wrote).toEqual(['second']);
    expect(existsSync(lock())).toBe(false);
  });
});

it('the settings held for a moment are not taken for "never asked", and nothing is written over them', async () => {
  const settings = { online: { at: '2026-12-24T10:00:00.000Z', services: ['osv' as const], neverSend: [], kept: [] }, daily: false };
  await writeSettings(base, 'p', settings);
  hold('security-settings.json', 60_000);
  await expect(rememberKept(base, 'p', settings, { neverSend: [], kept: ['npm/x'], view: '' })).rejects.toThrow(/cannot be opened/);
  expect(() => readSettings(base, 'p')).toThrow(/cannot be opened/);
  held.clear();
  expect(readSettings(base, 'p')).toEqual(settings);
});

describe('a project', () => {
  let project: string;
  const open: SecurityService[] = [];
  afterEach(async () => void (await Promise.all(open.splice(0).map((s) => s.close()))));
  beforeEach(() => {
    project = path.join(base, 'shop');
    mkdirSync(project);
    vi.stubEnv('LAY_HOME', path.join(base, 'home'));
    writeFileSync(path.join(project, 'package.json'), '{"dependencies":{"a":"*"}}');
    writeFileSync(path.join(project, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/a': { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a.tgz' } } }));
  });
  const it_ = () => services(world({ affected: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a') } })).fetch;
  const lay = async (...argv: string[]): Promise<{ code: number; out: string; err: string }> => {
    let [out, err] = ['', ''];
    const code = await main(['security', ...argv], { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd: project, fetch: it_() });
    return { code, out, err };
  };

  it.each(['security.json', 'security-history.json'])('is reported although %s is held at the end of the check', async (name) => {
    await lay('--online', 'on');
    // open again for lay's own reading before the check, and then held
    const fetch = it_();
    let [out, err] = ['', ''];
    const code = await main(['security', '--fail-on', 'high'], { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd: project, fetch: (url, init) => (hold(name, 60_000), fetch(url, init)) });
    expect(out).toContain('a 1.0.0');
    expect(code).toBe(1);
    expect(err).toContain('the answers could not be saved');
    expect(err).toContain('another program may be using it');
    expect(err).not.toContain('delete it');
  });

  it('that cannot be looked at says so, and the page can try again', async () => {
    await lay('--online', 'on');
    hold('security-settings.json', 60_000);
    const { code, out, err } = await lay();
    expect({ code, out }).toEqual({ code: 2, out: '' });
    expect(err).toContain('another program may be using it');
    const lines: string[] = [];
    const service = openSecurity({ place: { root: project, outDir: defaultOutDir(project) }, canChange: true, fetch: () => Promise.reject(new Error('nobody')), pages: () => 1, changed: () => undefined, log: (line) => lines.push(line) });
    expect(() => service.answer()).toThrow(/cannot be opened/);
    // nobody asked for this one: it must not end the server
    expect(() => service.pageOpened()).not.toThrow();
    held.clear();
    expect(service.answer().totals.packages).toBe(1);
    await service.close();
  });

  const page = (fetch = it_()): { service: SecurityService; asked: () => number } => {
    let asked = 0;
    const service = openSecurity({ place: { root: project, outDir: defaultOutDir(project) }, canChange: true, fetch: (url, init) => (asked++, fetch(url, init)), pages: () => 1, changed: () => undefined, log: () => undefined });
    open.push(service);
    return { service, asked: () => asked };
  };

  it('sends nothing while lay cannot write down which names have to stay here', async () => {
    await lay('--online', 'on');
    writeFileSync(path.join(project, 'lay.config.json'), '{"security":{"neverSend":["@acme/*"]}}');
    stick('security-settings.json', 60_000);
    const fetch = it_();
    let asked = 0;
    let err = '';
    const ended = await main(['security'], { stdout: () => undefined, stderr: (t) => (err += t), cwd: project, fetch: (url, init) => (asked++, fetch(url, init)) });
    expect({ ended, asked }).toEqual({ ended: 2, asked: 0 });
    expect(err).toContain('lay could not write down which names have to stay on this computer');
    const { service, asked: byPage } = page();
    await service.check({});
    await service.idle();
    expect(service.answer().problem).toContain('which names have to stay on this computer');
    expect(byPage()).toBe(0);
  });

  it('keeps what a check found in sight, although the history can be neither written nor read', async () => {
    await lay('--online', 'on');
    const { service } = page();
    service.answer();
    stick('security.json', 60_000);
    await service.check({});
    await service.idle();
    expect(service.answer().problem).toContain('the answers could not be saved');
    hold('security-history.json', 60_000);
    expect(service.answer().groups.flatMap((g) => g.rows.map((r) => r.package))).toEqual(['a']);
    // a button does not go by what was there before
    await expect(service.settings({ daily: 'x' })).rejects.toThrow();
  });

  it.each([
    ['is free again', false],
    ['is still held when the next check begins', true],
  ])('hears that a finding is gone which only a check knew that could not be saved, when the file %s', async (_when, isHeld) => {
    await lay('--online', 'on');
    const [none, all] = [services(world()).fetch, it_()];
    let isThere = false;
    let begins = (): void => undefined;
    const { service } = page((url, init) => (begins(), (isThere ? all : none)(url, init)));
    await service.check({});
    await service.idle();
    expect(service.answer().gone.rows.map((r) => r.package)).toEqual(['a']);
    isThere = true;
    stick('security.json', 60_000);
    // it cannot be saved twice, and both are known afterwards
    for (let i = 0; i < 2; i++) {
      await service.check({});
      await service.idle();
      expect(service.answer().problem).toContain('could not be saved');
    }
    isThere = false;
    if (isHeld) begins = () => stuck.clear();
    else stuck.clear();
    await service.check({});
    await service.idle();
    expect(service.answer()).not.toHaveProperty('problem');
    const history = readHistory(defaultOutDir(project), projectKey(project)) as History;
    // it came back in between, so it is gone since the last check and not since the first
    expect(history.gone.map((g) => g.at)).toEqual([history.check]);
  }, 60_000);

  it.each([
    ['of the browser', true],
    ['on the network, where nobody may press a button', false],
  ])('that shows a name which stays here writes it down for the day it would be sent: the page %s', async (_what, canChange) => {
    await lay('--online', 'on');
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const said: string[] = [];
      const service = openSecurity({ place: { root: project, outDir: defaultOutDir(project) }, canChange, fetch: () => Promise.reject(new Error('nobody')), pages: () => 0, changed: () => undefined, log: (line) => said.push(line) });
      open.push(service);
      writeFileSync(path.join(project, 'lay.config.json'), '{"security":{"neverSend":["a"]}}');
      stick('security-settings.json', 60_000);
      expect(service.answer()).not.toHaveProperty('problem');
      await vi.waitFor(() => expect(service.answer().problem).toContain('lay cannot write down now which names have to stay on this computer'), { timeout: 10_000 });
      expect(said).toHaveLength(1);
      expect(service.answer().problem).not.toContain(base);
      // nobody has to look at the page again for it
      stuck.clear();
      const written = (): unknown => readSettings(defaultOutDir(project), projectKey(project)).online;
      await vi.waitFor(() => {
        vi.advanceTimersByTime(60_000);
        expect(written()).toMatchObject({ neverSend: ['a'], kept: ['npm/a'] });
      }, { timeout: 10_000 });
      await vi.waitFor(() => expect(service.answer()).not.toHaveProperty('problem'));
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('is not asked about when the history is a file lay has to leave alone', async () => {
    await lay('--online', 'on');
    const { service, asked } = page();
    writeFileSync(path.join(defaultOutDir(project), 'security-history.json'), 'something else');
    expect(service.answer().first.join('\n')).toContain('It does not look like one lay wrote, so lay does not replace it');
    await service.check({});
    await service.idle();
    expect(service.answer().problem).toContain('delete it');
    expect(asked()).toBe(0);
  });

  it('that stops for a reason nobody chose says so on the page', async () => {
    await lay('--online', 'on');
    const fetch = it_();
    const { service } = page((url, init) => (hold('security-settings.json', 3000), fetch(url, init)));
    service.answer();
    await service.check({});
    await service.idle();
    held.clear();
    expect(service.answer().problem).toContain('lay could not read whether it may go on asking');
  });

  it('is not asked about on, when lay cannot read whether it still may', async () => {
    await lay('--online', 'on');
    const fetch = it_();
    let asked = 0;
    let err = '';
    await main(['security'], { stdout: () => undefined, stderr: (t) => (err += t), cwd: project, fetch: (url, init) => (asked++, hold('security-settings.json', 60_000), fetch(url, init)) });
    expect(asked).toBeLessThanOrEqual(2);
    expect(err).toContain('so it stopped');
    expect(projectKey(project)).toContain('shop-');
  });
});
