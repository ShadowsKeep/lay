/** The command line, fourth part: system, packs, test and the settings file. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { ends, place, scanned } from './terminal.mjs';

export const title = 'The command line: system, packs, test and the settings file';
export const start = place;

/** A settings file with a mistake in it, and what `lay <command>` says about it. */
const settings = async (t, name, text, command = 'packs') => { t.small(name, { 'a.ts': 'export const a = 1;\n', 'lay.config.json': text }); return t.lay([command, name]); };

export default function ({ group, check }) {
  group('lay system, packs and test', () => {
    check('lay system prints the parts by kind, the links by kind and the issues', async (_, t) => {
      await scanned(t);
      const { out } = ends(await t.lay(['system', 'demo']), 0);
      assert.match(out, /^system · demo · 20 nodes · 21 links · 1 issue/);
      assert.match(out, /^packs {3}compose, env, http, twenty, map$/m);
      assert.match(out, /^nodes .*datastore 2/m);
      assert.match(out, /^links .*depends-on 3/m);
      assert.match(out, /^ {2}lay\.ts:9:34 {2}error {2}map\/unknown-node/m);
    });
    check('lay system --json prints the whole model', async (_, t) => {
      await scanned(t);
      const model = ends(await t.lay(['system', 'demo', '--json']), 0).json();
      assert.deepEqual([model.nodes.length, model.links.length, model.issues.length], [20, 21, 1]);
      assert.ok(model.nodes.every((n) => n.id && n.kind && n.name));
    });
    check('lay system --only takes one pack or more', async (_, t) => {
      await scanned(t);
      assert.match(ends(await t.lay(['system', 'demo', '--only', 'compose']), 0).out, /^packs {3}compose$/m);
      assert.match(ends(await t.lay(['system', 'demo', '--only', 'compose', '--only', 'env']), 0).out, /^packs {3}compose, env$/m);
    });
    check('lay system --only with a pack that does not exist says so', async (_, t) => {
      t.small('only', { 'a.ts': 'export const a = 1;\n' });
      const r = await t.lay(['system', 'only', '--only', 'nosuch']);
      assert.match(r.out + r.err, /nosuch/);
    });
    check('lay packs says for each pack if it applies and why', async (_, t) => {
      await scanned(t);
      const { out } = ends(await t.lay(['packs', 'demo']), 0);
      assert.match(out, /^pack +source +applied +nodes +links +issues +why$/m);
      for (const [name, yes] of [['astro', 'no'], ['compose', 'yes'], ['env', 'yes'], ['expo-router', 'no'], ['http', 'yes'], ['map', 'yes'], ['next', 'no'], ['twenty', 'yes']]) assert.match(out, new RegExp(`^${name} +builtin +${yes} .*\\d {2}\\S`, 'm'), name);
    });
    check('lay packs --json has the same packs', async (_, t) => {
      await scanned(t);
      const { packs } = ends(await t.lay(['packs', 'demo', '--json']), 0).json();
      assert.deepEqual(packs.filter((p) => p.applied).map((p) => p.name).sort(), ['compose', 'env', 'http', 'map', 'twenty']);
    });
    check('code packs of the project run only with --local-packs, JSON packs without it', async (_, t) => {
      t.small('own-packs', {
        'a.ts': 'export const a = 1;\n',
        'lay-packs/ran.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('../../ran.txt', import.meta.url), 'ran');\nexport default { name: 'ran', detect: () => true, extract() {} };\n",
        'lay-packs/quiet.json': { name: 'quiet', version: '1.0.0', detect: { files: ['a.ts'] }, rules: [] },
      });
      const without = ends(await t.lay(['packs', 'own-packs']), 0);
      assert.match(without.out, /^quiet +/m);
      assert.match(without.err, /not run, this is code from the project \(--local-packs runs it\): lay-packs\/ran\.mjs/);
      assert.ok(!existsSync(t.at('ran.txt')));
      const none = ends(await t.lay(['packs', 'own-packs', '--local-packs', '--no-local-packs']), 0);
      assert.doesNotMatch(none.out, /^(quiet|ran) /m);
      assert.ok(!existsSync(t.at('ran.txt')));
      assert.match(ends(await t.lay(['packs', 'own-packs', '--local-packs']), 0).out, /^ran +/m);
      assert.ok(existsSync(t.at('ran.txt')));
    });
    check('lay test ticks what is there, names what is not with its line, and ends with 1', async (_, t) => {
      await scanned(t);
      const { out } = ends(await t.lay(['test', 'demo']), 1);
      assert.match(out, /✓ 7 {2}parcel-webhook -> parcels \(writes\)/);
      assert.match(out, /✗ 9 {2}nightly-sweep -> hooks\.slack\.com \(http\)\n +Unknown node/);
      assert.match(out, /^1 passed · 1 failed$/m);
    });
    check('lay test --json has every connection', async (_, t) => {
      await scanned(t);
      const report = ends(await t.lay(['test', 'demo', '--json']), 1).json();
      assert.deepEqual([report.passed, report.failed], [1, 1]);
    });
    check('lay test ends with 0 when all is there', async (_, t) => {
      t.demo('all-right', { 'lay.ts': "import { defineMap } from 'lay-map';\n\nexport default defineMap({ name: 'shop', links: [{ from: 'parcel-webhook', to: 'parcels', kind: 'writes' }] });\n" });
      assert.match(ends(await t.lay(['test', 'all-right']), 0).out, /^1 passed/m);
    });
    check('lay test without a map ends with 1 and says how to write one, and without the map pack with 2', async (_, t) => {
      t.small('no-map', { 'a.ts': 'export const a = 1;\n' });
      const r = ends(await t.lay(['test', 'no-map']), 1);
      assert.match(r.out + r.err, /no lay\.ts or \*\.lay\.ts map files and no @lay comments, so nothing was tested/);
      assert.match(ends(await settings(t, 'no-map-pack', { disable: ['map'] }, 'test'), 2).err, /the map pack is disabled/);
    });
    check('lay test refuses --only, and says why', async (_, t) => {
      assert.match(ends(await t.lay(['test', '.', '--only', 'map']), 2).err, /test always runs every pack/);
    });
  });

  group('The settings file', () => {
    check('--config takes another file, and a missing one is named', async (_, t) => {
      t.demo('with-config');
      t.put('mine.json', { include: ['apps'], disable: ['http'] });
      const { packs } = ends(await t.lay(['packs', 'with-config', '--json', '--config', 'mine.json']), 0).json();
      assert.ok(!packs.some((p) => p.name === 'http' && p.applied));
      for (const name of ['scan', 'check', 'system', 'packs', 'test']) {
        const r = await t.lay([name, 'with-config', '--config', 'not-here.json']);
        assert.notEqual(r.code, 0, name);
        assert.match(r.err, /config file not found: .*not-here\.json/, name);
      }
    });
    check('include and exclude decide what is read', async (_, t) => {
      t.small('limits', { 'one/a.ts': 'export const a = 1;\n', 'two/b.ts': 'export const b = 1;\n', 'one/c.gen.ts': 'export const c = 1;\n', 'lay.config.json': { include: ['one'], exclude: ['*.gen.ts'] } });
      assert.equal(ends(await t.lay(['scan', 'limits', '--json']), 0).json().files, 1);
    });
    check('broken JSON, a list and an empty file are told, and lay goes on', async (_, t) => {
      for (const [name, text, said] of [['mistake-one', '{ "include": [', /lay\.config\.json: invalid JSON/], ['mistake-two', '[]', /lay\.config\.json: expected an object/], ['mistake-three', '', /lay\.config\.json: invalid JSON/]]) {
        const r = ends(await settings(t, name, text), 0);
        assert.match(r.err, said);
      }
    });
    check('a value of the wrong kind is told by its name', async (_, t) => {
      const r = await settings(t, 'mistake-four', { include: 'src', maxFiles: -1, packOptions: [], declarativePacks: {} });
      for (const name of ['include', 'maxFiles', 'packOptions', 'declarativePacks']) assert.match(r.err, new RegExp(`ignoring "${name}" \\(expected `), name);
    });
    check('a setting with a wrong name is told, not passed over', async (_, t) => {
      assert.match((await settings(t, 'mistake-five', { inclde: ['src'] })).err, /inclde/);
    });
    check('a pack to disable that does not exist is told', async (_, t) => {
      const r = await settings(t, 'mistake-six', { disable: ['composee'] });
      assert.match(r.out + r.err, /composee/);
    });
    check('an include that matches nothing is told', async (_, t) => {
      assert.match((await settings(t, 'mistake-seven', { include: ['nowhere'] }, 'scan')).out, /include "nowhere" matches nothing/);
    });
    check('more files than maxFiles is refused with what to do', async (_, t) => {
      t.small('many', { 'a.ts': 'export {};', 'b.ts': 'export {};', 'lay.config.json': { maxFiles: 1 } });
      assert.match(ends(await t.lay(['scan', 'many']), 2).err, /This project has 2 source files, more than the 1 lay reads at once\. .*"include" or "exclude".*"maxFiles"/);
    });
    check('ignorePackages takes a package out of the problems, and says how many', async (_, t) => {
      const files = { 'package.json': { name: 'shop' }, 'a.ts': "import { x } from 'left-pad';\nexport const a = x;\n" };
      t.small('asks', files);
      const before = ends(await t.lay(['check', 'asks', '--json', '--fail-on', 'none']), 0).json();
      assert.ok(before.issues.some((i) => /left-pad/.test(i.message)), JSON.stringify(before.issues));
      t.small('asks-not', { ...files, 'lay.config.json': { ignorePackages: ['left-*'] } });
      const after = ends(await t.lay(['check', 'asks-not', '--json', '--fail-on', 'none']), 0).json();
      assert.ok(!after.issues.some((i) => /left-pad/.test(i.message)));
      assert.match(ends(await t.lay(['scan', 'asks-not']), 0).out, /1 issue.*(left out|ignorePackages)|ignorePackages.*1/);
    });
  });
}
