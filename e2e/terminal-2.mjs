/** The command line, second part: check and diff. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { CHAIN, chain, ends, place, saveWithGit, scanned } from './terminal.mjs';

export const title = 'The command line: check and diff';
export const start = place;

/** The example project in Git, with one broken import that was not there before. */
const changed = (t) => t.once('changed', () => {
  const project = t.demo('changed');
  saveWithGit(project);
  t.put('changed/website/src/later.ts', "import { gone } from './nowhere';\nexport const later = gone;\n");
  return project;
});

export default function ({ group, check }) {
  group('lay check', () => {
    check('prints one line for each problem as file:line:col, and a last line that says ok', async (_, t) => {
      await scanned(t);
      const { out } = ends(await t.lay(['check', 'demo']), 0);
      assert.match(out, /^website\/src\/checkout\.ts:1:1 {2}info {2}unused-export {2}Exported function 'pay' is never used$/m);
      assert.match(out.trim().split('\n').at(-1), /^14 issues: 0 error · 0 warn · 14 info · in 7 files .* · ok: nothing at\/above error$/);
    });
    check('a broken import ends with 1', async (_, t) => {
      await chain(t);
      const { out } = ends(await t.lay(['check', 'chain', '--severity', 'error']), 1);
      assert.match(out, /^src\/broken\.ts:1:\d+ {2}error {2}unresolved-import {2}Cannot find module '\.\/nowhere'$/m);
      assert.doesNotMatch(out, /orphan-file/);
      assert.match(out, /FAIL: 1 at\/above error/);
    });
    check('--fail-on none, warn and info decide the exit code', async (_, t) => {
      await scanned(t);
      ends(await t.lay(['check', 'demo', '--fail-on', 'warn']), 0);
      ends(await t.lay(['check', 'demo', '--fail-on', 'info']), 1);
      await chain(t);
      ends(await t.lay(['check', 'chain', '--fail-on', 'none']), 0);
    });
    check('--json and --format json print the same report', async (_, t) => {
      await chain(t);
      const report = ends(await t.lay(['check', 'chain', '--json']), 1).json();
      assert.deepEqual([report.rootName, report.failOn, report.counts.error, report.failing, report.issues.filter((i) => i.severity === 'error').length], ['chain', 'error', 1, 1, 1]);
      assert.deepEqual(ends(await t.lay(['check', 'chain', '--format', 'json']), 1).json().issues, report.issues);
    });
    check('--format md prints headings and lists', async (_, t) => {
      await chain(t);
      const { out } = ends(await t.lay(['check', 'chain', '--format', 'md']), 1);
      assert.match(out, /^# lay check: `chain`/);
      assert.match(out, /^- `src\/broken\.ts:1:\d+` \*\*error\*\* unresolved-import: Cannot find module '\.\/nowhere'$/m);
    });
    check('wrong values are named with the right ones, and end with 2', async (_, t) => {
      const said = async (...args) => ends(await t.lay(['check', '.', ...args]), 2).err;
      assert.match(await said('--severity', 'bad'), /--severity must be error, warn or info \(got "bad"\)/);
      assert.match(await said('--format', 'xml'), /--format must be text, md or json \(got "xml"\)/);
      assert.match(await said('--fail-on', 'bad'), /--fail-on must be error, warn, info or none \(got "bad"\)/);
      assert.match(await said('--since'), /--since needs a value/);
    });
    check('--since tells only what is new, and ends with 1 for a new error', async (_, t) => {
      changed(t);
      const { out } = ends(await t.lay(['check', 'changed', '--since', 'HEAD']), 1);
      assert.match(out, /^website\/src\/later\.ts:1:\d+ {2}error/m);
      assert.doesNotMatch(out, /checkout\.ts/);
      assert.match(out, /new since HEAD: 1 error/);
    });
    check('--since with nothing new ends with 0, with an unknown ref or without Git with 2', async (_, t) => {
      t.small('same', { 'a.ts': 'export const a = 1;\n' });
      saveWithGit(t.at('same'));
      assert.match(ends(await t.lay(['check', 'same', '--since', 'HEAD']), 0).out, /^no new issues since HEAD · 0 fixed/);
      assert.match(ends(await t.lay(['check', 'same', '--since', 'nosuch']), 2).err, /unknown git ref: nosuch/);
      t.small('no-git', { 'a.ts': 'export const a = 1;\n' });
      assert.match(ends(await t.lay(['check', 'no-git', '--since', 'HEAD']), 2).err, /not a git repository/);
    });
    check('the rules file forbids a link, by default as an error', async (_, t) => {
      t.small('ruled', { ...CHAIN, 'lay.rules.json': { rules: [{ name: 'a must not use b', from: 'src/a.ts', to: 'src/b.ts', kinds: ['imports'] }] } });
      const { out } = ends(await t.lay(['check', 'ruled', '--severity', 'error']), 1);
      assert.match(out, /^src\/a\.ts:1:\d+ {2}error {2}rule-violation {2}.*a must not use b/m);
      assert.match(out, / · rules · FAIL/);
    });
    check('a mistake in the rules file is told', async (_, t) => {
      t.small('rules-one', { 'a.ts': 'export const a = 1;\n', 'lay.rules.json': { rules: [{ name: 'half' }], extra: 1 } });
      const { out } = await t.lay(['check', 'rules-one']);
      assert.match(out, /unknown key "extra" \(ignored\)/);
      assert.match(out, /rules\[0\] \("half"\): "from" must be a non-empty string/);
    });
    check('a mistake in the rules file names the file once', async (_, t) => {
      t.small('rules-two', { 'a.ts': 'export const a = 1;\n', 'lay.rules.json': '{ "rules": [' });
      const { out } = await t.lay(['check', 'rules-two']);
      assert.match(out, /lay\.rules\.json: invalid JSON/);
      assert.doesNotMatch(out, /lay\.rules\.json: lay\.rules\.json/);
    });
    check('a rules file lay cannot read at all does not end as "ok"', async (_, t) => {
      t.small('rules-three', { 'a.ts': 'export const a = 1;\n', 'lay.rules.json': '{ "rules": [' });
      const r = await t.lay(['check', 'rules-three']);
      assert.doesNotMatch(r.out, /ok: nothing at\/above error/);
      assert.notEqual(r.code, 0);
    });
  });

  group('lay diff', () => {
    check('tells what is new, what broke and where', async (_, t) => {
      changed(t);
      const { out } = ends(await t.lay(['diff', 'HEAD', 'changed']), 0);
      assert.match(out, /^diff git:HEAD -> working tree/);
      assert.match(out, /^newly broken \(\d+\)\n {2}website\/src\/later\.ts:1:\d+ {2}error/m);
      assert.match(out, /\+ {2}variable {2}later/);
    });
    check('--format md and --json print the same changes', async (_, t) => {
      changed(t);
      assert.match(ends(await t.lay(['diff', 'HEAD', 'changed', '--format', 'md']), 0).out, /^# lay diff: `git:HEAD`[\s\S]*## Newly broken/);
      const diff = ends(await t.lay(['diff', 'HEAD', 'changed', '--json']), 0).json();
      assert.ok(diff.entities.added.some((e) => e.name === 'later'));
    });
    check('no ref, an unknown ref, a wrong format and a folder without Git are named', async (_, t) => {
      assert.match(ends(await t.lay(['diff']), 2).err, /usage: lay diff <git-ref> \[dir\]/);
      changed(t);
      assert.match(ends(await t.lay(['diff', 'nosuch', 'changed']), 2).err, /unknown git ref: nosuch/);
      assert.match(ends(await t.lay(['diff', 'HEAD', 'changed', '--format', 'xml']), 2).err, /--format must be text, md or json/);
      t.small('no-git-two', { 'a.ts': 'export const a = 1;\n' });
      assert.match(ends(await t.lay(['diff', 'HEAD', 'no-git-two']), 2).err, /not a git repository/);
    });
    check('GIT_DIR of the terminal is not used, and a temporary folder inside the project is refused', async (_, t) => {
      changed(t);
      const env = { GIT_DIR: t.at('somewhere-else.git'), GIT_WORK_TREE: t.at('somewhere-else') };
      ends(await t.lay(['diff', 'HEAD', 'changed'], { env }), 0);
      const inner = path.dirname(t.put('changed/tmp/note.txt', 'mine'));
      const r = await t.lay(['diff', 'HEAD', 'changed'], { env: { TEMP: inner, TMP: inner, TMPDIR: inner } });
      assert.notEqual(r.code, 0);
      assert.match(r.err, /TEMP|TMPDIR|temporary/);
    });
    check('without Git the answer is a sentence with the folder in it, not the raw text of git', async (_, t) => {
      t.small('no-git-three', { 'a.ts': 'export const a = 1;\n' });
      const { err } = await t.lay(['diff', 'HEAD', 'no-git-three']);
      assert.match(err, /no-git-three/);
      assert.doesNotMatch(err, /rev-parse|fatal:/);
    });
  });
}
