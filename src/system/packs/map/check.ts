/**
 * Every declared connection is a test case: resolve both ends, look for a detected link, and record the
 * verdict as a link (attrs.status), an issue and a result on the declaring file's "map:file:<path>" node.
 */
import { compareStrings } from '../../../model/types.js';
import type { AttrValue, Evidence, IssueSeverity, PackContext, PackEmitter, SystemLink, SystemSnapshot } from '../../types.js';
import type { Directive, DirectiveFile, FlowDecl, LinkDecl, Live, MapBlock, MapFileDecl, NodeDecl, Problem, Ref } from './parse.js';
import { FILE_NODE_PREFIX, MAP_PACK, type MapAssertion, type MapStatus, encodeAssertion, sortAssertions } from './report.js';
import { type Resolution, STRUCTURAL_KINDS, SystemGraph } from './resolve.js';

/** Temporary links that make the runtime tell us who owns a directive; their target never exists. */
export const PROBE_KIND = 'map-directive';
export const probeTarget = (d: Directive) => `map:directive-site:${d.file}#${d.n}`;

/** Kind of the emitted link when the map names none. */
const ANY_KIND_LINK = 'reaches';

interface FileState {
  file: string;
  name?: string;
  strict: boolean;
  results: MapAssertion[];
  /** Verdicts of the declared links and flows only (not of parse or location problems). */
  verdicts: MapStatus[];
  /** Links and flows whose references all resolved. */
  checkable: number;
  /** Detected nodes this file talks about. */
  mapped: Set<string>;
  liveFlows: string[];
}

/** One resolved end of a declaration. `id` without `ok` is a placeholder for something not in the code. */
type End = { ok: true; id: string; partial?: string } | { ok: false; id?: string; message: string };

/** Says which names were only matched by a part of them, so a wrong guess can be seen. */
const partialNote = (ends: readonly End[]) => {
  const notes = ends.flatMap((e) => (e.ok && e.partial ? [e.partial] : []));
  return notes.length ? ` [${notes.join('; ')}]` : '';
};

const linkLabel = (d: LinkDecl) => `${d.from?.text ?? '?'} -> ${d.to?.text ?? '?'}${d.kind ? ` (${d.kind})` : ''}${d.optional ? ' [optional]' : ''}`;
const flowLabel = (f: FlowDecl) => `flow "${f.name}": ${f.steps.map((s) => s.text).join(' -> ')}`;

export class MapCheck {
  private readonly graph: SystemGraph;
  private readonly detected: SystemLink[];
  private readonly byId: Map<string, SystemLink>;
  private readonly entities: Set<string>;
  private readonly files = new Map<string, FileState>();
  /** Detected links that satisfy some declaration. */
  private readonly covered = new Set<string>();

  constructor(
    private readonly ctx: PackContext,
    private readonly emit: PackEmitter,
    private readonly system: SystemSnapshot,
  ) {
    this.detected = system.links.filter((l) => l.pack !== MAP_PACK && l.kind !== PROBE_KIND);
    this.byId = new Map(this.detected.map((l) => [l.id, l]));
    this.graph = new SystemGraph(
      system.nodes.filter((n) => n.pack !== MAP_PACK),
      this.detected,
    );
    this.entities = new Set(ctx.model.entities.map((e) => e.id));
  }

  run(maps: readonly MapFileDecl[], directives: readonly DirectiveFile[]): void {
    for (const map of maps) this.mapFile(map);
    const owners = new Map(this.system.links.filter((l) => l.kind === PROBE_KIND).map((l) => [l.to, l.from]));
    for (const file of directives) this.directiveFile(file, owners);
    this.strict();
    this.fileNodes();
  }

  // -- plumbing -------------------------------------------------------------------------------

  private state(file: string): FileState {
    let s = this.files.get(file);
    if (!s) this.files.set(file, (s = { file, strict: false, results: [], verdicts: [], checkable: 0, mapped: new Set(), liveFlows: [] }));
    return s;
  }

  private issue(kind: string, severity: IssueSeverity, message: string, at: Evidence, target: string, node: string): void {
    this.emit.issue({ kind: `${MAP_PACK}/${kind}`, severity, message, file: at.file, line: at.line, col: at.col, text: at.text, target, node });
  }

