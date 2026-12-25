/** Lockfiles with packages that do not exist, and what the made-up services know about them. */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PACKAGES = {
  'demo-router': '2.1.0',
  'demo-markdown': '4.0.2',
  '@demo/session': '1.8.0',
  'demo-dates': '3.3.1',
  'demo-build': '7.0.0',
  'demo-colors': '1.2.0',
  'demo-query': '5.4.0',
};
const DEV = ['demo-build'];

export const WORLD = {
  records: {
    'GHSA-demo-0001-aaaa': { name: 'demo-router', title: 'A crafted path reaches files outside the public folder', severity: 'HIGH', fixed: '2.1.4', aliases: ['CVE-2026-10001'] },
    'GHSA-demo-0002-aaaa': { name: 'demo-router', title: 'A long address keeps the router busy', severity: 'MODERATE', fixed: '2.1.6', aliases: ['CVE-2026-10002'] },
    'GHSA-demo-0003-aaaa': { name: 'demo-markdown', title: 'Script in a link title runs in the page', severity: 'MODERATE', fixed: '5.0.0', aliases: ['CVE-2026-10003'] },
    'GHSA-demo-0004-aaaa': { name: '@demo/session', title: 'A session can be taken over with an old cookie', severity: 'CRITICAL', fixed: '1.8.3', aliases: ['CVE-2026-10004'] },
    'GHSA-demo-0005-aaaa': { name: 'demo-dates', title: 'A date with a long zone takes minutes to read' },
    'GHSA-demo-0006-aaaa': { name: 'demo-build', title: 'The preview server answers other websites', severity: 'LOW', fixed: '7.0.5', aliases: ['CVE-2026-10006'] },
  },
  exploited: ['CVE-2026-10004'],
};

/** `packages`: names with their versions; undefined takes one out. */
export function lock(project, packages = {}) {
  const now = Object.entries({ ...PACKAGES, ...packages }).filter(([, version]) => version);
  const own = (dev) => Object.fromEntries(now.filter(([name]) => DEV.includes(name) === dev).map(([name, version]) => [name, `^${version}`]));
  const root = { name: 'shop', version: '1.0.0', dependencies: { ...own(false), 'demo-forms': 'github:example/demo-forms' }, devDependencies: own(true) };
  const entry = ([name, version]) => [`node_modules/${name}`, { version, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`, ...(DEV.includes(name) && { dev: true }) }];
  mkdirSync(project, { recursive: true });
  writeFileSync(path.join(project, 'package.json'), `${JSON.stringify(root, null, 2)}\n`);
  writeFileSync(
    path.join(project, 'package-lock.json'),
    `${JSON.stringify({ name: 'shop', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': root, ...Object.fromEntries(now.map(entry)), 'node_modules/demo-forms': { version: '0.3.0', resolved: 'git+ssh://git@github.com/example/demo-forms.git#0123456789012345678901234567890123456789' } } }, null, 2)}\n`,
  );
}
