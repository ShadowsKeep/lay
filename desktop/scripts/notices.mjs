// Writes THIRD-PARTY-NOTICES.txt for the software the installer carries, and puts lay's LICENSE beside it.
// It only reads the disk: node_modules, the source maps of the UI bundle and the crates cargo has already
// fetched. It never goes to the network.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LICENCE_NAME = /^((un)?licen[cs]e|copying|copyright|notice|third.?party)/i;
const NOT_TEXT = /\.(spdx|rs|[cm]?js|ts|json|toml)$/i;

// Vite and Rolldown write small helpers of their own into the UI bundle, which no source map lists
const BUILD_HELPERS = ['vite', 'rolldown'];
const HELPERS_NOTE = 'Only its small helper code inside the UI bundle is in the app.';

const NPM_NOTES = {
  elkjs: [
    'lay distributes elkjs under the Eclipse Public License 2.0, unmodified.',
    'Its source code is at https://github.com/kieler/elkjs',
    'It is generated from the Eclipse Layout Kernel, whose source is at https://github.com/eclipse/elk',
  ],
  vite: [HELPERS_NOTE],
  rolldown: [HELPERS_NOTE],
};

// The webview2-com-sys crate links this into the Windows app and brings no licence file for it.
// Text: the licence file of the Microsoft.Web.WebView2 1.0.3650.58 package, the SDK that crate names.
const WEBVIEW2_LOADER = `This crate links Microsoft's WebView2 loader into the app. The loader's licence:

Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * The name of Microsoft Corporation, or the names of its contributors
may not be used to endorse or promote products derived from this
software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

// The licence file of a repository whose crates are published without it
const REPOSITORY_TEXTS = {
  'https://github.com/wravery/webview2-rs': [
    {
      name: 'LICENSE',
      text: `MIT License

Copyright (c) 2021 Bill Avery

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
    },
  ],
  'https://github.com/madsmtm/objc2': [
    {
      name: 'LICENSE-MIT.txt',
      text: `Copyright 2026 Mads Marquart

Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.`,
    },
  ],
  'https://github.com/OpenByteDev/dlopen2': [
    {
      name: 'LICENSE',
      text: `MIT License

Copyright (c) 2017 Szymon Wieloch
Copyright (C) 2019 Ahmed Masud <ahmed.masud@saf.ai>
Copyright (C) 2022 OpenByte <development.openbyte@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
    },
  ],
};

const readText = (file) => readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n').trimEnd();

/** The licence and notice files of a package folder. */
function licenceFiles(dir) {
  return readdirSync(dir)
    .filter((name) => LICENCE_NAME.test(name) && !NOT_TEXT.test(name))
    .sort()
    .map((name) => path.join(dir, name))
    .flatMap((file) => (statSync(file).isDirectory() ? readdirSync(file).sort().map((name) => path.join(file, name)) : [file]));
}

const asTexts = (files) => files.map((file) => ({ name: path.basename(file), text: readText(file) }));

/** Every package folder under a node_modules folder, nested ones too. */
function packagesIn(modules) {
  if (!existsSync(modules)) return [];
  return readdirSync(modules)
    .filter((name) => !name.startsWith('.'))
    .flatMap((name) => (name.startsWith('@') ? readdirSync(path.join(modules, name)).map((inner) => path.join(name, inner)) : [name]))
    .map((name) => path.join(modules, name))
    .flatMap((dir) => [dir, ...packagesIn(path.join(dir, 'node_modules'))]);
}

/** The packages whose code Vite put into the UI, read from the bundle's source maps. */
function bundledPackages(ui) {
  const dirs = new Set();
  for (const name of readdirSync(ui, { recursive: true }).filter((file) => file.endsWith('.map'))) {
    const map = path.join(ui, name);
    const { sources, sourceRoot = '' } = JSON.parse(readFileSync(map, 'utf8'));
    for (const source of sources) {
      const parts = path.resolve(path.dirname(map), sourceRoot, source.split('?')[0]).split(path.sep);
      const at = parts.lastIndexOf('node_modules');
      if (at !== -1) dirs.add(parts.slice(0, at + (parts[at + 1].startsWith('@') ? 3 : 2)).join(path.sep));
    }
  }
  if (!dirs.size) throw new Error(`The source maps in ${ui} name no packages, so what the UI bundles is unknown.`);
  return [...dirs];
}

function npmEntry(dir) {
  const { name, version, license, licenses } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const declared = typeof license === 'string' ? license : (license?.type ?? licenses?.map((one) => one.type).join(' OR '));
  let texts = asTexts(licenceFiles(dir));
  // The rest of Vite's licence file is for code inside Vite itself, which the app does not carry
  if (name === 'vite') texts = texts.map((one) => ({ ...one, text: one.text.split('# Licenses of bundled dependencies')[0].trimEnd() }));
  return {
    name,
    version,
    licence: declared === 'UNLICENSED' ? undefined : declared,
    source: `https://www.npmjs.com/package/${name}/v/${version}`,
    notes: NPM_NOTES[name] ?? [],
    texts,
  };
}

