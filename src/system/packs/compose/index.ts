/**
 * Docker Compose pack: one "system" node per compose project, a "service" / "datastore" / "queue" node
 * per service, depends-on links, "connects" links from environment values that name another service,
 * and env bindings so code reading those variables resolves to the right service.
 *
 * A compose file plus its *.override.yml in the same folder is one project (as `docker compose up`
 * reads them); every other variant file (docker-compose.dev.yml, app.dokploy.yml) is its own.
 * .env and env_file contents are never read.
 */
import { compareStrings } from '../../../model/types.js';
import { type AttrValue, type Evidence, type PackContext, type PackEmitter, definePack } from '../../types.js';
import { type Reference, envReferences, urlReferences } from './references.js';
import { type Entries, type Located, type YamlFile, interpolate, readComposeYaml } from './yaml.js';

export const COMPOSE_GLOBS = ['**/{docker-compose,compose}.{yml,yaml}', '**/{docker-compose,compose}{.,-}*.{yml,yaml}', '**/*.dokploy.{yml,yaml}'];

const DATASTORES = new Set(
  ('postgres postgresql postgis timescaledb timescaledb-ha pgvector mysql mariadb percona mongo mongodb redis redis-stack redis-stack-server ' +
    'valkey keydb dragonfly clickhouse clickhouse-server elasticsearch opensearch minio cassandra scylla couchdb couchbase influxdb neo4j ' +
    'memcached meilisearch typesense qdrant weaviate cockroach cockroachdb surrealdb questdb azure-sql-edge').split(' '),
);
const QUEUES = new Set('rabbitmq kafka cp-kafka redpanda nats pulsar activemq mosquitto eclipse-mosquitto'.split(' '));

/** Node kind from the image name ("ghcr.io/org/postgres:17" -> datastore). */
export function kindOfImage(image: string | undefined): 'service' | 'datastore' | 'queue' {
  if (!image) return 'service';
  const path = image.split('@')[0];
  const last = path.slice(path.lastIndexOf('/') + 1).split(':')[0].toLowerCase();
  if (DATASTORES.has(last) || /(^|\/)mssql\/server(:|$)/i.test(path)) return 'datastore';
  return QUEUES.has(last) ? 'queue' : 'service';
}

// ---------------------------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------------------------

interface Layer {
  yaml: YamlFile;
  /** The service's own keys. */
  keys: Entries;
  at: Located;
}

interface ComposeFile {
  rel: string;
  dir: string;
  yaml: YamlFile;
  services: Entries;
}

interface Project {
  /** Id prefix: folder for a base file, file path for a variant. */
  prefix: string;
  name: string;
  dir: string;
  /** Highest precedence first (override, then base). */
  files: ComposeFile[];
  base: boolean;
}

const BASE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];

const dirOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const baseOf = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);
const isTestPath = (rel: string) => /(^|\/)(test|tests|__tests__|e2e|fixtures)\//.test(rel);

function groupProjects(files: ComposeFile[], rootName: string): Project[] {
  const byDir = new Map<string, ComposeFile[]>();
  for (const f of files) byDir.set(f.dir, [...(byDir.get(f.dir) ?? []), f]);
  const projects: Project[] = [];
  for (const [dir, list] of byDir) {
    const base = BASE_NAMES.map((n) => list.find((f) => baseOf(f.rel) === n)).find(Boolean);
    const override = base ? list.filter((f) => /\.override\.ya?ml$/.test(f.rel)) : [];
    const folder = dir ? baseOf(dir) : rootName;
    const declaredName = (f: ComposeFile) => {
      const v = f.yaml.text(f.yaml.root.get('name'));
      return v === undefined ? undefined : interpolate(v);
    };
    if (base) {
      projects.push({ prefix: dir, dir, name: declaredName(base) ?? folder, files: [...override, base], base: true });
    }
    for (const f of list) {
      if (f === base || override.includes(f)) continue;
      const variant = baseOf(f.rel)
        .replace(/\.ya?ml$/, '')
        .replace(/^(docker-)?compose[.-]?/, '');
      projects.push({ prefix: f.rel, dir, name: declaredName(f) ?? (variant ? `${folder} (${variant})` : folder), files: [f], base: false });
    }
  }
  return projects.sort((a, b) => Number(b.base) - Number(a.base) || compareStrings(a.prefix, b.prefix));
}

