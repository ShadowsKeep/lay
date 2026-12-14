/**
 * `lay projects --json <dir>...`: what the last saved scan of each folder says, without scanning. The desktop
 * app shows it as a list with a tiny picture of each project's system map.
 */
import { existsSync, statSync } from 'node:fs';
import { defaultOutDir } from './store/outdir.js';
import { loadSystem } from './system/persist.js';
import type { SystemModel, SystemNode } from './system/types.js';

export interface Thumb {
  /** x and y are 0..1. */
  nodes: Array<{ x: number; y: number; app: boolean; bad: boolean }>;
  links: Array<[number, number]>;
}

export interface ProjectSummary {
  folder: string;
  missing: boolean;
  /** Absent when the folder has no readable saved system scan. */
  scannedAt?: string;
  counts?: { nodes: number; links: number; errors: number; warnings: number };
  thumb?: Thumb;
}

/** Kinds that stand for a whole part of a system; drawn first when there are more parts than dots. */
const BIG = ['app', 'service', 'datastore', 'external', 'queue', 'scheduler'];
const SMALL = ['function', 'endpoint', 'screen', 'object'];
const STRUCTURAL = new Set(['contains', 'defines']);
const MAX_DOTS = 24;

export function thumbnail(system: SystemModel): Thumb {
  const byId = new Map(system.nodes.map((n) => [n.id, n]));
  const ranked = [...system.nodes]
    .filter((n) => BIG.includes(n.kind) || SMALL.includes(n.kind))
    .sort((a, b) => Number(SMALL.includes(a.kind)) - Number(SMALL.includes(b.kind)) || (a.id < b.id ? -1 : 1));
  // Small parts are only drawn when the big ones alone would make an empty picture.
  const big = ranked.filter((n) => BIG.includes(n.kind));
  const chosen = (big.length >= 6 ? big : ranked).slice(0, MAX_DOTS);
  const index = new Map(chosen.map((n, i) => [n.id, i]));

  /** The dot that stands for a node: itself or its nearest drawn parent. */
  const dot = (id: string): number | undefined => {
    let node: SystemNode | undefined = byId.get(id);
    for (let depth = 0; node && depth < 16; depth += 1) {
      const found = index.get(node.id);
      if (found !== undefined) return found;
      node = node.parent === undefined ? undefined : byId.get(node.parent);
    }
    return undefined;
  };

  const pairs = new Map<string, [number, number]>();
  for (const link of system.links) {
    if (STRUCTURAL.has(link.kind)) continue;
    const a = dot(link.from);
    const b = dot(link.to);
    if (a === undefined || b === undefined || a === b) continue;
    pairs.set(a < b ? `${a},${b}` : `${b},${a}`, [a, b]);
  }
  const links = [...pairs.values()];

  const bad = new Set<number>();
  for (const issue of system.issues) {
    const at = issue.severity === 'error' && issue.node !== undefined ? dot(issue.node) : undefined;
    if (at !== undefined) bad.add(at);
  }
  const places = layout(chosen.length, links);
  return { nodes: chosen.map((n, i) => ({ ...places[i]!, app: n.kind === 'app' || n.kind === 'service', bad: bad.has(i) })), links };
}

/** A small deterministic force layout: same input, same picture. */
function layout(count: number, links: ReadonlyArray<[number, number]>): Array<{ x: number; y: number }> {
  const points = Array.from({ length: count }, (_, i) => ({
    x: 0.5 + 0.4 * Math.cos((2 * Math.PI * i) / count),
    y: 0.5 + 0.4 * Math.sin((2 * Math.PI * i) / count),
  }));
  const ideal = 0.9 / Math.sqrt(count || 1);
  for (let step = 0; step < 120; step += 1) {
    const move = points.map(() => ({ x: 0, y: 0 }));
    const push = (a: number, b: number, strength: (distance: number) => number): void => {
      const dx = points[b]!.x - points[a]!.x;
      const dy = points[b]!.y - points[a]!.y;
      const distance = Math.hypot(dx, dy) || 0.01;
      const force = strength(distance) / distance;
      move[a]!.x += dx * force;
      move[a]!.y += dy * force;
      move[b]!.x -= dx * force;
      move[b]!.y -= dy * force;
    };
    for (let a = 0; a < count; a += 1) for (let b = a + 1; b < count; b += 1) push(a, b, (d) => -(ideal * ideal) / d);
    for (const [a, b] of links) push(a, b, (d) => (d * d) / ideal);
    const limit = 0.08 * (1 - step / 120);
    points.forEach((p, i) => {
      const length = Math.hypot(move[i]!.x, move[i]!.y) || 1;
      p.x += (move[i]!.x / length) * Math.min(length, limit);
      p.y += (move[i]!.y / length) * Math.min(length, limit);
    });
  }
  // Stretch to fill the picture.
  const span = (values: number[]) => ({ low: Math.min(...values), size: Math.max(...values) - Math.min(...values) });
  const x = span(points.map((p) => p.x));
  const y = span(points.map((p) => p.y));
  const fit = (value: number, s: { low: number; size: number }) => (s.size < 1e-6 ? 0.5 : Math.round(((value - s.low) / s.size) * 1000) / 1000);
  return points.map((p) => ({ x: fit(p.x, x), y: fit(p.y, y) }));
}

export async function summarizeProject(folder: string): Promise<ProjectSummary> {
  const missing = !existsSync(folder) || !statSync(folder).isDirectory();
  if (missing) return { folder, missing };
  try {
    const system = await loadSystem(defaultOutDir(folder));
    if (!system) return { folder, missing };
    return {
      folder,
      missing,
      scannedAt: system.generatedAt,
      counts: {
        nodes: system.nodes.length,
        links: system.links.length,
        errors: system.issues.filter((i) => i.severity === 'error').length,
        warnings: system.issues.filter((i) => i.severity === 'warn').length,
      },
      thumb: thumbnail(system),
    };
  } catch {
    // A folder lay refuses, or a scan it cannot read: listed without a picture.
    return { folder, missing };
  }
}
