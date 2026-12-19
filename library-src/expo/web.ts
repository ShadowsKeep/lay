/** The web pages an app opens: in a browser tab, in a WebView or by handing the address to the phone. */
import type ts from 'typescript';
import type { Evidence } from '../../src/model/types.js';
import { matchThroughBase } from '../../src/system/packs/http/base.js';
import { type Endpoint, matchEndpoints } from '../../src/system/packs/http/match.js';
import type { Sources } from '../../src/system/packs/http/sources.js';
import { targetOf } from '../../src/system/packs/http/target.js';
import { type Alt, Evaluator, scopeOf } from '../../src/system/packs/http/values.js';
import type { PackContext, PackEmitter, SystemSnapshot } from '../../src/system/types.js';
import type { Ref } from './imports.js';

export interface Opened {
  url: Alt[];
  site: Evidence;
}

const OPENERS = new Set(['expo-web-browser openBrowserAsync', 'expo-web-browser openAuthSessionAsync', 'expo-linking openURL', 'react-native Linking.openURL']);

/** `<WebView source={{ uri }}>`: the address expression. */
function sourceUri(api: typeof ts, node: ts.JsxOpeningLikeElement): ts.Expression | undefined {
  for (const attr of node.attributes.properties) {
    if (!api.isJsxAttribute(attr) || attr.name.getText() !== 'source') continue;
    const value = attr.initializer && api.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined;
    if (!value || !api.isObjectLiteralExpression(value)) return undefined;
    for (const p of value.properties) {
      if (p.name?.getText() !== 'uri') continue;
      if (api.isPropertyAssignment(p)) return p.initializer;
      if (api.isShorthandPropertyAssignment(p)) return p.name;
    }
  }
  return undefined;
}

export function openedPages(ctx: PackContext, sources: Sources, rel: string, sf: ts.SourceFile, ref: (expr: ts.Node) => Ref | undefined): Opened[] {
  const { ts } = ctx;
  const evaluator = new Evaluator(sources);
  const out: Opened[] = [];
  const add = (at: ts.Node, url: ts.Expression) => out.push({ url: evaluator.eval(scopeOf({ rel, sf }), url), site: ctx.evidenceAt(sf, at) });
  ctx.walk(sf, (node) => {
    if (ts.isCallExpression(node) && node.arguments.length) {
      const callee = ref(node.expression);
      if (callee && OPENERS.has(`${callee.module} ${callee.name}`)) add(node, node.arguments[0]);
    } else if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = ref(node.tagName);
      const uri = tag?.module === 'react-native-webview' && (tag.name === 'WebView' || tag.name === 'default') ? sourceUri(ts, node) : undefined;
      if (uri) add(node, uri);
    }
  });
  return out;
}

export function linkPages(ctx: PackContext, emit: PackEmitter, system: SystemSnapshot, pages: readonly Opened[]): void {
  const apiEnv = ctx.options<{ apiEnv?: string[] }>().apiEnv ?? [];
  const isUnder = (nodeId: string, ancestor: string): boolean => {
    const seen = new Set<string>();
    for (let id: string | undefined = nodeId; id !== undefined && !seen.has(id); id = system.node(id)?.parent) {
      if (id === ancestor) return true;
      seen.add(id);
    }
    return false;
  };

  for (const { url, site } of pages) {
    for (const alt of url) {
      const target = targetOf(alt.parts);
      if (!target || target.kind === 'relative') continue;
      const link = (to: string, inferred: boolean, path = target.path) =>
        emit.linkFromSite({ kind: 'http', to, site, confidence: inferred || alt.inferred ? 'inferred' : 'declared', attrs: { method: 'GET', ...(path ? { path } : {}) } });
      /** The one endpoint of `among` that serves the path, if there is exactly one. */
      const route = (among: readonly Endpoint[], inferred: boolean): boolean => {
        if (!target.path) return false;
        const { matches } = matchEndpoints(among, target.path, 'GET', alt.open);
        if (matches.length !== 1) return false;
        link(matches[0].endpoint.nodeId, inferred || !matches[0].literal);
        return true;
      };

      if (target.kind === 'public') {
        // a path alone says nothing about another site: only a route declared for this host counts
        if (route(system.endpoints.filter((e) => e.host?.toLowerCase() === target.host), false)) continue;
        link(emit.node(ctx.service(target.host)), false);
      } else if (target.kind === 'internal') {
        route(system.endpoints.filter((e) => !e.host || e.host.toLowerCase() === target.host), true);
      } else {
        const bound = system.envBindings.get(target.env)?.nodeId;
        if (!bound && !apiEnv.includes(target.env)) continue;
        if (route(system.endpoints.filter((e) => e.baseEnv?.includes(target.env)), false)) continue;
        const reachable = system.endpoints.filter((e) => !e.baseEnv && (bound ? isUnder(e.nodeId, bound) : !e.host));
        const found = target.path
          ? matchThroughBase(ctx, ctx.packageFor(site.file)?.dir ?? '', target.env, alt, target.path, 'GET', reachable, false)
          : undefined;
        if (found?.match) link(found.match.endpoint.nodeId, !bound || !found.match.literal, found.path);
        else if (bound) link(bound, false);
      }
    }
  }
}
