/**
 * ELK runner for the System view: one lazily created instance of the bundled build (main thread).
 * System graphs are small (tens to a few hundred nodes), so no worker is needed; ELK is fetched when
 * the first layout asks for it.
 */
import type { ElkNode } from 'elkjs/lib/elk-api';
import { loadElk } from '../elk-load';
import type { ElkRunner } from './layout';

type Engine = { layout(graph: ElkNode): Promise<unknown> };

let engine: Promise<Engine> | undefined;

function load(): Promise<Engine> {
  if (!engine) {
    engine = loadElk<new () => Engine>('elk.bundled.js').then((Ctor) => new Ctor());
    // A failed load must not poison later attempts.
    engine.catch(() => {
      engine = undefined;
    });
  }
  return engine;
}

export const runSystemElk: ElkRunner = async (graph) => {
  const elk = await load();
  // Let the "laying out" state paint before the synchronous work starts.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return (await elk.layout(graph)) as ElkNode;
};
