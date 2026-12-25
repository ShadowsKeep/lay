/**
 * Analyzer entry point (contract: docs/DESIGN.md "src/analyze/index.ts").
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Model } from '../model/types.js';
import { type AnalyzeOptions, analyze as analyzeHere } from './incremental.js';
import { ThreadedAnalyzer } from './threaded.js';

export { type AnalyzeOptions, IncrementalAnalyzer, ANALYZER_TOOL_VERSION } from './incremental.js';
export type { TypecheckMode } from './issues.js';

const isOutOfStack = (err: unknown): boolean => err instanceof RangeError && /call stack/i.test(err.message);

/**
 * Reads a project once, in this thread. A project whose files import each other in a very long line needs a bigger
 * stack than this thread has: it is read again on a thread that has one. Where that thread's file is not there
 * (running from source), the error stays.
 */
export async function analyze(options: AnalyzeOptions): Promise<Model> {
  try {
    return await analyzeHere(options);
  } catch (err) {
    const entry = new URL('./worker.js', import.meta.url);
    if (!isOutOfStack(err) || !existsSync(fileURLToPath(entry))) throw err;
    options.onProgress?.('files import each other in a very long line; reading them again with more room');
    const thread = new ThreadedAnalyzer(options, { isRelevant: () => false }, { entry, hold: true });
    try {
      return await thread.init();
    } finally {
      thread.dispose();
    }
  }
}
