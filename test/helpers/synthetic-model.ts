/**
 * Deterministic synthetic models for performance and determinism tests.
 * Default size: ~5k entities, ~30k relations (seeded PRNG, no randomness between runs).
 */
import type { Entity, EntityId, Evidence, Issue, Model, Relation, RelationKind, SymbolKind } from '../../src/model/types.js';
import { MODEL_VERSION, compareIssues, compareStrings, relationId } from '../../src/model/types.js';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SyntheticOptions {
  seed?: number;
  topChunks?: number;
  subChunks?: number;
  filesPerChunk?: number;
  symbolsPerFile?: number;
  externals?: number;
  callsPerSymbol?: number;
  importsPerFile?: number;
  /** One unresolved-import issue per N files and one missing-member issue per N symbols (0 = none). Default 25 / 40. */
  issueEveryFiles?: number;
  issueEverySymbols?: number;
}

export function syntheticModel(opts: SyntheticOptions = {}): Model {
  const rnd = mulberry32(opts.seed ?? 42);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const topChunks = opts.topChunks ?? 4;
  const subChunks = opts.subChunks ?? 6;
  const filesPerChunk = opts.filesPerChunk ?? 21;
  const symbolsPerFile = opts.symbolsPerFile ?? 8;
  const externalCount = opts.externals ?? 30;
  const callsPerSymbol = opts.callsPerSymbol ?? 5;
  const importsPerFile = opts.importsPerFile ?? 4;

  const entities: Entity[] = [{ id: 'project:.', kind: 'project', name: 'synthetic', file: '' }];
  const files: Array<{ path: string; chunk: EntityId; syms: EntityId[]; loc: number; test: boolean }> = [];
  const chunkIds: EntityId[] = [];
  const kinds: SymbolKind[] = ['function', 'component', 'hook', 'variable', 'interface', 'type', 'function', 'class'];

  for (let t = 0; t < topChunks; t++) {
    const top = `pkg${t}`;
    entities.push({ id: `chunk:${top}`, kind: 'chunk', name: top, file: top, parent: 'project:.' });
    for (let s = 0; s < subChunks; s++) {
      const dir = `${top}/mod${s}`;
      const chunk = `chunk:${dir}`;
      chunkIds.push(chunk);
      entities.push({ id: chunk, kind: 'chunk', name: `mod${s}`, file: dir, parent: `chunk:${top}` });
      for (let f = 0; f < filesPerChunk; f++) {
        const test = f === filesPerChunk - 1;
        const path = `${dir}/${test ? `file${f}.test.ts` : `file${f}.ts`}`;
        const loc = 40 + Math.floor(rnd() * 200);
        const fe: Entity = { id: `file:${path}`, kind: 'file', name: path.slice(path.lastIndexOf('/') + 1), parent: chunk, file: path, loc, hash: 'h' };
        if (test) fe.tags = ['test'];
        entities.push(fe);
        const syms: EntityId[] = [];
        let line = 3;
        for (let k = 0; k < symbolsPerFile; k++) {
          const kind = kinds[k % kinds.length];
          const name = `${kind === 'component' || kind === 'class' || kind === 'interface' || kind === 'type' ? 'Sym' : kind === 'hook' ? 'useSym' : 'sym'}${t}_${s}_${f}_${k}`;
          const id = `sym:${path}#${name}`;
          const len = 2 + Math.floor(rnd() * 12);
          entities.push({
            id,
            kind,
            name,
            parent: `file:${path}`,
            file: path,
            range: { start: { line, col: 1 }, end: { line: line + len, col: 2 } },
            exported: rnd() < 0.7,
            signature: `${kind} ${name}()`,
            hash: 'h',
            loc: len + 1,
          });
          syms.push(id);
          if (kind === 'class') {
            for (const m of ['load', 'save']) {
              const mid = `sym:${path}#${name}.${m}`;
              entities.push({ id: mid, kind: 'method', name: m, parent: id, file: path, range: { start: { line: line + 1, col: 3 }, end: { line: line + 2, col: 4 } }, signature: `${m}()`, hash: 'h', loc: 2 });
              syms.push(mid);
            }
          }
          line += len + 2;
        }
        files.push({ path, chunk, syms, loc, test });
      }
    }
  }
  const externals: EntityId[] = [];
  for (let x = 0; x < externalCount; x++) {
    const id = `ext:lib${x}`;
    externals.push(id);
    entities.push({ id, kind: 'external', name: `lib${x}` });
  }

  const rels = new Map<string, Relation>();
  const add = (kind: RelationKind, from: EntityId, to: EntityId, file: string): void => {
    if (from === to) return;
    const id = relationId(kind, from, to);
    const line = 1 + Math.floor(rnd() * 200);
    const ev: Evidence = { file, line, col: 1 + Math.floor(rnd() * 20), text: `${kind} site ${line}` };
    const r = rels.get(id);
    if (r) {
      if (!r.evidence.some((e) => e.line === ev.line && e.col === ev.col)) r.evidence.push(ev);
      return;
    }
    rels.set(id, { id, kind, from, to, evidence: [ev] });
  };

  const byChunk = new Map<EntityId, typeof files>();
  for (const f of files) {
    let l = byChunk.get(f.chunk);
    if (!l) byChunk.set(f.chunk, (l = []));
    l.push(f);
  }
  for (const f of files) {
    const fid = `file:${f.path}`;
    for (const s of f.syms) if (!s.includes('.', s.indexOf('#'))) add('exports', fid, s, f.path);
    for (let i = 0; i < importsPerFile; i++) {
      const local = rnd() < 0.6;
      const target = local ? pick(byChunk.get(f.chunk)!) : pick(files);
      add('imports', fid, `file:${target.path}`, f.path);
    }
    add('imports', fid, pick(externals), f.path);
    for (const s of f.syms) {
      for (let i = 0; i < callsPerSymbol; i++) {
        const local = rnd() < 0.5;
        const tf = local ? pick(byChunk.get(f.chunk)!) : pick(files);
        const target = pick(tf.syms);
        const roll = rnd();
        const kind: RelationKind = roll < 0.55 ? 'calls' : roll < 0.85 ? 'references' : roll < 0.95 ? 'renders' : 'extends';
        add(kind, s, target, f.path);
      }
      if (rnd() < 0.15) add('calls', s, pick(externals), f.path);
    }
  }
  const relations = [...rels.values()];
  for (const r of relations) r.evidence.sort((a, b) => compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col);
  relations.sort((a, b) => compareStrings(a.id, b.id));

  // Structure loc.
  const byId = new Map(entities.map((e) => [e.id, e]));
  for (const f of files) {
    let cur = byId.get(f.chunk);
    while (cur) {
      cur.loc = (cur.loc ?? 0) + f.loc;
      cur = cur.parent ? byId.get(cur.parent) : undefined;
    }
  }
  // Analyzer issues (deterministic, a modest share of files/symbols).
  const everyFiles = opts.issueEveryFiles ?? 25;
  const everySyms = opts.issueEverySymbols ?? 40;
  const issues: Issue[] = [];
  let symCounter = 0;
  files.forEach((f, fi) => {
    if (everyFiles > 0 && fi % everyFiles === 0) {
      const target = `./missing${fi}`;
      issues.push({
        id: `unresolved-import|${f.path}|file:${f.path}|${target}|0`,
        kind: 'unresolved-import',
        severity: 'error',
        message: `Cannot find module '${target}'`,
        file: f.path,
        line: 1,
        col: 20,
        text: `import { x } from '${target}';`,
        scope: `file:${f.path}`,
        target,
        source: 'syntax',
      });
    }
    for (const sid of f.syms) {
      symCounter++;
      if (everySyms <= 0 || symCounter % everySyms !== 0) continue;
      const se = byId.get(sid)!;
      const line = (se.range?.start.line ?? 1) + 1;
      issues.push({
        id: `missing-member|${f.path}|${sid}|obj.missing|0`,
        kind: 'missing-member',
        severity: symCounter % (everySyms * 3) === 0 ? 'warn' : 'error',
        message: "Property 'missing' does not exist on type 'Obj'.",
        file: f.path,
        line,
        col: 7,
        text: 'obj.missing();',
        scope: sid,
        target: 'obj.missing',
        code: 2339,
        source: 'typecheck',
      });
    }
  });
  issues.sort(compareIssues);

  entities.sort((a, b) => compareStrings(a.id, b.id));
  return {
    version: MODEL_VERSION,
    tool: { name: 'lay', version: '0.1.0' },
    root: '/fixtures/synthetic',
    rootName: 'synthetic',
    generatedAt: '2026-12-01T00:00:00.000Z',
    source: 'synthetic',
    tsconfigs: [],
    entities,
    relations,
    diagnostics: [],
    issues,
    typecheck: { enabled: false, reason: 'synthetic model' },
    dependenciesInstalled: true,
  };
}

/** Deterministically shuffle a copy of an array (Fisher-Yates with a seeded PRNG). */
export function shuffled<T>(xs: readonly T[], seed = 7): T[] {
  const rnd = mulberry32(seed);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
