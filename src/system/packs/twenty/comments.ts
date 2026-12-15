/**
 * "What for": the comment a developer left next to a piece of code, and nothing else. Never composed,
 * never guessed: with no comment the answer is undefined.
 */
import type ts from 'typescript';

const MAX = 160;
/** Tool directives are not explanations. */
const DIRECTIVE = /^(eslint|tslint|biome|prettier|istanbul|c8\b|@ts-|region\b|endregion\b)/i;

const clip = (s: string): string => (s.length > MAX ? `${s.slice(0, MAX - 1)}…` : s);

type T = typeof ts;

/** The statement a node belongs to: the nearest ancestor that sits directly in a block or file. */
function statementOf(t: T, node: ts.Node): ts.Node | undefined {
  for (let n: ts.Node = node; n.parent; n = n.parent) {
    const p = n.parent;
    if (t.isBlock(p) || t.isSourceFile(p) || t.isModuleBlock(p) || t.isCaseClause(p) || t.isDefaultClause(p)) return n;
  }
  return undefined;
}

/** Plain text of one comment; for a block comment, up to the first `@tag` line. */
function textOf(t: T, sf: ts.SourceFile, r: ts.CommentRange): string {
  const raw = sf.text.slice(r.pos, r.end);
  if (r.kind === t.SyntaxKind.SingleLineCommentTrivia) return raw.replace(/^\/\/+\s?/, '').trim();
  const lines = raw
    .replace(/^\/\*+/, '')
    .replace(/\*+\/$/, '')
    .split('\n')
    .map((l) => l.replace(/^\s*\*+\s?/, '').trim());
  const stop = lines.findIndex((l) => l.startsWith('@'));
  return lines
    .slice(0, stop < 0 ? undefined : stop)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const line = (sf: ts.SourceFile, pos: number): number => sf.getLineAndCharacterOfPosition(pos).line;

/** The comment block right above a statement: consecutive `//` lines joined, or the last block comment. */
function above(t: T, sf: ts.SourceFile, stmt: ts.Node): { text: string; doc: boolean } | undefined {
  const ranges = (t.getLeadingCommentRanges(sf.text, stmt.getFullStart()) ?? []).filter((r) => !DIRECTIVE.test(textOf(t, sf, r)));
  const last = ranges[ranges.length - 1];
  if (!last) return undefined;
  const single = last.kind === t.SyntaxKind.SingleLineCommentTrivia;
  const chunk = [last];
  if (single) {
    for (let i = ranges.length - 2; i >= 0; i--) {
      const prev = ranges[i];
      if (prev.kind !== t.SyntaxKind.SingleLineCommentTrivia || line(sf, prev.end) + 1 !== line(sf, chunk[0].pos)) break;
      chunk.unshift(prev);
    }
  }
  const text = chunk.map((r) => textOf(t, sf, r)).filter(Boolean).join(' ');
  return text ? { text, doc: !single && sf.text.startsWith('/**', last.pos) } : undefined;
}

/** A comment on the same line as the end of the statement. */
function after(t: T, sf: ts.SourceFile, stmt: ts.Node): string | undefined {
  const end = stmt.getEnd();
  for (const r of t.getTrailingCommentRanges(sf.text, end) ?? []) {
    if (line(sf, r.pos) !== line(sf, end)) continue;
    const text = textOf(t, sf, r);
    if (text && !DIRECTIVE.test(text)) return text;
  }
  return undefined;
}

const firstSentence = (s: string): string => /^.*?[.!?](?=\s|$)/.exec(s)?.[0] ?? s;

/**
 * The comment above the statement that holds `node`, else a comment at the end of its line, else the
 * first sentence of the doc comment of the nearest enclosing function that has one.
 */
export function purposeOf(t: T, sf: ts.SourceFile, node: ts.Node): string | undefined {
  const stmt = statementOf(t, node);
  if (stmt) {
    const near = above(t, sf, stmt)?.text ?? after(t, sf, stmt);
    if (near) return clip(near);
  }
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (!t.isFunctionLike(n)) continue;
    const holder = statementOf(t, n);
    const doc = holder && above(t, sf, holder);
    if (doc?.doc) return clip(firstSentence(doc.text));
  }
  return undefined;
}
