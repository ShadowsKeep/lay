/** The yes to asking online, and the last check: two files in the project's output folder. */
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agreed, readCheck, readSettings, servicesFor, writeCheck, writeSettings } from '../src/security/saved.js';
import { OutputRefused, assertPlainOutput, isLayOutputFolder } from '../src/store/outdir.js';
import { checkOf, installedOf, pkg } from './helpers/security-check.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'lay-saved-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, text: string): void => writeFileSync(path.join(dir, name), text);

describe('what was agreed', () => {
  it('is kept, and "off" is too', async () => {
    expect(readSettings(dir, 'p1')).toEqual({});
    await writeSettings(dir, 'p1', { online: { at: '2026-12-24T14:05:00.000Z', services: ['osv', 'kev'] } });
    expect(readSettings(dir, 'p1')).toEqual({ online: { at: '2026-12-24T14:05:00.000Z', services: ['osv', 'kev'] } });
    await writeSettings(dir, 'p1', { online: 'off' });
    expect(readSettings(dir, 'p1')).toEqual({ online: 'off' });
    expect(agreed(readSettings(dir, 'p1'), ['osv'])).toBe(false);
    expect(agreed(readSettings(dir, 'p1'), [])).toBe(false);
  });

  it.each(['', '{', '[]', 'null', '{"v":2,"security":"settings","project":"p1","online":{"at":"2026-12-24","services":["osv"]}}', '{"v":1,"security":"settings","project":"p1","online":true}', '{"v":1,"security":"settings","project":"p1","online":{"at":"2026-12-24","services":["osv","everyone"]}}', '{"v":1,"security":"settings","project":"p1","online":{"at":"2026-12-24","services":"osv"}}', '{"v":1,"security":"settings","project":"p1","online":{"at":5,"services":["osv"]}}'])('is nothing in a file lay cannot read: %s', (text) => {
    put('security-settings.json', text);
    expect(readSettings(dir, 'p1')).toEqual({});
    expect(agreed(readSettings(dir, 'p1'), ['osv'])).toBe(false);
  });

  it('counts for one project, also when another one shares the folder', async () => {
    const online = { at: '2026-12-24T14:05:00.000Z', services: ['osv' as const, 'kev' as const] };
    await writeSettings(dir, 'p1', { online });
    expect(readSettings(dir, 'p2')).toEqual({});
    expect(agreed(readSettings(dir, 'p2'), ['osv'])).toBe(false);
    put('security-settings.json', JSON.stringify({ v: 1, security: 'settings', online }));
    expect(readSettings(dir, 'p1')).toEqual({});
  });

  it('for npm does not cover PHP', () => {
    const yes = { online: { at: 'x', services: ['osv' as const, 'kev' as const] } };
    expect(agreed(yes, servicesFor(installedOf([pkg('npm/a@1.0.0')])))).toBe(true);
    expect(agreed(yes, servicesFor(installedOf([pkg('npm/a@1.0.0'), pkg('php/a/b@1.0.0')])))).toBe(false);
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

describe('both files belong to lay', () => {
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
    expect(isLayOutputFolder(dir)).toBe(true);
  });

  it.each(['security.json', 'security-settings.json'])('and %s of somebody else is never replaced', async (name) => {
    put(name, '{"mine":true}');
    expect(isLayOutputFolder(dir)).toBe(false);
    expect(() => assertPlainOutput(dir)).toThrow(OutputRefused);
    await expect(name === 'security.json' ? writeCheck(dir, checkOf([])) : writeSettings(dir, 'p1', {})).rejects.toThrow(OutputRefused);
    expect(readFileSync(path.join(dir, name), 'utf8')).toBe('{"mine":true}');
  });

  it('and neither is one that also has another name', async () => {
    mkdirSync(path.join(dir, 'other'));
    await writeCheck(path.join(dir, 'other'), checkOf([]));
    linkSync(path.join(dir, 'other/security.json'), path.join(dir, 'security.json'));
    await expect(writeCheck(dir, checkOf([]))).rejects.toThrow(/hard link/);
  });
});
