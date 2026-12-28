/** lay kit: packs that are added, imported, allowed, exported and removed. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, ends, place } from './terminal.mjs';

export const title = 'The command line: kits';
export const start = place;

const RULES = path.join(ROOT, 'examples', 'packs', 'twenty-ui.json');
const CODE = path.join(ROOT, 'examples', 'packs', 'node-cron.mjs');
let homes = 0;
/** A lay with no kits yet: kit('add', 'php'). */
const kits = (t) => {
  const home = t.at(`kits-${++homes}`);
  const kit = (...args) => t.lay(['kit', ...args], { env: { LAY_HOME: home } });
  return Object.assign(kit, { home, file: (...parts) => path.join(home, 'packs', ...parts) });
};
const hash = (text) => /sha256 ([0-9a-f]{64})/.exec(text)[1];

export default function ({ group, check }) {
  group('Kits', () => {
    check('without a kit, list says how to import one and names the packs that are built in', async (_, t) => {
      const kit = kits(t);
      const { out } = ends(await kit('list'), 0);
      assert.match(out, /^no kits installed \(lay kit import <file>\)/);
      assert.match(out, /builtin packs: astro, compose, env, expo-router, http, map, next, twenty/);
    });
    check('library lists the packs lay ships, and add installs one that is switched off', async (_, t) => {
      const kit = kits(t);
      assert.match(ends(await kit('library'), 0).out, /^expo {2}.*\n {2}not added\n\n(.*\n.*\n\n)*php {2}.*\n {2}not added/m);
      const { out } = ends(await kit('add', 'php'), 0);
      assert.match(out, /^imported php \(php\)\nswitched off until you allow it: php\/php\nread the code first: lay kit show php/);
      assert.doesNotMatch((await kit('library')).out, /^php {2}.*\n {2}not added/m);
      assert.match(ends(await kit('add', 'php'), 2).err, /kit php is installed; --replace overwrites it/);
      ends(await kit('add', 'php', '--replace'), 0);
      assert.match(ends(await kit('add', 'nosuch'), 2).err, /the library has no pack named nosuch \(lay kit library lists it\)/);
    });
    check('--dry-run shows what a kit has and installs nothing', async (_, t) => {
      const kit = kits(t);
      assert.match(ends(await kit('add', 'expo', '--dry-run'), 0).out, /^expo[\s\S]*nothing was imported \(--dry-run\)/);
      assert.match(ends(await kit('import', RULES, '--dry-run'), 0).out, /^twenty-ui {2}1\.0\.0[\s\S]*rules only[\s\S]*nothing was imported/);
      assert.match((await kit('list')).out, /^no kits installed/);
    });
    check('import takes one pack file with rules, and it works at once', async (_, t) => {
      const kit = kits(t);
      assert.equal(ends(await kit('import', RULES), 0).out.trim(), 'imported twenty-ui (twenty-ui)');
      assert.match(ends(await kit('list'), 0).out, /^twenty-ui {2}1\.0\.0 .*\n {2}twenty-ui {2}rules only, on$/m);
      assert.match(ends(await kit('import', RULES), 2).err, /--replace overwrites it/);
      assert.match(ends(await kit('import', RULES, '--replace'), 0).out, /replacing the one before/);
    });
    check('code runs only after trust with the hash that show prints, and stops when the code changes', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', CODE), 0);
      const shown = ends(await kit('show', 'node-cron'), 0).out;
      const sha = hash(shown);
      assert.ok(shown.trimEnd().endsWith(`lay kit trust node-cron/node-cron --sha256 ${sha}`));
      assert.match(ends(await kit('trust', 'node-cron/node-cron', '--sha256', '0'.repeat(64)), 2).err, /does not have that hash, so it stays switched off/);
      assert.match(ends(await kit('trust', 'node-cron/node-cron', '--sha256', sha), 0).out, /is allowed to run, with full access/);
      assert.match((await kit('list')).out, /node-cron {2}code, allowed/);
      writeFileSync(kit.file('node-cron', 'node-cron.mjs'), `${readFileSync(CODE, 'utf8')}\n// changed\n`);
      assert.match((await kit('list')).out, /node-cron {2}code, switched off/);
    });
    check('untrust switches code off again', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', CODE), 0);
      ends(await kit('trust', 'node-cron/node-cron', '--sha256', hash((await kit('show', 'node-cron')).out)), 0);
      assert.equal(ends(await kit('untrust', 'node-cron/node-cron'), 0).out.trim(), 'node-cron/node-cron is switched off');
      assert.match((await kit('list')).out, /node-cron {2}code, switched off/);
    });
    check('untrust with a pack the kit does not have says so, as trust does', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', CODE), 0);
      assert.match(ends(await kit('trust', 'node-cron/nosuch', '--sha256', '0'.repeat(64)), 2).err, /kit node-cron has no pack named nosuch/);
      assert.match(ends(await kit('untrust', 'node-cron/nosuch'), 2).err, /kit node-cron has no pack named nosuch/);
    });
    check('trust without a hash, with half a hash or without a pack says what is needed', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', CODE), 0);
      for (const args of [['node-cron/node-cron'], ['node-cron/node-cron', '--sha256', 'abc']]) assert.match(ends(await kit('trust', ...args), 2).err, /--sha256 <hex> is needed, the whole hash of the code you read: lay kit show node-cron prints it/);
      assert.match(ends(await kit('trust', 'node-cron'), 2).err, /name the pack as <kit>\/<pack> \(got "node-cron"\)/);
    });
    check('an installed kit works in a scan, one that is not allowed is named, and --no-installed-packs leaves all out', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', RULES), 0);
      ends(await kit('import', CODE), 0);
      t.small('with-kits', { 'package.json': { name: 'shop', dependencies: { 'twenty-ui': '1' } }, 'a.tsx': "import { Button } from 'twenty-ui';\nexport const a = () => <Button />;\n" });
      const [on, off] = await t.all([['packs', 'with-kits'], ['packs', 'with-kits', '--no-installed-packs']], { env: { LAY_HOME: kit.home } });
      assert.match(ends(on, 0).out, /^twenty-ui +\S+ +yes /m);
      assert.match(on.err, /not run, installed code not allowed yet \(lay kit trust\): node-cron\/node-cron/);
      assert.doesNotMatch(ends(off, 0).out, /^twenty-ui /m);
    });
    check('export writes a kit that another lay imports', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', RULES), 0);
      const file = t.at('mine.laykit.json');
      assert.match(ends(await kit('export', 'twenty-ui', '--name', 'my-rules', '--description', 'My rules', '--out', file), 0).out, /^wrote .*mine\.laykit\.json \(twenty-ui\)\nread it before you share it/);
      const other = kits(t);
      assert.match(ends(await other('import', file), 0).out, /^imported my-rules \(twenty-ui\)/);
      assert.match((await other('list')).out, /^my-rules {2}.* {2}My rules$/m);
    });
    check('export --from takes the packs of a project, --settings its settings too', async (_, t) => {
      const kit = kits(t);
      t.small('has-packs', { 'lay-packs/ours.json': { name: 'ours', version: '1.0.0', rules: [] }, 'lay.config.json': { disable: ['compose'], packOptions: { http: { includeTests: true } } } });
      const made = ends(await kit('export', '--from', 'has-packs', '--settings', '--name', 'ours-all'), 0).json();
      assert.deepEqual([made.format, made.name, made.packs.map((p) => p.name), made.settings.disable], ['lay-kit-1', 'ours-all', ['ours'], ['compose']]);
      t.small('no-packs', { 'a.ts': 'export {};' });
      assert.match(ends(await kit('export', '--from', 'no-packs'), 2).err, /this project has no packs of its own to export/);
      assert.match(ends(await kit('export', '--from', 'has-packs', '--out', path.join('has-packs', 'k.json')), 2).err, /has-packs/);
      assert.ok(!existsSync(t.at('has-packs/k.json')));
    });
    check('export does not write over a file that is not a kit, or into a folder that is not there', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', RULES), 0);
      t.put('letter.txt', 'mine');
      assert.match(ends(await kit('export', 'twenty-ui', '--out', 'letter.txt'), 2).err, /exists and is not a kit file, so lay does not overwrite it/);
      assert.equal(readFileSync(t.at('letter.txt'), 'utf8'), 'mine');
      assert.match(ends(await kit('export', 'twenty-ui', '--out', 'nowhere/k.json'), 2).err, /the folder .*nowhere does not exist/);
    });
    check('remove takes a kit away, also one that is broken, and names one that is not there', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', RULES), 0);
      assert.equal(ends(await kit('remove', 'twenty-ui'), 0).out.trim(), 'removed twenty-ui');
      assert.match(ends(await kit('remove', 'twenty-ui'), 2).err, /no kit named twenty-ui is installed/);
      mkdirSync(kit.file('broken'), { recursive: true });
      writeFileSync(kit.file('broken', 'kit.json'), '{');
      assert.match(ends(await kit('list'), 0).out, /problem: kit broken: the kit is not valid JSON/);
      assert.equal(ends(await kit('remove', 'broken'), 0).out.trim(), 'removed broken');
    });
    check('a file that is no kit is refused with the reason', async (_, t) => {
      const kit = kits(t);
      const said = async (file) => ends(await kit('import', file), 2).err;
      t.put('half.json', '{ "name": ');
      t.put('other.json', { name: 'x', version: '1.0.0' });
      t.put('named.json', { name: 'compose', version: '1.0.0', rules: [] });
      t.put('bare.mjs', 'export default {};');
      t.put('letter.md', '# hello');
      assert.match(await said('nowhere.json'), /file not found: .*nowhere\.json/);
      assert.match(await said('half.json'), /half\.json is not valid JSON/);
      assert.match(await said('other.json'), /other\.json is not a kit \("format": "lay-kit-1"\) or a declarative pack/);
      assert.match(await said('named.json'), /"compose" is a builtin pack, so a kit may not bring its own pack of that name/);
      assert.match(await said('bare.mjs'), /a kit needs the pack written as export default \{ name/);
      assert.match(await said('letter.md'), /import takes a \.laykit\.json kit, or one \.json, \.mjs or \.js pack file/);
      assert.match(ends(await kit('show', '../other'), 2).err, /"\.\.\/other" is not a kit name/);
      assert.ok(!existsSync(kit.file()) || readdirSync(kit.file()).length === 0);
    });
    check('a missing name shows how the command is written', async (_, t) => {
      const kit = kits(t);
      for (const [name, use] of [['show', '<kit>'], ['remove', '<kit>'], ['import', '<file>'], ['add', '<name>']]) assert.equal(ends(await kit(name), 2).err, `lay: usage: lay kit ${name} ${use}\n`);
      assert.equal(ends(await kit('nosuch'), 2).err, 'lay: unknown command: kit nosuch (run "lay kit help")\n');
    });
    check('--json prints {"ok": true} or {"ok": false} with a code, for list, library, add, show, trust, untrust, remove and export --out', async (_, t) => {
      const kit = kits(t);
      const ok = async (...args) => { const r = ends(await kit(...args, '--json'), 0).json(); assert.equal(r.ok, true, args[0]); return r; };
      await ok('add', 'php');
      assert.deepEqual((await ok('list')).kits.map((k) => k.name), ['php']);
      assert.deepEqual((await ok('library')).kits.map((k) => k.name), ['expo', 'hono', 'mastra', 'php', 'prisma', 'react-router', 'shopify', 'supabase']);
      const { sha256 } = (await ok('show', 'php')).kit.packs[0];
      await ok('trust', 'php/php', '--sha256', sha256);
      await ok('untrust', 'php/php');
      await ok('export', 'php', '--out', 'php.laykit.json');
      await ok('remove', 'php');
      const no = async (...args) => { const r = ends(await kit(...args, '--json'), 2).json(); assert.equal(r.ok, false); return r.error.code; };
      assert.deepEqual([await no('show', 'php'), await no('show'), await no('import', 'nowhere.json')], ['not-found', 'usage', 'not-found']);
    });
    check('--json prints {"ok": true} for every kit command, also export without --out', async (_, t) => {
      const kit = kits(t);
      ends(await kit('import', RULES), 0);
      assert.equal(ends(await kit('export', 'twenty-ui', '--json'), 0).json().ok, true);
    });
  });
}