/** The grammar files in grammars/: copied out of npm packages, so no node_modules folder lists them. */
function grammarEntries(dir) {
  const list = JSON.parse(readFileSync(path.join(dir, 'grammars.json'), 'utf8'));
  return Object.entries(list).map(([language, { package: name, version, license }]) => ({
    name,
    version,
    licence: license,
    source: `https://www.npmjs.com/package/${name}/v/${version}`,
    notes: [`Only its grammar file, grammars/${language}.wasm, is in the app.`],
    texts: [{ name: `${language}.LICENSE`, text: readFileSync(path.join(dir, `${language}.LICENSE`), 'utf8').replace(/\r\n/g, '\n').trimEnd() }],
  }));
}

function tool(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const hint = error.stderr ? '\nIf crates are missing, run "cargo fetch --locked --manifest-path src-tauri/Cargo.toml" in desktop/ first.' : '';
    throw new Error(`"${command} ${args[0]}" failed: ${error.stderr || error.message}${hint}`);
  }
}

/** The crates compiled into the app for one target: no build tools and no proc macros. */
function linkedCrates(manifest, target) {
  const cargo = process.env.CARGO ?? 'cargo';
  const common = ['--manifest-path', manifest, '--offline', '--locked'];
  // cargo tree knows which features the app itself turns on; cargo metadata mixes in those of the build scripts
  const tree = tool(cargo, ['tree', ...common, '--target', target, '--edges', 'normal,no-proc-macro', '--prefix', 'none', '--format', '{p}']);
  const { packages, resolve } = JSON.parse(tool(cargo, ['metadata', ...common, '--format-version', '1', '--filter-platform', target]));
  const known = new Map(packages.map((one) => [`${one.name} v${one.version}`, one]));
  const linked = new Set(tree.split('\n').filter(Boolean).map((line) => line.split(' ', 2).join(' ')));
  return [...linked]
    .map((key) => {
      const found = known.get(key);
      if (!found) throw new Error(`cargo metadata does not know the crate "${key}".`);
      return found;
    })
    .filter((one) => one.id !== resolve.root);
}

function crateEntry(crate, target) {
  const dir = path.dirname(crate.manifest_path);
  const files = new Set(licenceFiles(dir));
  if (crate.license_file) files.add(path.resolve(dir, crate.license_file));
  return {
    name: crate.name,
    version: crate.version,
    licence: crate.license,
    source: crate.source?.startsWith('registry+') ? `https://crates.io/crates/${crate.name}/${crate.version}` : crate.repository,
    repository: crate.repository,
    notes: crate.name === 'webview2-com-sys' && target.endsWith('windows-msvc') ? [WEBVIEW2_LOADER] : [],
    texts: asTexts([...files].filter((file) => existsSync(file))),
  };
}

/**
 * Some crates are published without their licence file. Each takes that of its repository: the one kept above,
 * or that of a sibling under the same licence. Failing both, one that offers Apache-2.0 takes its standard text.
 */
function addMissingTexts(crates, apache) {
  for (const one of crates) {
    if (one.texts.length || !one.repository) continue;
    const sibling = crates.find((other) => other.repository === one.repository && other.licence === one.licence && other.texts.length);
    one.texts = REPOSITORY_TEXTS[one.repository] ?? sibling?.texts ?? [];
  }
  for (const one of crates) if (!one.texts.length && one.licence?.includes('Apache-2.0')) one.texts = apache;
}

