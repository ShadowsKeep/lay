/**
 * The user map's verdict, read back from a SystemModel: what `lay test` prints. Pure.
 *
 * The map pack stores one result per assertion on the "map:file:<path>" node of the file that declares it
 * (attrs.results, JSON strings), so the report does not depend on how links merged.
 */
import { compareStrings } from '../../../model/types.js';
import type { SystemModel, SystemNode } from '../../types.js';

export const MAP_PACK = 'map';
export const FILE_NODE_PREFIX = 'map:file:';

/** 'warn' is something to read (a strict map's undeclared link, an ignored setting): it neither passes nor fails. */
export type MapStatus = 'pass' | 'fail' | 'skip' | 'warn';

export interface MapAssertion {
  line: number;
  label: string;
  status: MapStatus;
  message?: string;
  /** The declaration never became a check (unreadable, unknown name, shipped as a route), so a live run cannot test it either. */
  unchecked?: true;
}

export interface MapTestFile {
  file: string;
  /** Sorted by line, then label. */
  assertions: MapAssertion[];
  passed: number;
  failed: number;
}

export interface MapTestReport {
  /** Sorted by path: map files and source files with "@lay" comments. */
  files: MapTestFile[];
  passed: number;
  /** Never 0 when the run must not count as green (no map files, or the map pack failed). */
  failed: number;
  noMapFiles: boolean;
}

export function sortAssertions(list: MapAssertion[]): MapAssertion[] {
  return list.sort((a, b) => a.line - b.line || compareStrings(a.label, b.label) || compareStrings(a.status, b.status) || compareStrings(a.message ?? '', b.message ?? ''));
}

export function encodeAssertion(a: MapAssertion): string {
  const { line, label, status, message, unchecked } = a;
  // key order is fixed, so the same map always gives the same model
  return JSON.stringify({ line, label, status, ...(message === undefined ? {} : { message }), ...(unchecked ? { unchecked } : {}) });
}

function assertionsOf(node: SystemNode): MapAssertion[] {
  const raw = node.attrs?.results;
  if (!Array.isArray(raw)) return [];
  return raw.map((s) => JSON.parse(s) as MapAssertion);
}

function fileReport(file: string, assertions: MapAssertion[]): MapTestFile {
  return {
    file,
    assertions: sortAssertions(assertions),
    passed: assertions.filter((a) => a.status === 'pass').length,
    failed: assertions.filter((a) => a.status === 'fail').length,
  };
}

export function mapTestReport(system: SystemModel): MapTestReport {
  const files = system.nodes
    .filter((n) => n.pack === MAP_PACK && n.id.startsWith(FILE_NODE_PREFIX))
    .map((n) => fileReport(n.file ?? n.id.slice(FILE_NODE_PREFIX.length), assertionsOf(n)))
    .sort((a, b) => compareStrings(a.file, b.file));
  const noMapFiles = files.length === 0;
  const error = system.packs.find((p) => p.name === MAP_PACK && p.error)?.error;
  if (error) files.push(fileReport('(map pack)', [{ line: 1, label: 'map pack', status: 'fail', message: error }]));
  const sum = (key: 'passed' | 'failed') => files.reduce((n, f) => n + f[key], 0);
  return {
    files,
    passed: sum('passed'),
    failed: noMapFiles && !error ? 1 : sum('failed'),
    noMapFiles: noMapFiles && !error,
  };
}
