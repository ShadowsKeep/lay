import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { linkGroups, partGroups } from '../src/system/groups.js';
import type { SystemLink, SystemModel, SystemNode } from '../src/system/types.js';

const DEMO = fileURLToPath(new URL('../examples/system-demo', import.meta.url));
let model: SystemModel;
let home: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'lay-groups-'));
  let out = '';
  await main(['system', DEMO, '--json'], { cwd: DEMO, env: { LAY_HOME: home }, stdout: (t) => void (out += t), stderr: () => undefined } as never);
  model = JSON.parse(out) as SystemModel;
}, 120_000);
afterAll(() => rmSync(home, { recursive: true, force: true }));

const node = (id: string, kind: string): SystemNode => ({ id, kind, name: id, pack: 'x' }) as SystemNode;
const link = (id: string, kind: string): SystemLink => ({ id, kind, from: 'a', to: 'b', pack: 'x', evidence: [], confidence: 'declared' }) as SystemLink;

describe('the parts of the demo, by what they are', () => {
  it('are in five groups', () => {
    expect(partGroups(model.nodes, model.styles).map((g) => [g.title, g.ids.length])).toEqual([['Runs', 7], ['Stores', 4], ['Outside services', 2], ['Apps and config files', 7]]);
  });

  it('and so are its links', () => {
    expect(linkGroups(model.links, model.styles).map((g) => [g.title, g.count])).toEqual([['Starts', 4], ['Calls', 4], ['Reads and writes', 4], ['Connects', 6], ['Contains', 3]]);
  });
});

describe('a kind that a pack made up', () => {
  const nodes = [node('1', 'function'), node('2', 'robot'), node('3', 'constructor'), node('4', 'screen')];
  const styles = { nodes: { robot: { label: 'Robots' } }, links: { zaps: { label: 'Zaps' } } } as unknown as SystemModel['styles'];
  it('gets a group of its own, under the name the pack gave it', () => {
    expect(partGroups(nodes, styles).map((g) => [g.title, g.ids])).toEqual([['Runs', ['1']], ['Screens', ['4']], ['constructor', ['3']], ['Robots', ['2']]]);
    expect(linkGroups([link('1', 'zaps'), link('2', 'http'), link('3', 'http')], styles).map((g) => [g.title, g.kinds, g.count])).toEqual([['Calls', ['http'], 2], ['Zaps', ['zaps'], 1]]);
  });

  it('is in exactly one group', () => {
    for (const all of [nodes, model.nodes]) expect(partGroups(all, styles).flatMap((g) => g.ids).sort()).toEqual(all.map((n) => n.id).sort());
    const links = [...model.links, link('z', 'zaps')];
    expect(linkGroups(links, styles).reduce((n, g) => n + g.count, 0)).toBe(links.length);
  });
});