  private verdict(file: FileState, at: Evidence, label: string, status: MapStatus, message: string, unchecked = false): void {
    file.results.push({ line: at.line, label, status, message, ...(unchecked ? { unchecked } : {}) });
    file.verdicts.push(status);
  }

  /** Something that could not be read: a failed assertion of its own when a whole declaration is lost, else a warning. */
  private problem(file: FileState, p: Problem): void {
    this.issue('unparsable', 'warn', p.message, p.evidence, p.evidence.text, FILE_NODE_PREFIX + file.file);
    file.results.push(
      p.fails
        ? { line: p.evidence.line, label: 'unreadable', status: 'fail', message: p.message, unchecked: true }
        : { line: p.evidence.line, label: 'warning', status: 'warn', message: p.message },
    );
  }

  private unresolved(file: FileState, r: Extract<Resolution, { message: string }>, at: Evidence, written: string, node = FILE_NODE_PREFIX + file.file): void {
    if (r.why === 'ambiguous') this.issue('ambiguous-ref', 'warn', r.message, at, written, node);
    else this.issue('unknown-node', 'error', r.message, at, written, node);
  }

  /** A node for something declared under "nodes" that the code does not have, so the gap can be seen. */
  private planned(file: FileState, decl: NodeDecl, locals: ReadonlyMap<string, NodeDecl>): string {
    const kind = decl.kind ?? 'app';
    const parent = decl.parent ? this.graph.resolve(decl.parent.text, locals).id : undefined;
    return this.emit.node({
      id: `${MAP_PACK}:${kind}:${decl.key}`,
      kind,
      name: decl.name ?? decl.key,
      parent,
      file: file.file,
      line: decl.evidence.line,
      attrs: { planned: true },
      tags: ['missing'],
    });
  }

  private end(file: FileState, ref: Ref, locals: ReadonlyMap<string, NodeDecl>): End {
    const r = this.graph.resolve(ref.text, locals);
    if (r.id !== undefined) {
      file.mapped.add(r.id);
      return { ok: true, id: r.id, partial: r.how === 'substring' ? `"${ref.text}" read as ${this.graph.nameOf(r.id)}, a partial name match` : undefined };
    }
    this.unresolved(file, r, ref.evidence, ref.text);
    return { ok: false, message: r.message, id: r.planned ? this.planned(file, r.planned, locals) : undefined };
  }

  private match(from: string, to: string, kind: string | undefined): SystemLink[] {
    const found = kind === 'reaches' ? this.graph.path(from, to) : this.graph.direct(from, to, kind ? [kind] : undefined);
    for (const l of found) this.covered.add(l.id);
    return found;
  }