function rustEntries(manifest) {
  const rustc = tool(process.env.RUSTC ?? 'rustc', ['-vV']);
  const host = /^host: (.+)$/m.exec(rustc)[1];
  // A Mac build is universal, so both kinds of Mac are in it
  const targets = host.endsWith('apple-darwin') ? ['aarch64-apple-darwin', 'x86_64-apple-darwin'] : [host];
  const crates = new Map();
  for (const target of targets) {
    for (const crate of linkedCrates(manifest, target)) crates.set(crate.id, crateEntry(crate, target));
  }
  // the toolchain brings the standard licence texts; the standard library has no file of its own
  const sysroot = tool(process.env.RUSTC ?? 'rustc', ['--print', 'sysroot']).trim();
  const apache = asTexts([path.join(sysroot, 'share', 'doc', 'rust', 'licenses', 'Apache-2.0.txt')].filter((file) => existsSync(file)));
  const standard = {
    name: 'Rust standard library',
    version: /^release: (.+)$/m.exec(rustc)[1],
    licence: 'MIT OR Apache-2.0',
    source: 'https://github.com/rust-lang/rust',
    notes: [],
    texts: apache,
  };
  addMissingTexts([...crates.values()], apache);
  return [standard, ...crates.values()];
}

const byName = (a, b) => `${a.name} ${a.version}`.localeCompare(`${b.name} ${b.version}`, 'en');

function render({ name, version, licence, source, notes, texts }) {
  const body = texts.length
    ? texts.flatMap((one) => ['', `--- ${one.name} ---`, '', one.text])
    : ['', 'No licence file comes with this package.'];
  return ['='.repeat(78), `${name} ${version}`, `Licence: ${licence ?? 'see the text below'}`, `Source: ${source}`, ...notes, ...body, ''].join('\n');
}

/** The notice of what tokens.json is taken from: colours, so no source map and no package names them. */
export function themeNotice(lay) {
  return ['='.repeat(78), readText(path.join(lay, 'ui', 'theme', 'NOTICE-vscode.txt')), ''].join('\n');
}

/** Writes dist/ui/THIRD-PARTY-NOTICES.txt for the code Vite bundled into the UI of the built lay folder. */
export function writeUiNotices(lay) {
  const ui = path.join(lay, 'dist', 'ui');
  const dirs = new Set([...bundledPackages(ui), ...BUILD_HELPERS.map((name) => path.join(lay, 'node_modules', name))]);
  const npm = [...dirs].map(npmEntry).sort(byName);
  const head = 'THIRD-PARTY NOTICES\n\nThe files in this folder carry the software below, each under its own licence.\n';
  writeFileSync(path.join(ui, 'THIRD-PARTY-NOTICES.txt'), [head, ...npm.map(render), themeNotice(lay)].join('\n'));
  return npm.length;
}

/**
 * `lay` is the built lay folder, `out` the staged copy of it and `manifest` the app's Cargo.toml.
 * Throws when something that ships names no licence and brings no licence text.
 */
export function writeNotices({ lay, out, manifest }) {
  const dirs = new Set([
    ...packagesIn(path.join(out, 'node_modules')),
    ...bundledPackages(path.join(lay, 'dist', 'ui')),
    ...BUILD_HELPERS.map((name) => path.join(lay, 'node_modules', name)),
  ]);
  // A package can be both copied whole and bundled: list it once
  const listed = [...[...dirs].map(npmEntry), ...grammarEntries(path.join(out, 'grammars'))];
  const npm = [...new Map(listed.map((one) => [`${one.name}@${one.version}`, one])).values()].sort(byName);
  const rust = rustEntries(manifest).sort(byName);

  const bare = [...npm, ...rust].filter((one) => !one.licence && !one.texts.some((text) => /licen[cs]e|copying/i.test(text.name)));
  if (bare.length) throw new Error(`No licence information for: ${bare.map((one) => `${one.name} ${one.version}`).join(', ')}`);

  const head = [
    'THIRD-PARTY NOTICES',
    '',
    'lay is under the MIT licence: see LICENSE beside this file. The app also carries the software below,',
    'each under its own licence. Node.js is not part of the app.',
    '',
  ].join('\n');
  const section = (title, entries) => [`\n## ${title} (${entries.length})\n`, ...entries.map(render)].join('\n');
  writeFileSync(path.join(out, 'THIRD-PARTY-NOTICES.txt'), [head + section('npm packages', npm) + section('Rust', rust), '\n## Colours\n', themeNotice(lay)].join('\n'));
  copyFileSync(path.join(lay, 'LICENSE'), path.join(out, 'LICENSE'));
  const without = [...npm, ...rust].filter((one) => !one.texts.length).map((one) => `${one.name} ${one.version}`);
  return { npm: npm.length, rust: rust.length, without };
}