// ---------------------------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------------------------

interface EnvVar {
  name: string;
  value: string;
  at: Located;
  yaml: YamlFile;
}

interface Service {
  name: string;
  layers: Layer[];
  id: string;
  kind: 'service' | 'datastore' | 'queue';
  image?: string;
}

/** The first layer that sets a key wins (override before base). */
function first(service: Pick<Service, 'layers'>, key: string): { value: Located; layer: Layer } | undefined {
  for (const layer of service.layers) {
    const value = layer.keys.get(key);
    if (value) return { value, layer };
  }
  return undefined;
}

function textOf(service: Pick<Service, 'layers'>, key: string): string | undefined {
  const hit = first(service, key);
  const v = hit && hit.layer.yaml.text(hit.value);
  return v === undefined ? undefined : interpolate(v);
}

/** Strings of a scalar or list value. */
function stringsOf(layer: Layer, value: Located | undefined): Array<{ text: string; at: Located }> {
  if (!value) return [];
  const single = layer.yaml.text(value);
  if (single !== undefined) return [{ text: single, at: value }];
  return layer.yaml.items(value).flatMap((item) => {
    const text = layer.yaml.text(item);
    return text === undefined ? [] : [{ text, at: item }];
  });
}

/** environment in both list ("K=V") and map form, first definition per name. */
function environment(service: Service): EnvVar[] {
  const out = new Map<string, EnvVar>();
  for (const layer of service.layers) {
    const env = layer.keys.get('environment');
    if (!env) continue;
    for (const item of layer.yaml.items(env)) {
      const text = layer.yaml.text(item);
      const eq = text?.indexOf('=') ?? -1;
      if (eq > 0 && !out.has(text!.slice(0, eq))) out.set(text!.slice(0, eq), { name: text!.slice(0, eq), value: interpolate(text!.slice(eq + 1)), at: item, yaml: layer.yaml });
    }
    for (const [name, at] of layer.yaml.entries(env)) {
      const value = layer.yaml.text(at);
      if (value !== undefined && !out.has(name)) out.set(name, { name, value: interpolate(value), at, yaml: layer.yaml });
    }
  }
  return Array.from(out.values());
}

/** Names of depends_on / links, list or map form. */
function dependencies(service: Service, key: 'depends_on' | 'links'): Array<{ name: string; at: Located; condition?: string }> {
  const out = new Map<string, { name: string; at: Located; condition?: string }>();
  for (const layer of service.layers) {
    const value = layer.keys.get(key);
    if (!value) continue;
    for (const item of stringsOf(layer, value)) {
      const name = item.text.split(':')[0];
      if (!out.has(name)) out.set(name, { name, at: item.at });
    }
    for (const [name, at] of layer.yaml.entries(value)) {
      const condition = layer.yaml.text(layer.yaml.entries(at).get('condition'));
      if (!out.has(name)) out.set(name, condition === undefined ? { name, at } : { name, at, condition });
    }
  }
  return Array.from(out.values());
}

/** Every name other containers can reach this service by. */
function aliasesOf(service: Service): string[] {
  const out = [service.name];
  for (const key of ['hostname', 'container_name']) {
    const v = textOf(service, key);
    if (v) out.push(v);
  }
  for (const layer of service.layers) {
    for (const network of layer.yaml.entries(layer.keys.get('networks')).values()) {
      for (const alias of stringsOf(layer, layer.yaml.entries(network).get('aliases'))) out.push(interpolate(alias.text));
    }
  }
  return out;
}

function portsOf(service: Service): string[] {
  const out: string[] = [];
  for (const layer of [...service.layers].reverse()) {
    for (const item of layer.yaml.items(layer.keys.get('ports'))) {
      const text = layer.yaml.text(item);
      if (text !== undefined) out.push(interpolate(text));
      else {
        const long = layer.yaml.entries(item);
        const part = (k: string) => {
          const v = layer.yaml.text(long.get(k));
          return v === undefined ? undefined : interpolate(v);
        };
        const target = part('target');
        if (target) out.push([part('published'), target].filter(Boolean).join(':') + (part('protocol') ? `/${part('protocol')}` : ''));
      }
    }
  }
  return Array.from(new Set(out));
}

