/**
 * Expo apps on lay's system map: what the app is called and how it is built, the push service it
 * registers with, the web pages it opens and who signs its users in. Screens come from "expo-router".
 */
import type ts from 'typescript';
import type { Evidence } from '../../src/model/types.js';
import { type ConfigValue, readEasProfiles, readExpoConfig } from '../../src/system/runtime/expo-config.js';
import { Sources, isGenerated, isTestFile } from '../../src/system/packs/http/sources.js';
import type { LayPack, PackContext, PackEmitter, PackageInfo } from '../../src/system/types.js';
import { refs } from './imports.js';
import { type Target, linkIntoApps } from './links.js';
import { type Opened, linkPages, openedPages } from './web.js';

const depends = (pkg: PackageInfo, name: string, fields = ['dependencies', 'devDependencies']): boolean =>
  fields.some((field) => {
    const deps = pkg.json[field];
    return !!deps && typeof deps === 'object' && name in deps;
  });

/** A shared package that only builds against expo is no app: an app ships with it, or has its config. */
const isApp = (ctx: PackContext, pkg: PackageInfo): boolean =>
  depends(pkg, 'expo') && (depends(pkg, 'expo', ['dependencies']) || readExpoConfig(ctx, pkg.dir).files.length > 0);

const written = (values: ReadonlyArray<ConfigValue | undefined>): string[] => [
  ...new Set(values.flatMap((v) => (v?.kind === 'written' ? [v.value] : []))),
];

const oneOrAll = (values: string[]): string | string[] => (values.length === 1 ? values[0] : values);

function hostname(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname : undefined;
  } catch {
    return undefined;
  }
}

/** "production: channel main, environment production, api.example.com": nothing else of eas.json. */
function buildProfiles(ctx: PackContext, dir: string): string[] {
  return readEasProfiles(ctx, dir).map((profile) => {
    const hosts = Object.entries(profile.env).flatMap(([name, value]) => (name.endsWith('_URL') ? (hostname(value) ?? []) : []));
    const facts = [
      ...(profile.channel ? [`channel ${profile.channel}`] : []),
      ...(profile.environment ? [`environment ${profile.environment}`] : []),
      ...new Set(hosts),
    ];
    return facts.length ? `${profile.name}: ${facts.join(', ')}` : profile.name;
  });
}

function emitApp(ctx: PackContext, emit: PackEmitter, pkg: PackageInfo): Target {
  const { dir } = pkg;
  const config = readExpoConfig(ctx, dir);
  const name = written([config.name])[0] ?? pkg.name ?? (dir ? dir.split('/').pop()! : ctx.rootName);
  const domains = [
    ...written(config.associatedDomains).flatMap((d) => (d.startsWith('applinks:') ? [d.slice('applinks:'.length).split('?')[0]] : [])),
    ...config.intentHosts.map((h) => h.host),
  ];
  const attrs: Record<string, string | string[]> = {};
  const set = (key: string, values: string[]) => {
    if (values.length) attrs[key] = oneOrAll(values);
  };
  set('appName', written([config.name]));
  set('scheme', written(config.schemes));
  set('bundleId', written([config.bundleIdentifier]));
  set('androidPackage', written([config.androidPackage]));
  set('linkDomains', [...new Set(domains)]);
  const profiles = buildProfiles(ctx, dir);
  if (profiles.length) attrs.buildProfiles = profiles;

  const entities = new Set(ctx.model.entities.map((e) => e.id));
  const entity = (dir ? [`package:${dir}`, `chunk:${dir}`] : ['project:.']).find((id) => entities.has(id));
  // with a router, the facts join the app node "expo-router" made
  const id = emit.node({
    id: `${depends(pkg, 'expo-router') ? 'expo-router' : 'expo'}:system:${dir || '.'}`,
    kind: 'system',
    name: `Expo app ${name}`,
    file: dir ? `${dir}/package.json` : 'package.json',
    line: 1,
    entity,
    attrs,
  });
  return {
    id,
    dir,
    schemes: written(config.schemes),
    bundleIdentifier: written([config.bundleIdentifier])[0],
    androidPackage: written([config.androidPackage])[0],
  };
}

const host = (url: string): string | undefined => {
  const name = hostname(url);
  return name && name.includes('.') && !/^(127\.|0\.0\.0\.0)|\.localhost$/.test(name) ? name : undefined;
};

const USES = /['"](expo-notifications|expo-auth-session|expo-web-browser|expo-linking|react-native-webview|react-native)['"]/;

/** Push registration and third-party sign-in: what the app uses, seen from one file. */
function uses(ctx: PackContext, emit: PackEmitter, rel: string, ref: ReturnType<typeof refs>): void {
  const { ts: api } = ctx;
  const sf = ctx.ast(rel)!;
  const signsIn = sf.statements.some((st) => api.isImportDeclaration(st) && api.isStringLiteralLike(st.moduleSpecifier) && st.moduleSpecifier.text === 'expo-auth-session');
  const use = (hostOrPackage: string, site: Evidence) => emit.linkFromSite({ kind: 'uses', to: emit.node(ctx.service(hostOrPackage)), site, evidence: [site] });
  const signIn = (literal: ts.Node) => {
    const at = api.isStringLiteralLike(literal) ? host(literal.text) : undefined;
    if (at) use(at, ctx.evidenceAt(sf, literal));
  };
  ctx.walk(sf, (node) => {
    if (api.isCallExpression(node)) {
      const callee = ref(node.expression);
      if (callee?.module === 'expo-notifications' && callee.name === 'getExpoPushTokenAsync') use('exp.host', ctx.evidenceAt(sf, node));
      else if (callee?.module === 'expo-auth-session' && /^(useAutoDiscovery|fetchDiscoveryAsync)$/.test(callee.name) && node.arguments.length) signIn(node.arguments[0]);
    } else if (signsIn && api.isPropertyAssignment(node) && node.name.getText(sf) === 'issuer') signIn(node.initializer);
  });
}

const found = new WeakMap<PackContext, { apps: Target[]; pages: Opened[] }>();

const pack: LayPack = {
  name: 'expo',
  after: ['expo-router'],
  detect(ctx) {
    const app = ctx.packages.find((p) => depends(p, 'expo'));
    return app ? { applies: true, reason: `expo in ${app.dir ? `${app.dir}/` : ''}package.json` } : { applies: false, reason: 'no package depends on expo' };
  },
  extract(ctx, emit) {
    const apps = ctx.packages.filter((pkg) => isApp(ctx, pkg)).map((pkg) => emitApp(ctx, emit, pkg));
    const sources = new Sources(ctx);
    const opened: Opened[] = [];
    for (const rel of ctx.sourceFiles) {
      if (isGenerated(ctx, rel) || isTestFile(rel) || !USES.test(ctx.readText(rel) ?? '')) continue;
      const sf = ctx.ast(rel);
      if (!sf) continue;
      const ref = refs(ctx, sf);
      uses(ctx, emit, rel, ref);
      opened.push(...openedPages(ctx, sources, rel, sf, ref));
    }
    found.set(ctx, { apps, pages: opened });
  },
  finalize(ctx, emit, system) {
    const state = found.get(ctx);
    if (!state) return;
    linkPages(ctx, emit, system, state.pages);
    linkIntoApps(ctx, emit, system, state.apps);
    found.delete(ctx);
  },
};

export default pack;
