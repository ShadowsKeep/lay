/**
 * The user map pack: the intended architecture, written in lay.ts / *.lay.ts files (npm "lay-map") and
 * "@lay <kind> <target>" comments, checked against what the other packs detected. See docs/USER-MAP.md.
 */
import { definePack, type PackContext } from '../../types.js';
import { MapCheck, PROBE_KIND, probeTarget } from './check.js';
import { type DirectiveFile, MAP_FILE_GLOBS, type MapFileDecl, readDirectives, readMapFile } from './parse.js';
import { MAP_PACK } from './report.js';

export { mapTestReport } from './report.js';

interface Declared {
  maps: MapFileDecl[];
  directives: DirectiveFile[];
}

/** What extract() read, for finalize() of the same run (the runtime gives a pack one context for both). */
const runs = new WeakMap<PackContext, Declared>();

function readMaps(ctx: PackContext): MapFileDecl[] {
  return ctx.glob(MAP_FILE_GLOBS).flatMap((file) => readMapFile(ctx, file) ?? []);
}

export default definePack({
  name: MAP_PACK,
  version: '1.0.0',
  description: 'User map: connections declared in lay.ts files and @lay comments, checked against the code',
  // the comparison happens in finalize(), so these must have finalized first; missing names are ignored
  after: ['compose', 'http', 'env', 'twenty', 'expo-router', 'next', 'astro'],

  detect(ctx) {
    const maps = readMaps(ctx);
    if (maps.length) return { applies: true, reason: maps.length === 1 ? `1 map file: ${maps[0].file}` : `${maps.length} map files, e.g. ${maps[0].file}` };
    const commented = ctx.sourceFiles.find((file) => readDirectives(ctx, file));
    return commented
      ? { applies: true, reason: `@lay comments, e.g. in ${commented}` }
      : { applies: false, reason: 'no lay.ts / *.lay.ts map files and no @lay comments' };
  },

  extract(ctx, emit) {
    const maps = readMaps(ctx);
    const isMap = new Set(maps.map((m) => m.file));
    const directives = ctx.sourceFiles.flatMap((file) => (isMap.has(file) ? [] : (readDirectives(ctx, file) ?? [])));
    for (const file of directives) {
      for (const d of file.directives) emit.linkFromSite({ kind: PROBE_KIND, to: probeTarget(d), site: d.site, evidence: [d.site] });
    }
    runs.set(ctx, { maps, directives });
  },

  finalize(ctx, emit, system) {
    const declared = runs.get(ctx);
    if (declared) new MapCheck(ctx, emit, system).run(declared.maps, declared.directives);
  },
});
