/** The Expo library pack, as it ships: the built library/expo.mjs run on a made-up app. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSystem } from '../src/system/runtime/run.js';
import { lightModel } from '../src/system/testing.js';
import type { LayPack, SystemModel } from '../src/system/types.js';
import { makeProject, removeProjects, serverStub, sites } from './helpers/project.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUILT = path.join(ROOT, 'library', 'expo.mjs');

async function scan(files: Record<string, string>): Promise<SystemModel> {
  const pack = ((await import(pathToFileURL(BUILT).href)) as { default: LayPack }).default;
  const root = makeProject(files);
  return runSystem({ root, model: await lightModel(root), localPacks: false, extraPacks: [pack, serverStub(['GET /terms'])] });
}

const screen = (body: string, imports = '') => `${imports}export default function Screen() {\n  ${body}\n  return null;\n}\n`;

const APP: Record<string, string> = {
  'lay.config.json': JSON.stringify({ packOptions: { expo: { apiEnv: ['EXPO_PUBLIC_WEB_URL'] } } }),
  'mobile/package.json': JSON.stringify({ name: 'tide-mobile', dependencies: { expo: '54', 'expo-router': '6', 'expo-notifications': '1' } }),
  'mobile/app.json': JSON.stringify({
    expo: {
      name: 'Tide Log',
      scheme: 'tidelog',
      ios: { bundleIdentifier: 'example.tidelog', associatedDomains: ['applinks:tidelog.example'] },
      android: { package: 'example.tidelog.android' },
    },
  }),
  'mobile/eas.json': JSON.stringify({
    build: { production: { channel: 'main', environment: 'production', env: { EXPO_PUBLIC_API_URL: 'https://api.tidelog.example/api', EXPO_PUBLIC_KEY: 'not-shown' } } },
  }),
  'mobile/app/_layout.tsx': 'export default function Layout() {\n  return null;\n}\n',
  'mobile/app/orders/[id].tsx': screen(''),
  'mobile/app/help.tsx': screen(
    'const open = () => WebBrowser.openBrowserAsync(`${process.env.EXPO_PUBLIC_WEB_URL}/terms`);\n  const map = () => Linking.openURL(\'https://maps.example.test/tides\');\n  const own = () => Linking.openURL(`${process.env.EXPO_PUBLIC_OTHER_URL}/terms`);',
    "import * as WebBrowser from 'expo-web-browser';\nimport { Linking } from 'react-native';\n",
  ),
  'mobile/app/docs.tsx': "import { WebView } from 'react-native-webview';\nexport default function Docs() {\n  return <WebView source={{ uri: 'https://docs.example.test/tides' }} />;\n}\n",
  'mobile/src/push.ts': "import * as Notifications from 'expo-notifications';\nexport const register = () => Notifications.getExpoPushTokenAsync();\n",
  'mobile/src/auth.ts': "import { useAutoDiscovery } from 'expo-auth-session';\nexport const useSignIn = () => useAutoDiscovery('https://accounts.example.test');\n",
  'server/composer.json': '{"require":{"laravel/framework":"^12"},"autoload":{"psr-4":{"App\\\\":"app/"}}}',
  'server/config/app.php': "<?php\nreturn ['scheme' => env('APP_SCHEME', 'tidelog')];\n",
  'server/app/Mail/OrderReady.php': '<?php\nnamespace App\\Mail;\n\nclass OrderReady\n{\n    public function link(string $id): string\n    {\n        return "tidelog://orders/{$id}";\n    }\n}\n',
  'server/app/Support/Links.php': "<?php\nnamespace App\\Support;\n\nclass Links\n{\n    public function orders(): string\n    {\n        return config('app.mobile_scheme', 'tidelog') . '://orders';\n    }\n}\n",
  'server/app/Support/Handoff.php': "<?php\nnamespace App\\Support;\n\nclass Handoff\n{\n    public static function url($name): string\n    {\n        return (is_string($name) && $name !== '' ? $name : 'tidelog') . '://orders/7';\n    }\n}\n",
  'server/public/.well-known/apple-app-site-association': JSON.stringify({ applinks: { details: [{ appIDs: ['TEAM123456.example.tidelog'], components: [{ '/': '/orders/*' }] }] } }),
  'server/public/.well-known/assetlinks.json': JSON.stringify([{ target: { namespace: 'android_app', package_name: 'example.tidelog.android' } }]),
  'other/apple-app-site-association': JSON.stringify({ applinks: { details: [{ appID: 'TEAM123456.example.other', paths: ['*'] }] } }),
};

let system: SystemModel;
beforeAll(async () => {
  system = await scan(APP);
}, 120_000);
afterAll(removeProjects);

const app = () => system.nodes.find((n) => n.id === 'expo-router:system:mobile')!;

describe('the expo pack', () => {
  it('puts the settings and build profiles on the app', () => {
    expect(app().attrs).toMatchObject({
      appName: 'Tide Log',
      scheme: 'tidelog',
      bundleId: 'example.tidelog',
      androidPackage: 'example.tidelog.android',
      linkDomains: 'tidelog.example',
      buildProfiles: ['production: channel main, environment production, api.tidelog.example'],
    });
    expect(JSON.stringify(system)).not.toContain('not-shown');
  });

  it('shows push and third-party sign-in as services', () => {
    const uses = sites(system, 'uses');
    expect(uses).toContain('mobile/src/push.ts -> Expo Push');
    expect(uses).toContain('mobile/src/auth.ts -> accounts.example.test');
  });

  it('links the web pages a screen opens', () => {
    const http = sites(system);
    expect(http).toContain('mobile/app/help.tsx -> GET /terms');
    expect(http).toContain('mobile/app/help.tsx -> maps.example.test');
    expect(http).toContain('mobile/app/docs.tsx -> docs.example.test');
    // a variable nobody listed or bound is not taken to be this project's site
    expect(system.links.filter((l) => l.kind === 'http' && l.attrs?.path === '/terms')).toHaveLength(1);
  });

  it('links the back end to the screens it sends people to', () => {
    const navigates = sites(system, 'navigates');
    expect(navigates).toContain('server/app/Mail/OrderReady.php -> /orders/[id]');
    // no screen at /orders: the link stops at the app
    expect(navigates).toContain('server/app/Support/Links.php -> Expo app Tide Log');
    // the scheme as a written fallback
    expect(navigates).toContain('server/app/Support/Handoff.php -> /orders/[id]');
  });

  it('links the universal and app link files that name this app', () => {
    const navigates = sites(system, 'navigates');
    expect(navigates).toContain('server/public/.well-known/apple-app-site-association -> Expo app Tide Log');
    expect(navigates).toContain('server/public/.well-known/assetlinks.json -> Expo app Tide Log');
    expect(navigates.join()).not.toContain('other/apple-app-site-association');
  });

  it('takes a shared package that only builds against expo for no app', async () => {
    const mono = await scan({
      'package.json': '{"name":"tide","workspaces":["apps/*","packages/*"]}',
      'apps/phone/package.json': '{"name":"phone","dependencies":{"expo":"54"}}',
      'packages/ui/package.json': '{"name":"ui","devDependencies":{"expo":"54"},"peerDependencies":{"expo":"*"}}',
      'packages/ui/index.ts': 'export const a = 1;\n',
    });
    expect(mono.nodes.filter((n) => n.name.startsWith('Expo app')).map((n) => n.name)).toEqual(['Expo app phone']);
  });

  it('is left out of a project without expo, and raises no warnings', async () => {
    const none = await scan({ 'package.json': '{"name":"tide-web"}', 'a.ts': 'export const a = 1;\n' });
    expect(none.packs.find((p) => p.name === 'expo')!.applied).toBe(false);
    expect(system.issues.filter((i) => i.pack === 'expo')).toEqual([]);
  });

  it('is what its source builds to', async () => {
    const { buildPack } = (await import(pathToFileURL(path.join(ROOT, 'scripts', 'build-library.mjs')).href)) as { buildPack(name: string): Promise<string> };
    const built = fs.readFileSync(BUILT, 'utf8').replace(/\r\n/g, '\n');
    expect(await buildPack('expo')).toBe(built);
    expect(built.length).toBeLessThan(400_000);
    expect(built).not.toMatch(/from ['"]typescript['"]/);
  });
});
