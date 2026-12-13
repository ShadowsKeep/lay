/**
 * Just enough of .astro, .md and .mdx: the frontmatter, the tags with their attributes and positions,
 * and markdown links. Offsets index the whole file, so evidence points at the source. Pure functions.
 */

export interface Frontmatter {
  /** Text between the "---" fences, "" when there are none. */
  code: string;
  /** 1-based file line of the first line of `code`. */
  codeLine: number;
  /** Offset where the body starts. */
  bodyStart: number;
}

export function splitFrontmatter(text: string): Frontmatter {
  const open = /^\uFEFF?\s*?^---[ \t]*\r?\n/m.exec(text);
  if (!open || open.index !== 0) return { code: '', codeLine: 1, bodyStart: 0 };
  const close = /^---[ \t]*(\r?\n|$)/gm;
  close.lastIndex = open[0].length;
  const end = close.exec(text);
  if (!end) return { code: '', codeLine: 1, bodyStart: 0 };
  return {
    code: text.slice(open[0].length, end.index),
    codeLine: open[0].split('\n').length,
    bodyStart: end.index + end[0].length,
  };
}

export interface Attr {
  name: string;
  /** A quoted or unquoted literal. */
  value?: string;
  /** Source of a {expression} or `template` value. */
  expr?: string;
  offset: number;
}

export interface Tag {
  name: string;
  attrs: Attr[];
  offset: number;
}

/** A quote opens a string only where an expression can start: "Don't" in markup is just text. */
function startsString(text: string, i: number): boolean {
  if (text[i] === '`') return true;
  let j = i - 1;
  while (j >= 0 && /\s/.test(text[j])) j--;
  return j < 0 || '(,=:?+&|[{'.includes(text[j]);
}

/** Offset just past the string that opens at `i`. */
function skipString(text: string, i: number): number {
  const quote = text[i];
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === quote) return j + 1;
    else if (quote === '`' && text[j] === '$' && text[j + 1] === '{') j = skipBraces(text, j + 1) - 1;
  }
  return text.length;
}

/** Offset just past the brace that closes the one at `i`. */
function skipBraces(text: string, i: number): number {
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (c === '{') depth++;
    else if (c === '}') {
      if (--depth === 0) return j + 1;
    } else if (c === '/' && text[j + 1] === '*') {
      const end = text.indexOf('*/', j + 2);
      j = end < 0 ? text.length : end + 1;
    } else if ((c === '"' || c === "'" || c === '`') && startsString(text, j)) j = skipString(text, j) - 1;
  }
  return text.length;
}

function readTag(text: string, start: number): { tag: Tag; end: number; selfClosing: boolean } | undefined {
  const name = /^[A-Za-z][A-Za-z0-9_.:-]*/.exec(text.slice(start + 1, start + 100))?.[0];
  if (!name) return undefined;
  let j = start + 1 + name.length;
  if (j < text.length && !/[\s/>]/.test(text[j])) return undefined;
  const tag: Tag = { name, attrs: [], offset: start };
  const space = () => {
    while (j < text.length && /\s/.test(text[j])) j++;
  };
  for (;;) {
    space();
    if (j >= text.length || text[j] === '<') return { tag, end: j, selfClosing: false };
    if (text[j] === '>') return { tag, end: j + 1, selfClosing: false };
    if (text[j] === '/' && text[j + 1] === '>') return { tag, end: j + 2, selfClosing: true };
    if (text[j] === '{') {
      j = skipBraces(text, j);
      continue;
    }
    const attr = /^[^\s=/>{}"'<]+/.exec(text.slice(j, j + 200))?.[0];
    if (!attr) {
      j++;
      continue;
    }
    const entry: Attr = { name: attr, offset: j };
    tag.attrs.push(entry);
    j += attr.length;
    space();
    if (text[j] !== '=') continue;
    j++;
    space();
    if (text[j] === '"' || text[j] === "'") {
      const end = text.indexOf(text[j], j + 1);
      const stop = end < 0 ? text.length : end;
      entry.value = text.slice(j + 1, stop);
      j = stop + 1;
    } else if (text[j] === '{') {
      const end = skipBraces(text, j);
      entry.expr = text.slice(j + 1, end - 1);
      j = end;
    } else if (text[j] === '`') {
      const end = skipString(text, j);
      entry.expr = text.slice(j, end);
      j = end;
    } else {
      const bare = /^[^\s>]+/.exec(text.slice(j, j + 500))?.[0] ?? '';
      entry.value = bare;
      j += bare.length;
    }
  }
}

/**
 * Every opening tag from `from` on, also inside {expressions} when `expressions` (astro, mdx).
 * Comments and the contents of <script> and <style> are skipped.
 */
export function scanTags(text: string, from: number, expressions: boolean): Tag[] {
  const tags: Tag[] = [];
  let depth = 0;
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === '<' && text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      i = end < 0 ? text.length : end + 3;
      continue;
    }
    if (expressions) {
      if (c === '{') depth++;
      else if (c === '}') depth = Math.max(0, depth - 1);
      else if (depth > 0 && c === '/' && text[i + 1] === '*') {
        const end = text.indexOf('*/', i + 2);
        i = end < 0 ? text.length : end + 2;
        continue;
      } else if (depth > 0 && c === '/' && text[i + 1] === '/' && text[i - 1] !== ':') {
        const end = text.indexOf('\n', i);
        i = end < 0 ? text.length : end;
        continue;
      } else if (depth > 0 && (c === '"' || c === "'" || c === '`') && startsString(text, i)) {
        i = skipString(text, i);
        continue;
      }
    }
    if (c === '<') {
      const read = readTag(text, i);
      if (read) {
        tags.push(read.tag);
        i = read.end;
        if (!read.selfClosing && /^(script|style)$/.test(read.tag.name)) {
          const end = text.indexOf(`</${read.tag.name}`, i);
          i = end < 0 ? text.length : end;
        }
        continue;
      }
    }
    i++;
  }
  return tags;
}

/** Markdown with code blocks, inline code and comments blanked; same length and line breaks. */
export function maskMarkdown(text: string): string {
  const blank = (s: string) => s.replace(/[^\r\n]/g, ' ');
  return text
    .replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(^[ \t]*\2[^\n]*$|(?![\s\S]))/gm, blank)
    .replace(/(`+)(?:(?!\1)[^\n])+\1/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank);
}

export interface MarkdownLink {
  href: string;
  offset: number;
}

/** Inline links and reference definitions of masked markdown; images are not links. */
export function markdownLinks(masked: string, from: number): MarkdownLink[] {
  const out: MarkdownLink[] = [];
  const inline = /(!?)\[(?:[^[\]]|\[[^[\]]*\])*\]\(\s*<?([^()\s>]*(?:\([^()\s]*\))?[^()\s>]*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  const reference = /^[ \t]{0,3}\[[^\]^]+\]:[ \t]*<?([^\s>]+)>?/gm;
  inline.lastIndex = reference.lastIndex = from;
  for (let m = inline.exec(masked); m; m = inline.exec(masked)) if (!m[1] && m[2]) out.push({ href: m[2], offset: m.index });
  for (let m = reference.exec(masked); m; m = reference.exec(masked)) out.push({ href: m[1], offset: m.index + m[0].indexOf('[') });
  return out.sort((a, b) => a.offset - b.offset);
}
