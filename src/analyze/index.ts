/**
 * Analyzer entry point (contract: docs/DESIGN.md "src/analyze/index.ts").
 */
export { type AnalyzeOptions, IncrementalAnalyzer, analyze, ANALYZER_TOOL_VERSION } from './incremental.js';
export type { TypecheckMode } from './issues.js';
