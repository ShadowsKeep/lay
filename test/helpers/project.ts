/** Made-up projects in temp folders, a stand-in back end, and links as one readable line each. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Endpoint } from '../../src/system/packs/http/match.js';
import { definePack, type LayPack, type PackContext, type SystemModel } from '../../src/system/types.js';
import { runPackOnFixture } from '../../src/system/testing.js';

const made: string[] = [];

export function makeProject(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-expo-'));
  made.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

export function removeProjects(): void {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

/** Stands in for the back end: "GET /api/widgets" is an endpoint lay can match calls to. */
export function serverStub(routes: string[], file = 'server/stub.ts'): LayPack {
  return definePack({
    name: 'stub',
    detect: () => true,
    extract(_ctx, emit) {
      for (const route of routes) {
        const [method, at] = route.split(' ');
        const nodeId = emit.node({ kind: 'endpoint', key: route, name: route, file, line: 1, attrs: { method, path: at } });
        emit.endpoint({ nodeId, method, path: at });
      }
    },
  });
}

/** Sorted "<evidence file> -> <name of the target node>", one per evidence site. */
export function sites(system: SystemModel, kind = 'http'): string[] {
  const names = new Map(system.nodes.map((n) => [n.id, n.name]));
  const out = new Set<string>();
  for (const link of system.links) {
    if (link.kind !== kind) continue;
    for (const e of link.evidence) out.add(`${e.file} -> ${names.get(link.to) ?? link.to}`);
  }
  return Array.from(out).sort();
}

export function ep(method: string, at: string): Endpoint {
  return { nodeId: `${method} ${at}`, method, path: at };
}

/** Run `read` with a pack context of the project. */
export async function probe<T>(root: string, read: (ctx: PackContext) => T): Promise<T> {
  let result: { value: T } | undefined;
  const pack = definePack({
    name: 'probe',
    detect: () => true,
    extract(ctx) {
      result = { value: read(ctx) };
    },
  });
  const system = await runPackOnFixture(root, [pack], { dependencies: false });
  if (!result) throw new Error(`probe did not run: ${JSON.stringify(system.packs)}`);
  return result.value;
}