function commandOf(service: Service): { text: string; at: Located; layer: Layer } | undefined {
  const hit = first(service, 'command');
  if (!hit) return undefined;
  const parts = stringsOf(hit.layer, hit.value);
  if (!parts.length) return undefined;
  return { text: interpolate(parts.map((p) => p.text).join(' ')).replace(/\s+/g, ' ').trim(), at: hit.value, layer: hit.layer };
}

interface Build {
  /** Root-relative context folder; undefined when it is outside the scan root or remote. */
  dir?: string;
  declared: string;
  dockerfile?: string;
}

function buildOf(service: Service): Build | undefined {
  const hit = first(service, 'build');
  if (!hit) return undefined;
  const { layer, value } = hit;
  let context = layer.yaml.text(value);
  let dockerfile: string | undefined;
  if (context === undefined) {
    const long = layer.yaml.entries(value);
    context = layer.yaml.text(long.get('context')) ?? '.';
    dockerfile = layer.yaml.text(long.get('dockerfile'));
  }
  const declared = interpolate(context);
  const build: Build = { declared };
  if (dockerfile) build.dockerfile = interpolate(dockerfile);
  if (!/^([a-z]+:\/\/|git@|\/|[A-Za-z]:)/i.test(declared) && !declared.includes('${')) {
    const segs = dirOf(value.file) ? dirOf(value.file).split('/') : [];
    let escaped = false;
    for (const seg of declared.replace(/\\/g, '/').split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg !== '..') segs.push(seg);
      else if (segs.length) segs.pop();
      else escaped = true;
    }
    if (!escaped) build.dir = segs.join('/');
  }
  return build;
}

/** The entity standing for a package folder: its package/chunk, or the collapsed chunk holding all of it. */
function packageEntity(ctx: PackContext, dir: string): string | undefined {
  if (dir === '' || !ctx.packages.some((p) => p.dir === dir)) return undefined;
  const ids = new Set(ctx.model.entities.map((e) => e.id));
  if (ids.has(`package:${dir}`)) return `package:${dir}`;
  if (ids.has(`chunk:${dir}`)) return `chunk:${dir}`;
  const under = ctx.sourceFiles.filter((f) => f.startsWith(`${dir}/`));
  if (!under.length) return undefined;
  const chunks = ctx.model.entities
    .filter((e) => (e.kind === 'chunk' || e.kind === 'package') && e.file?.startsWith(`${dir}/`) && under.every((f) => f.startsWith(`${e.file}/`)))
    .sort((a, b) => a.file!.length - b.file!.length);
  return chunks[0]?.id;
}

// ---------------------------------------------------------------------------------------------
// Pack
// ---------------------------------------------------------------------------------------------

function readFiles(ctx: PackContext, emit: PackEmitter): ComposeFile[] {
  const out: ComposeFile[] = [];
  for (const rel of ctx.glob(COMPOSE_GLOBS)) {
    const text = ctx.readText(rel);
    if (text === undefined) continue;
    const yaml = readComposeYaml(rel, text);
    if ('error' in yaml) {
      emit.issue({
        kind: 'compose/unparsable',
        severity: 'error',
        message: `${rel} could not be read, so its services are not on the map: ${yaml.error.replace(/ at line \d+, column \d+:?$/, '')}`,
        ...ctx.evidenceAtLine(rel, yaml.line, yaml.col),
        target: rel,
      });
      continue;
    }
    const services = yaml.entries(yaml.root.get('services'));
    if (services.size) out.push({ rel, dir: dirOf(rel), yaml, services });
  }
  return out;
}

