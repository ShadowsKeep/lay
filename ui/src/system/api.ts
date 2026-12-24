/**
 * System view client: GET /api/system?wait=0 (the whole SystemModel: the last one at once, waited for only when
 * there is none) and GET /api/system/node?id= (detail).
 * Self-contained on purpose (no dependency on ui/src/api.ts or the app store) so the view can be
 * mounted anywhere. Types are imported type-only from the System contract (src/system/types.ts).
 */
import type { SystemModel, SystemNodeDetail } from '../../../src/system/types';
import { localNodeDetail } from './graph';

export const SYSTEM_API_BASE = '/api';

export class SystemApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'SystemApiError';
    this.status = status;
  }
}

/** One source excerpt (same shape as GET /api/source in src/model/api.ts SourceExcerpt). */
export interface SourceLines {
  file: string;
  absPath: string;
  startLine: number;
  lines: string[];
  highlight: number;
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${SYSTEM_API_BASE}${path}`, { headers: { Accept: 'application/json' }, signal });
  } catch (e) {
    throw new SystemApiError(0, `network error: ${e instanceof Error ? e.message : String(e)}`);
  }
  const text = await res.text();
  let body: unknown;
  let parsed = false;
  if (text) {
    try {
      body = JSON.parse(text);
      parsed = true;
    } catch {
      parsed = false;
    }
  }
  if (!res.ok) {
    const msg =
      parsed && body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `${res.status} ${res.statusText || 'error'}`;
    throw new SystemApiError(res.status, msg);
  }
  if (!parsed) throw new SystemApiError(res.status, `invalid JSON from ${path.split('?')[0]}`);
  return body as T;
}

/** Defensive normalisation: a partial/old payload must not crash the view. */
export function normalizeSystemModel(raw: unknown): SystemModel {
  const m = (raw && typeof raw === 'object' ? raw : {}) as Partial<SystemModel>;
  return {
    version: 1,
    generatedAt: typeof m.generatedAt === 'string' ? m.generatedAt : '',
    root: typeof m.root === 'string' ? m.root : '',
    rootName: typeof m.rootName === 'string' ? m.rootName : '',
    packs: Array.isArray(m.packs) ? m.packs : [],
    nodes: Array.isArray(m.nodes) ? m.nodes.filter((n) => n && typeof n.id === 'string') : [],
    links: Array.isArray(m.links)
      ? m.links
          .filter((l) => l && typeof l.from === 'string' && typeof l.to === 'string')
          .map((l) => ({ ...l, evidence: Array.isArray(l.evidence) ? l.evidence : [] }))
      : [],
    issues: Array.isArray(m.issues) ? m.issues : [],
    styles: {
      nodes: (m.styles && m.styles.nodes) || {},
      links: (m.styles && m.styles.links) || {},
    },
  };
}

export const systemApi = {
  async model(signal?: AbortSignal): Promise<SystemModel> {
    return normalizeSystemModel(await getJson<unknown>('/system?wait=0', signal));
  },
  node(id: string, signal?: AbortSignal): Promise<SystemNodeDetail> {
    return getJson<SystemNodeDetail>(`/system/node?id=${encodeURIComponent(id)}`, signal);
  },
  source(file: string, line: number, context = 5): Promise<SourceLines> {
    return getJson<SourceLines>(
      `/source?file=${encodeURIComponent(file)}&line=${encodeURIComponent(String(line))}&context=${encodeURIComponent(String(context))}`,
    );
  },
};

/**
 * Detail for a node: the server's /api/system/node when it answers, else derived locally from the
 * already-loaded SystemModel (same shape), so the side panel works even against an older server.
 */
export async function fetchNodeDetail(
  model: SystemModel,
  id: string,
  signal?: AbortSignal,
): Promise<{ detail: SystemNodeDetail | undefined; local: boolean }> {
  try {
    const d = await systemApi.node(id, signal);
    if (d && d.node && typeof d.node.id === 'string') return { detail: d, local: false };
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  return { detail: localNodeDetail(model, id), local: true };
}

/**
 * vscode://file/<abs>:<line>:<col> for an evidence site, from the model's absolute root
 * (same encoding as ui/src/util.ts vscodeLink: forward slashes, encodeURI plus '#'/'?').
 */
export function editorHref(root: string, file: string, line?: number, col?: number): string | undefined {
  if (!root || !file) return undefined;
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const abs = `${r}/${file.replace(/\\/g, '/').replace(/^\/+/, '')}`.replace(/^\/+/, '');
  const enc = encodeURI(abs).replace(/#/g, '%23').replace(/\?/g, '%3F');
  let suffix = '';
  if (line && line > 0) {
    suffix = `:${line}`;
    if (col && col > 0) suffix += `:${col}`;
  }
  return `vscode://file/${enc}${suffix}`;
}