  private evidenceOfMatch(found: readonly SystemLink[], kind: string | undefined): string {
    const shown = kind === 'reaches' ? found : found.slice(0, 1);
    const hops = shown.map((l) => {
      const at = l.evidence[0];
      return `${l.kind} ${this.graph.nameOf(l.from)} -> ${this.graph.nameOf(l.to)} (${at.file}:${at.line}${l.confidence === 'inferred' ? ', inferred' : ''})`;
    });
    const more = found.length - shown.length;
    return `found ${hops.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  }

  /** The declared link itself. When the code already has this exact link, the two merge. */
  private declare(kind: string, from: string, to: string, at: Evidence, status: 'confirmed' | 'missing', extra: { note?: string; optional?: boolean; live?: Live; anyKind?: boolean; guessed?: boolean }): void {
    const attrs: Record<string, AttrValue> = { intended: true, status };
    if (extra.note) attrs.note = extra.note;
    if (extra.optional) attrs.optional = true;
    if (extra.anyKind) attrs.anyKind = true;
    if (extra.live) {
      attrs.live = true;
      if (extra.live.within) attrs.liveWithin = extra.live.within;
      if (extra.live.minCount) attrs.liveMinCount = extra.live.minCount;
    }
    // a heuristic link stays marked as one: being declared does not make the detection any more certain,
    // and an end found by part of its name is a guess about what the map meant
    const confidence = this.byId.get(`${kind}|${from}|${to}`)?.confidence ?? (extra.guessed ? 'inferred' : 'declared');
    this.emit.link({ kind, from, to, evidence: [at], confidence, attrs });
    if (kind === ANY_KIND_LINK) this.emit.linkStyle(ANY_KIND_LINK, { label: 'reaches', description: 'A connection the user map expects, by any route' });
  }

  // -- map files ------------------------------------------------------------------------------

  private mapFile(map: MapFileDecl): void {
    const file = this.state(map.file);
    for (const p of map.problems) this.problem(file, p);
    for (const block of map.blocks) this.block(file, block);

    const routerDir = this.routerDir(map.file);
    if (routerDir !== undefined) {
      const message = `This map file is inside the routing folder ${routerDir}, so it would be built as a route and shipped. Move it out.`;
      this.issue('in-router-dir', 'error', message, this.ctx.evidenceAtLine(map.file, 1, 1), routerDir, FILE_NODE_PREFIX + map.file);
      file.results.push({ line: 1, label: 'location', status: 'fail', message, unchecked: true });
    }

    const nonePass = !file.verdicts.includes('pass');
    if (file.checkable === 0 || nonePass) {
      const failed = file.results.some((r) => r.status === 'fail');
      const message =
        file.checkable === 0
          ? failed
            ? 'None of the connections this map declares can be checked: see the other problems reported for it.'
            : 'This map declares no connection that can be checked: list links ({ from, to }) or flows.'
          : file.verdicts.includes('fail')
            ? 'Every connection this map declares is missing from the code.'
            : 'Every connection this map declares is optional and none is in the code, so nothing was tested.';
      this.issue('empty-map', 'error', message, this.ctx.evidenceAtLine(map.file, 1, 1), map.file, FILE_NODE_PREFIX + map.file);
      if (!failed) file.results.push({ line: 1, label: 'map', status: 'fail', message, ...(file.checkable === 0 ? { unchecked: true as const } : {}) });
    }
  }

  private block(file: FileState, block: MapBlock): void {
    if (block.name) file.name ??= block.name;
    if (block.strict) file.strict = true;
    const locals = new Map(block.nodes.map((n) => [n.key, n]));
    for (const link of block.links) this.link(file, link, locals);
    for (const flow of block.flows) this.flow(file, flow, locals);

    // keys nobody uses still say that something exists
    const used = new Set<string>();
    for (const l of block.links) for (const r of [l.from, l.to]) if (r) used.add(r.text);
    for (const f of block.flows) for (const s of f.steps) used.add(s.text);
    for (const n of block.nodes) if (n.parent) used.add(n.parent.text);
    for (const decl of block.nodes) {
      if (used.has(decl.key)) continue;
      const r = this.graph.resolve(decl.key, locals);
      if (r.id !== undefined) {
        file.mapped.add(r.id);
        continue;
      }
      this.unresolved(file, r, decl.evidence, decl.key);
      if (r.planned) this.planned(file, r.planned, locals);
      file.results.push({ line: decl.evidence.line, label: `node "${decl.key}"`, status: 'fail', message: r.message, unchecked: true });
    }
  }

  private link(file: FileState, decl: LinkDecl, locals: ReadonlyMap<string, NodeDecl>): void {
    const label = linkLabel(decl);
    if (decl.unreadable || !decl.from || !decl.to) {
      this.verdict(file, decl.evidence, label, 'fail', decl.unreadable ?? 'Link cannot be checked', true);
      return;
    }
    const from = this.end(file, decl.from, locals);
    const to = this.end(file, decl.to, locals);
    const extra = { note: decl.note, optional: decl.optional, live: decl.live, anyKind: decl.kind === undefined, guessed: !!partialNote([from, to]) };
    const kind = decl.kind ?? ANY_KIND_LINK;
    if (!from.ok || !to.ok) {
      const why = [from, to].flatMap((e) => (e.ok ? [] : [e.message]));
      const declared = from.id !== undefined && to.id !== undefined;
      this.verdict(file, decl.evidence, label, 'fail', why.join('; '), !declared);
      if (from.id !== undefined && to.id !== undefined) this.declare(kind, from.id, to.id, decl.evidence, 'missing', extra);
      return;
    }
    if (from.id === to.id) {
      const message = `Both ends of this link are the same node (${from.id}), so it checks nothing${partialNote([from, to])}`;
      this.issue('unparsable', 'warn', message, decl.evidence, label, FILE_NODE_PREFIX + file.file);
      this.verdict(file, decl.evidence, label, 'fail', message, true);
      return;
    }
    file.checkable++;
    const found = this.match(from.id, to.id, decl.kind);
    if (found.length) {
      this.verdict(file, decl.evidence, label, 'pass', this.evidenceOfMatch(found, decl.kind) + partialNote([from, to]));
    } else {
      const message = `Declared ${decl.kind ? `${decl.kind} ` : ''}link ${decl.from.text} -> ${decl.to.text} has no matching connection in code`;
      this.issue('missing-link', decl.optional ? 'info' : 'error', message, decl.evidence, `${decl.from.text} -> ${decl.to.text}`, FILE_NODE_PREFIX + file.file);
      this.verdict(file, decl.evidence, label, decl.optional ? 'skip' : 'fail', message + partialNote([from, to]));
    }
    this.declare(kind, from.id, to.id, decl.evidence, found.length ? 'confirmed' : 'missing', extra);
  }

  private flow(file: FileState, decl: FlowDecl, locals: ReadonlyMap<string, NodeDecl>): void {
    const label = flowLabel(decl);
    if (decl.unreadable) {
      this.verdict(file, decl.evidence, label, 'fail', decl.unreadable, true);
      return;
    }
    const ends = decl.steps.map((s) => this.end(file, s, locals));
    const why = ends.flatMap((e) => (e.ok ? [] : [e.message]));
    if (why.length) {
      this.verdict(file, decl.evidence, label, 'fail', why.join('; '), true);
      return;
    }
    const ids = ends.map((e) => e.id!);
    file.checkable++;
    if (decl.live) {
      const { within, minCount, correlate } = decl.live;
      file.liveFlows.push(JSON.stringify({ name: decl.name, file: file.file, line: decl.evidence.line, steps: ids, within, minCount, correlate }));
    }

    const kinds = decl.kinds?.filter((k) => k !== 'reaches');
    for (let i = 0; i + 1 < ids.length; i++) {
      const [a, b] = [ids[i], ids[i + 1]];
      let found: SystemLink[] = [];
      if (a !== b) {
        found = !kinds ? this.match(a, b, undefined) : kinds.length ? this.graph.direct(a, b, kinds) : [];
        for (const l of found) this.covered.add(l.id);
        if (!found.length && decl.kinds?.includes('reaches')) found = this.match(a, b, 'reaches');
      }
      if (found.length) continue;
      const step = `step ${i + 1} -> ${i + 2} (${decl.steps[i].text} -> ${decl.steps[i + 1].text})`;
      const reason = a === b ? 'both are the same node' : `no ${decl.kinds ? `${decl.kinds.join(' or ')} ` : ''}connection in code`;
      const message = `Flow "${decl.name}" is broken at ${step}: ${reason}`;
      this.issue('broken-flow', 'error', message, decl.evidence, decl.name, FILE_NODE_PREFIX + file.file);
      this.verdict(file, decl.evidence, label, 'fail', message + partialNote(ends));
      return;
    }
    this.verdict(file, decl.evidence, label, 'pass', `${ids.length === 2 ? 'its one step is' : `all ${ids.length - 1} steps are`} connected${partialNote(ends)}`);
  }

  /** The routing folder a file sits in, if its package has a file-system router. */
  private routerDir(file: string): string | undefined {
    const pkg = this.ctx.packageFor(file);
    const dir = pkg?.dir ?? '';
    const prefix = dir ? `${dir}/` : '';
    const rel = file.slice(prefix.length);
    const routed: string[] = [];
    if (pkg?.deps.includes('expo-router')) routed.push('app/', 'src/app/');
    if (pkg?.deps.includes('next')) routed.push('app/', 'pages/', 'src/app/', 'src/pages/');
    if (pkg?.deps.includes('astro')) routed.push('src/pages/');
    const hit = routed.find((d) => rel.startsWith(d));
    return hit === undefined ? undefined : prefix + hit;
  }

  // -- comment directives ---------------------------------------------------------------------

  private directiveFile(source: DirectiveFile, owners: ReadonlyMap<string, string>): void {
    const file = this.state(source.file);
    for (const p of source.problems) this.problem(file, p);
    for (const d of source.directives) {
      const label = `@lay ${d.kind} ${d.target}`;
      const owner = owners.get(probeTarget(d));
      if (owner === undefined) {
        this.verdict(file, d.evidence, label, 'fail', 'Could not tell which node this comment belongs to', true);
        continue;
      }
      const target = this.graph.resolve(d.target, new Map());
      if (target.id === undefined) {
        this.unresolved(file, target, d.evidence, d.target, owner);
        this.verdict(file, d.evidence, label, 'fail', target.message, true);
        continue;
      }
      if (target.id === owner) {
        const message = `"${d.target}" is the node this comment sits in, so it checks nothing`;
        this.issue('unparsable', 'warn', message, d.evidence, d.target, owner);
        this.verdict(file, d.evidence, label, 'fail', message, true);
        continue;
      }
      const found = this.match(owner, target.id, d.kind);
      const guess = target.how === 'substring' ? ` ["${d.target}" read as ${this.graph.nameOf(target.id)}, a partial name match]` : '';
      if (found.length) {
        this.verdict(file, d.evidence, label, 'pass', this.evidenceOfMatch(found, d.kind) + guess);
      } else {
        const message = `Declared ${d.kind} link ${this.graph.nameOf(owner)} -> ${d.target} has no matching connection in code`;
        this.issue('missing-link', 'error', message, d.evidence, `${d.kind} ${d.target}`, owner);
        this.verdict(file, d.evidence, label, 'fail', message + guess);
      }
      this.declare(d.kind, owner, target.id, d.evidence, found.length ? 'confirmed' : 'missing', { note: d.note, guessed: !!guess });
    }
  }

  // -- strict maps and file nodes ---------------------------------------------------------------

  private strict(): void {
    const reported = new Set<string>();
    for (const file of Array.from(this.files.values()).sort((a, b) => compareStrings(a.file, b.file))) {
      if (!file.strict) continue;
      const mapped = Array.from(file.mapped).sort(compareStrings);
      for (const l of this.detected) {
        if (this.covered.has(l.id) || reported.has(l.id) || STRUCTURAL_KINDS.has(l.kind)) continue;
        // it crosses from one mapped node into another
        const crosses = mapped.some(
          (a) => this.graph.scope(a).has(l.from) && mapped.some((b) => b !== a && !this.graph.scope(b).has(l.from) && this.graph.scope(b).has(l.to)),
        );
        if (!crosses) continue;
        reported.add(l.id);
        const message = `Detected ${l.kind} link ${this.graph.nameOf(l.from)} -> ${this.graph.nameOf(l.to)} is not declared in the strict map ${file.file}`;
        this.issue('undeclared-link', 'warn', message, l.evidence[0], l.id, l.from);
        file.results.push({
          line: 1,
          label: `not declared: ${this.graph.nameOf(l.from)} -> ${this.graph.nameOf(l.to)} (${l.kind})`,
          status: 'warn',
          message: `${message} (${l.evidence[0].file}:${l.evidence[0].line})`,
        });
      }
    }
  }

  private fileNodes(): void {
    for (const file of Array.from(this.files.values()).sort((a, b) => compareStrings(a.file, b.file))) {
      // an unreadable link is both a verdict and a parse problem: say it once
      const results = sortAssertions(file.results.filter((r) => r.status !== 'warn' || !file.results.some((o) => o.status === 'fail' && o.message === r.message)));
      const count = (status: MapStatus) => results.filter((r) => r.status === status).length;
      const attrs: Record<string, AttrValue> = {
        assertions: results.length - count('warn'),
        passed: count('pass'),
        failed: count('fail'),
        skipped: count('skip'),
        results: results.map(encodeAssertion),
      };
      if (file.strict) attrs.strict = true;
      if (file.liveFlows.length) attrs.liveFlows = file.liveFlows;
      this.emit.node({
        id: FILE_NODE_PREFIX + file.file,
        kind: 'config',
        name: file.name ?? file.file,
        file: file.file,
        line: 1,
        entity: this.entities.has(`file:${file.file}`) ? `file:${file.file}` : undefined,
        attrs,
      });
    }
  }
}