/** A service's layers, following `extends` (same or another compose file). */
function layersOf(ctx: PackContext, file: ComposeFile, name: string, seen: Set<string>): Layer[] {
  const key = `${file.rel}#${name}`;
  const at = file.services.get(name);
  if (!at || seen.has(key)) return [];
  seen.add(key);
  const layer: Layer = { yaml: file.yaml, keys: file.yaml.entries(at), at };
  const ext = layer.keys.get('extends');
  if (!ext) return [layer];
  const short = file.yaml.text(ext);
  const long = file.yaml.entries(ext);
  const service = short ?? file.yaml.text(long.get('service'));
  const otherPath = file.yaml.text(long.get('file'));
  let other: ComposeFile | undefined = file;
  if (otherPath !== undefined) {
    const rel = [...(file.dir ? file.dir.split('/') : []), ...otherPath.split('/')].reduce<string[]>((segs, s) => {
      if (s === '..') segs.pop();
      else if (s !== '.' && s !== '') segs.push(s);
      return segs;
    }, []);
    const text = ctx.readText(rel.join('/'));
    const yaml = text === undefined ? undefined : readComposeYaml(rel.join('/'), text);
    other = yaml && !('error' in yaml) ? { rel: rel.join('/'), dir: dirOf(rel.join('/')), yaml, services: yaml.entries(yaml.root.get('services')) } : undefined;
  }
  return service && other ? [layer, ...layersOf(ctx, other, service, seen)] : [layer];
}

