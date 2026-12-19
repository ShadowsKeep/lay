import { afterAll, describe, expect, it } from 'vitest';
import { isPhoneApp, readEasProfiles, readExpoConfig } from '../src/system/runtime/expo-config.js';
import { makeProject, probe, removeProjects } from './helpers/project.js';

afterAll(removeProjects);

const written = (value: string) => ({ kind: 'written', value });
const read = (files: Record<string, string>) => probe(makeProject(files), (ctx) => readExpoConfig(ctx, ''));

const APP_JSON = JSON.stringify({
  expo: {
    name: 'Old',
    scheme: 'tidelog',
    slug: 'tide',
    ios: { bundleIdentifier: 'example.tidelog', associatedDomains: ['applinks:tidelog.example'] },
    android: { package: 'example.tidelog', intentFilters: [{ data: [{ scheme: 'https', host: 'tidelog.example', pathPrefix: '/tides' }] }] },
    extra: { router: { root: 'src/screens' } },
  },
});

describe('readExpoConfig', () => {
  it('reads app.json', async () => {
    const config = await read({ 'app.json': APP_JSON });
    expect(config.files).toEqual(['app.json']);
    expect(config.name).toEqual(written('Old'));
    expect(config.schemes).toEqual([written('tidelog')]);
    expect(config.bundleIdentifier).toEqual(written('example.tidelog'));
    expect(config.androidPackage).toEqual(written('example.tidelog'));
    expect(config.associatedDomains).toEqual([written('applinks:tidelog.example')]);
    expect(config.intentHosts).toEqual([{ host: 'tidelog.example', pathPrefix: '/tides' }]);
    expect(config.router).toEqual({ root: written('src/screens'), redirects: [], unreadable: false });
  });

  it('lets the code file win and keeps what it spreads', async () => {
    const config = await read({
      'app.json': APP_JSON,
      'app.config.ts': `export default ({ config }) => ({ ...config, name: 'Tide Log', extra: { apiUrl: process.env.API_URL ?? 'https://api.tidelog.example/api' } });`,
    });
    expect(config.files).toEqual(['app.json', 'app.config.ts']);
    expect(config.name).toEqual(written('Tide Log'));
    expect(config.schemes).toEqual([written('tidelog')]);
    expect(config.extra.apiUrl).toEqual({ kind: 'env', name: 'API_URL', fallback: 'https://api.tidelog.example/api' });
  });

  it('drops static values the code file does not spread', async () => {
    const config = await read({ 'app.json': APP_JSON, 'app.config.js': `module.exports = () => ({ name: 'Tide Log' });` });
    expect(config.name).toEqual(written('Tide Log'));
    expect(config.schemes).toEqual([]);
    expect(config.bundleIdentifier).toBeUndefined();
    expect(config.router.root).toBeUndefined();
  });

  it('marks values after an unknown spread as unknown', async () => {
    const config = await read({
      'app.json': APP_JSON,
      'app.config.ts': `import { extras } from './extras';\nconst scheme = 'tidelog-dev';\nexport default ({ config }) => ({ ...config, scheme, ...extras, slug: 'tide-log' });`,
    });
    expect(config.schemes).toEqual([{ kind: 'unknown' }]);
    expect(config.name).toEqual({ kind: 'unknown' });
    expect(config.slug).toEqual(written('tide-log'));
  });

  it('reads redirects and rewrites of the expo-router plugin', async () => {
    const config = await read({
      'app.config.ts': `const redirects = [{ source: '/old-tides', destination: '/tides' }];
const config = { name: 'Tide Log', plugins: [['expo-router', { root: 'src/screens', redirects, rewrites: [{ source: '/t', destination: '/tides' }] }]] };
export default config;`,
    });
    expect(config.router).toEqual({
      root: written('src/screens'),
      redirects: [
        { source: written('/old-tides'), destination: written('/tides') },
        { source: written('/t'), destination: written('/tides') },
      ],
      unreadable: false,
    });
  });

  it('says when redirects are computed', async () => {
    const config = await read({ 'app.config.ts': `export default { plugins: [['expo-router', { redirects: buildRedirects() }]] };` });
    expect(config.router.unreadable).toBe(true);
  });

  it('keeps the name and router root of app.json when the code file cannot be read', async () => {
    const config = await read({ 'app.json': APP_JSON, 'app.config.js': `module.exports = withTide(require('./app.json'));` });
    expect(config.name).toEqual(written('Old'));
    expect(config.router.root).toEqual(written('src/screens'));
    expect(config.router.unreadable).toBe(true);
    expect(config.schemes).toEqual([]);
  });
});

describe('readEasProfiles', () => {
  it('merges extends and keeps public variables only', async () => {
    const root = makeProject({
      'eas.json': JSON.stringify({
        build: {
          base: { env: { EXPO_PUBLIC_API_URL: 'https://api.tidelog.example/api', SECRET: 'x' } },
          production: { extends: 'base', channel: 'main', environment: 'production' },
        },
      }),
    });
    const profiles = await probe(root, (ctx) => readEasProfiles(ctx, ''));
    expect(profiles.find((p) => p.name === 'production')).toEqual({
      name: 'production',
      file: 'eas.json',
      channel: 'main',
      environment: 'production',
      env: { EXPO_PUBLIC_API_URL: 'https://api.tidelog.example/api' },
    });
    expect(JSON.stringify(profiles)).not.toContain('SECRET');
  });
});

describe('isPhoneApp', () => {
  const pkg = (json: Record<string, unknown>) => ({ dir: '', json, deps: [] });

  it('counts expo and react-native as dependencies', () => {
    expect(isPhoneApp(pkg({ dependencies: { expo: '54' } }))).toBe(true);
    expect(isPhoneApp(pkg({ devDependencies: { 'react-native': '0.81' } }))).toBe(true);
  });

  it('does not count a peer dependency, a web app or no package', () => {
    expect(isPhoneApp(pkg({ peerDependencies: { expo: '54' } }))).toBe(false);
    expect(isPhoneApp(pkg({ dependencies: { expo: '54', next: '15' } }))).toBe(false);
    expect(isPhoneApp(undefined)).toBe(false);
  });
});
