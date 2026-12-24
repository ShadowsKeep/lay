import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { themeNotice } from '../desktop/scripts/notices.mjs';
import { VERSION } from '../src/version.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const json = (file: string): any => JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'));
const pkg = json('package.json');

describe('the package that goes to npm', () => {
  it('can be published, under the name the plugin and the guides use', () => {
    expect(pkg.name).toBe('@shadowskeep/lay');
    expect(pkg.private).toBeUndefined();
    expect(pkg.publishConfig).toEqual({ access: 'public' });
    expect(pkg.mcpName).toBe('io.github.ShadowsKeep/lay');
    expect(pkg.version).toBe(VERSION);
    expect(pkg.bin).toEqual({ lay: 'dist/cli.js' });
  });

  it('is built from nothing before it is published', () => {
    expect(pkg.scripts.prepublishOnly).toContain("rmSync('dist'");
    expect(pkg.scripts.prepublishOnly).toContain('npm run build');
    expect(pkg.scripts.prepublishOnly).toContain('npm test');
  });

  it('has the same name in the lock file', () => {
    const lock = json('package-lock.json');
    expect(lock.name).toBe(pkg.name);
    expect(lock.packages[''].name).toBe(pkg.name);
  });

  // CI builds before it tests; without a build there is nothing to list
  it.runIf(existsSync(path.join(ROOT, 'dist', 'cli.js')))('holds what lay runs on, and nothing else of the repository', () => {
    const [packed] = JSON.parse(execSync('npm pack --dry-run --json --ignore-scripts', { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
    const files: string[] = packed.files.map((f: { path: string }) => f.path);
    expect(files).toEqual(expect.arrayContaining(['dist/cli.js', 'packages/lay-map/runtime/register.cjs', 'LICENSE', 'README.md', 'package.json']));
    for (const folder of ['dist/', 'grammars/', 'library/']) expect(files.some((f) => f.startsWith(folder))).toBe(true);
    const others = files.filter((f) => !/^(dist|grammars|library|packages\/lay-map\/runtime)\/|^(LICENSE|README\.md|package\.json)$/.test(f));
    expect(others).toEqual([]);
    if (existsSync(path.join(ROOT, 'dist', 'ui', 'index.html'))) expect(files).toContain('dist/ui/THIRD-PARTY-NOTICES.txt');
  }, 60_000);

  // the UI is bundled, so the licences of what went into it have to travel with it
  it.runIf(existsSync(path.join(ROOT, 'dist', 'ui', 'index.html')))('says whose code is inside the UI bundle', () => {
    const notices = readFileSync(path.join(ROOT, 'dist', 'ui', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    expect(notices).toMatch(/^preact \d/m);
    expect(notices).toContain('Permission is hereby granted');
    expect(notices.split('Visual Studio Code - Open Source')).toHaveLength(2);
  });

  it('names where its colours come from', () => {
    const notice = themeNotice(ROOT);
    expect(notice).toContain('Visual Studio Code');
    expect(notice).toContain('MIT License');
    expect(notice).toContain('Copyright (c) 2015 - present Microsoft Corporation');
  });

  // elkjs is EPL-2.0. A copy inside lay puts that licence on lay; a dependency keeps it on elkjs.
  it('asks npm for elkjs', () => {
    expect(pkg.dependencies.elkjs).toBe('0.12.2');
    expect(pkg.devDependencies.elkjs).toBeUndefined();
  });

  it.runIf(existsSync(path.join(ROOT, 'dist', 'ui', 'index.html')))('ships no copy of elkjs', () => {
    const ui = path.join(ROOT, 'dist', 'ui');
    const bundled = readdirSync(ui, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.map'))
      .flatMap((file) => JSON.parse(readFileSync(path.join(ui, file), 'utf8')).sources as string[]);
    expect(bundled.length).toBeGreaterThan(0);
    expect(bundled.filter((source) => source.includes('node_modules/elkjs'))).toEqual([]);
    const notices = readFileSync(path.join(ui, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    expect(notices).not.toMatch(/^elkjs \d/m);
    expect(notices).not.toContain('Eclipse Public License');
  });

  // the desktop app carries node_modules whole, so it has to be told about each runtime package
  it('is carried into the desktop app with its other runtime packages', () => {
    const stage = readFileSync(path.join(ROOT, 'desktop', 'scripts', 'stage.mjs'), 'utf8');
    for (const name of Object.keys(pkg.dependencies)) expect(stage).toContain(`'node_modules/${name}'`);
  });
});

// npm trusts this file by its name, so a rename or a missing permission only shows up at publish time
describe('publishing from CI', () => {
  const workflow = () => readFileSync(path.join(ROOT, '.github/workflows/npm.yml'), 'utf8').replace(/\r\n/g, '\n');

  it('publishes on a version tag, and only then', () => {
    expect(workflow()).toContain("on:\n  push:\n    tags: ['v*']\n");
    expect(workflow()).not.toMatch(/branches:|pull_request|workflow_dispatch/);
    expect(workflow()).toContain('npm publish');
  });

  it('signs in as the repository, with no token', () => {
    expect(workflow()).toContain('id-token: write');
    expect(workflow()).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|_authToken|secrets\./);
  });

  it('stops when the tag is not the version', () => {
    expect(workflow()).toContain('$GITHUB_REF_NAME');
  });
});