export default definePack({
  name: 'compose',
  version: '1.0.0',
  description: 'Docker Compose projects: services, datastores, start order and service-to-service connections',

  detect(ctx) {
    const files = ctx.glob(COMPOSE_GLOBS);
    return files.length
      ? { applies: true, reason: files.length === 1 ? `1 compose file: ${files[0]}` : `${files.length} compose files, e.g. ${files[0]}` }
      : { applies: false, reason: 'no compose files' };
  },

  extract(ctx: PackContext, emit: PackEmitter) {
    const files = readFiles(ctx, emit);
    const projects = groupProjects(files, ctx.rootName);
    const anchored = new Set<string>();
    const bindings = new Map<string, Array<{ target: string; nodeId: string; evidence: Evidence }>>();
    const evidence = (at: Located) => ctx.evidenceAtLine(at.file, at.line, at.col);

    for (const project of projects) {
      const baseFile = project.files[project.files.length - 1];
      const tags = isTestPath(baseFile.rel) ? ['test'] : undefined;
      const system = emit.node({
        kind: 'system',
        key: project.prefix || '.',
        name: project.name,
        file: baseFile.rel,
        line: 1,
        attrs: { files: project.files.map((f) => f.rel).sort(compareStrings) },
        tags,
      });

      const names = Array.from(new Set(project.files.flatMap((f) => Array.from(f.services.keys())))).sort(compareStrings);
      const services = new Map<string, Service>();
      for (const name of names) {
        const layers = project.files.flatMap((f) => layersOf(ctx, f, name, new Set()));
        const image = textOf({ layers }, 'image');
        const kind = kindOfImage(image);
        const id = `compose:${kind}:${project.prefix ? `${project.prefix}/` : ''}${name}`;
        services.set(name, { name, layers, id, kind, image });
      }
      const byAlias = new Map<string, Service>();
      for (const s of services.values()) for (const a of aliasesOf(s)) if (!byAlias.has(a.toLowerCase())) byAlias.set(a.toLowerCase(), s);
      for (const s of services.values()) for (const l of dependencies(s, 'links')) if (services.has(l.name)) byAlias.set(l.name.toLowerCase(), services.get(l.name)!);
      const find = (host: string) => byAlias.get(host.toLowerCase());

      // A build folder identifies a service's code only when one service builds from it.
      const builds = new Map(Array.from(services.values(), (s) => [s.name, buildOf(s)]));
      const users = new Map<string, number>();
      for (const b of builds.values()) if (b?.dir !== undefined) users.set(b.dir, (users.get(b.dir) ?? 0) + 1);

      for (const service of services.values()) {
        const build = builds.get(service.name);
        const attrs: Record<string, AttrValue> = {};
        if (service.image) attrs.image = service.image;
        const ports = portsOf(service);
        if (ports.length) attrs.ports = ports;
        const command = commandOf(service);
        if (command) attrs.command = command.text;
        if (build) attrs.build = build.dir === undefined ? build.declared : build.dir || '.';
        if (build?.dockerfile) attrs.dockerfile = build.dockerfile;
        let entity: string | undefined;
        if (build?.dir && users.get(build.dir) === 1) {
          // what a program in it calls itself in live traffic
          const name = ctx.packages.find((p) => p.dir === build.dir)?.name;
          if (name) attrs.package = name;
        }
        if (build?.dir && users.get(build.dir) === 1 && !anchored.has(build.dir)) {
          entity = packageEntity(ctx, build.dir);
          if (entity) anchored.add(build.dir);
        }
        const declared = service.layers[service.layers.length - 1].at;
        const own = project.files.map((f) => f.services.get(service.name)).filter(Boolean).pop() ?? declared;
        emit.node({ id: service.id, kind: service.kind, name: service.name, parent: system, file: own.file, line: own.line, entity, attrs, tags });
      }

      const partial = !project.base || project.files.some((f) => f.yaml.root.has('include'));
      for (const service of services.values()) {
        for (const key of ['depends_on', 'links'] as const) {
          for (const dep of dependencies(service, key)) {
            const target = services.get(dep.name);
            if (target) {
              const attrs = dep.condition ? { condition: dep.condition } : undefined;
              emit.link({ kind: 'depends-on', from: service.id, to: target.id, evidence: [evidence(dep.at)], attrs });
            } else if (!partial && key === 'depends_on' && !files.some((f) => f.dir === project.dir && f.services.has(dep.name))) {
              const e = evidence(dep.at);
              emit.issue({
                kind: 'compose/unknown-dependency',
                severity: 'error',
                message: `Service "${service.name}" depends on "${dep.name}", which this compose project does not define`,
                file: e.file,
                line: e.line,
                col: e.col,
                text: e.text,
                node: service.id,
                target: dep.name,
              });
            }
          }
        }

        const connections = new Map<string, { target: Service; evidence: Evidence[]; env: Set<string>; protocol?: string; port?: number }>();
        const connect = (ref: Reference, at: Located, envName?: string) => {
          const target = find(ref.host);
          if (!target) return undefined;
          if (target !== service) {
            let c = connections.get(target.id);
            if (!c) connections.set(target.id, (c = { target, evidence: [], env: new Set() }));
            c.evidence.push(evidence(at));
            if (envName) c.env.add(envName);
            c.protocol ??= ref.protocol;
            c.port ??= ref.port;
          }
          return target;
        };

        const env = environment(service);
        const values = new Map(env.map((v) => [v.name, v.value]));
        for (const variable of env) {
          const targets = new Set<Service>();
          for (const ref of envReferences(variable.name, variable.value, (h) => !!find(h))) {
            // DB_HOST=db + DB_PORT=5432
            const sibling = variable.name.replace(/(HOST|HOSTNAME|ADDR|ADDRESS|SERVER)$/i, 'PORT');
            const port = ref.port ?? (sibling !== variable.name && /^\d+$/.test(values.get(sibling) ?? '') ? Number(values.get(sibling)) : undefined);
            const target = connect({ ...ref, port }, variable.at, variable.name);
            if (target) targets.add(target);
          }
          if (targets.size === 1) {
            const [target] = targets;
            const list = bindings.get(variable.name) ?? [];
            list.push({ target: target.name, nodeId: target.id, evidence: evidence(variable.at) });
            bindings.set(variable.name, list);
          }
        }
        const command = commandOf(service);
        if (command) for (const ref of urlReferences(command.text)) connect(ref, command.at);

        const mode = textOf(service, 'network_mode');
        const shared = mode?.startsWith('service:') ? services.get(mode.slice('service:'.length)) : undefined;
        if (shared) connect({ host: shared.name }, first(service, 'network_mode')!.value);

        for (const c of connections.values()) {
          const attrs: Record<string, AttrValue> = {};
          const envNames = Array.from(c.env).sort(compareStrings);
          if (envNames.length) attrs.env = envNames.length === 1 ? envNames[0] : envNames;
          if (c.protocol) attrs.protocol = c.protocol;
          if (c.port !== undefined) attrs.port = c.port;
          emit.link({ kind: 'connects', from: service.id, to: c.target.id, evidence: c.evidence, attrs });
        }
      }
    }

    // A variable bound to differently named services (two unrelated projects) stays unbound.
    for (const name of Array.from(bindings.keys()).sort(compareStrings)) {
      const list = bindings.get(name)!;
      const targets = new Set(list.map((b) => b.target));
      if (targets.size === 1) emit.bindEnv(name, list[0].nodeId, list[0].evidence);
      else ctx.log(`env ${name} points at different services (${Array.from(targets).sort(compareStrings).join(', ')}); not bound`);
    }
  },
});
