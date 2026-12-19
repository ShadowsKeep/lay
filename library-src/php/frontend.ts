/** `route('name')` in the JavaScript of a Laravel app (Ziggy). */
import type { Evidence } from '../../src/model/types.js';
import type { PackContext } from '../../src/system/types.js';
import type { App } from './project.js';

export interface FrontUse {
  rel: string;
  name: string;
  site: Evidence;
  /** The route is handed to a call that sends something, not to one that shows a page. */
  sends: boolean;
}

const SENDERS = /(^|\.)(fetch|axios|post|put|patch|delete|submit|request)$/;

export const usesZiggy = (ctx: PackContext, app: App): boolean => app.require.has('tightenco/ziggy') || ctx.packages.some((p) => p.dir === app.dir && p.deps.includes('ziggy-js'));

/** Every route('...') written in the app's scripts, in file order. */
export function frontRoutes(ctx: PackContext, app: App, ownedBy: (rel: string) => boolean): FrontUse[] {
  const prefix = app.dir ? `${app.dir}/` : '';
  const out: FrontUse[] = [];
  const inModel = new Set(ctx.sourceFiles);
  for (const rel of ctx.glob(`${prefix}resources/**/*.{ts,tsx,js,jsx,mjs,vue,svelte}`)) {
    if (!ownedBy(rel)) continue;
    const text = ctx.readText(rel);
    if (!text || !text.includes('route(')) continue;
    if (/\.(vue|svelte)$/.test(rel)) scanText(ctx, rel, text, out);
    else if (inModel.has(rel) || /\.[cm]?[jt]sx?$/.test(rel)) scanSyntax(ctx, rel, out);
  }
  return out;
}

function scanText(ctx: PackContext, rel: string, text: string, out: FrontUse[]): void {
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    for (const match of line.matchAll(/(?<![\w.$])route\(\s*(['"])([\w.:-]+)\1/g)) {
      const before = line.slice(0, match.index);
      out.push({ rel, name: match[2]!, site: ctx.evidenceAtLine(rel, index + 1, match.index! + 1), sends: /(fetch|axios[.\w]*|\.(post|put|patch|delete|submit))\s*\(\s*$/.test(before) });
    }
  });
}

function scanSyntax(ctx: PackContext, rel: string, out: FrontUse[]): void {
  const sf = ctx.ast(rel);
  if (!sf) return;
  const ts = ctx.ts;
  ctx.walk(sf, (node) => {
    if (!ts.isCallExpression(node) || ctx.calleeText(node) !== 'route') return;
    const first = node.arguments[0];
    const name = first && ctx.staticString(sf, first);
    if (!name || name.includes('*') || name.includes('${')) return;
    let sends = false;
    for (let at = node.parent; at && !ts.isBlock(at) && !ts.isSourceFile(at); at = at.parent) {
      if (ts.isCallExpression(at) && SENDERS.test(ctx.calleeText(at))) sends = true;
      // axios({ url: route('x') })
      if (ts.isFunctionLike(at)) break;
    }
    out.push({ rel, name, site: ctx.evidenceAt(sf, node), sends });
  });
}
