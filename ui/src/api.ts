/**
 * Typed client for the lay HTTP API (docs/DESIGN.md "HTTP API").
 * Ids always travel as URL-encoded query params. Non-2xx responses throw ApiRequestError
 * carrying the server's `{ error }` message.
 */
import type {
  AggregateGraph,
  AggregateRequest,
  Cycle,
  EdgeDetail,
  EntityDetail,
  FlowNode,
  IssuesResponse,
  MetaResponse,
  ModelDiff,
  OpenRequest,
  PathResult,
  RelationDetail,
  SearchHit,
  SourceExcerpt,
  Summary,
  TableResult,
  TableSortKey,
  TreeNode,
} from '../../src/model/api';
import type { EntityId, EntityKind, IssueKind, IssueSeverity, RelationKind } from '../../src/model/types';
import type { SecurityAnswer } from '../../src/security/types';
import { NO_ANSWER } from './util';

export const API_BASE = '/api';

export class ApiRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
  }
}

export type QueryValue = string | number | boolean | readonly string[] | undefined | null;

/**
 * Build a query string. Skips undefined/null/'' and empty arrays; arrays are comma-joined;
 * booleans are 'true'/'false'. Keys keep insertion order. Returns '' or '?a=1&b=2'.
 */
export function qs(params: Record<string, QueryValue>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    let s: string;
    if (Array.isArray(value)) {
      if (!value.length) continue;
      s = value.join(',');
    } else if (typeof value === 'boolean') {
      s = value ? 'true' : 'false';
    } else {
      s = String(value);
    }
    if (s === '') continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(s)}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: { Accept: 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new ApiRequestError(0, NO_ANSWER);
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
        : `${res.status} ${res.statusText || 'error'}${text && !parsed ? `: ${text.slice(0, 200)}` : ''}`;
    throw new ApiRequestError(res.status, msg);
  }
  if (!parsed) throw new ApiRequestError(res.status, `invalid JSON from ${path.split('?')[0]}`);
  return body as T;
}

export interface EdgeFilter {
  kinds?: readonly RelationKind[];
  externals?: boolean;
  hideTests?: boolean;
  /** The Map's limit on drawn parts (0 = none): the edge is lifted onto the same parts the Map drew. */
  maxNodes?: number;
  /**
   * The Map's expanded set. When given (even empty) it is always sent, so the server lifts
   * relations onto exactly the frontier that drew the edge (`total` matches the edge weight).
   */
  expanded?: readonly EntityId[];
  /** Aggregate root of that frontier (omit for the server default). */
  root?: EntityId;
}

/** GET /api/edge path. `expanded` is sent even when empty: its presence selects exact-frontier mode. */
export function edgePath(from: EntityId, to: EntityId, f: EdgeFilter): string {
  let q = qs({ from, to, kinds: f.kinds, externals: f.externals, hideTests: f.hideTests, maxNodes: f.maxNodes });
  if (f.expanded) {
    const v = `expanded=${encodeURIComponent(f.expanded.join(','))}`;
    q = q ? `${q}&${v}` : `?${v}`;
  }
  if (f.root) q += `${q ? '&' : '?'}root=${encodeURIComponent(f.root)}`;
  return `/edge${q}`;
}

export interface IssuesQuery {
  /** Never pass an empty list to mean "none": an empty / missing filter means "all". */
  severity?: readonly IssueSeverity[];
  kind?: readonly IssueKind[];
  /** Subtree entity id. */
  scope?: EntityId;
  q?: string;
  limit?: number;
  offset?: number;
}

/** GET /api/issues path. */
export function issuesPath(q: IssuesQuery): string {
  return `/issues${qs({
    severity: q.severity,
    kind: q.kind,
    scope: q.scope,
    q: q.q,
    limit: q.limit,
    offset: q.offset,
  })}`;
}

export interface TableQuery {
  kind?: EntityKind | 'symbol' | 'structure';
  parent?: EntityId;
  sort?: TableSortKey;
  dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  q?: string;
}

export const api = {
  meta(): Promise<MetaResponse> {
    return request('/meta');
  },
  /** What the Security page shows, or, with the path of a button, what is true after it. */
  security(button = '', body?: object): Promise<SecurityAnswer> {
    return request(`/security${button}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  },
  tree(id?: EntityId): Promise<TreeNode[]> {
    return request(`/tree${qs({ id })}`);
  },
  entity(id: EntityId): Promise<EntityDetail> {
    return request(`/entity${qs({ id })}`);
  },
  relation(id: string): Promise<RelationDetail> {
    return request(`/relation${qs({ id })}`);
  },
  search(q: string, opts?: { kinds?: readonly EntityKind[]; limit?: number }): Promise<SearchHit[]> {
    return request(`/search${qs({ q, kinds: opts?.kinds, limit: opts?.limit })}`);
  },
  aggregate(req: AggregateRequest): Promise<AggregateGraph> {
    return request('/aggregate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
  },
  /** Inside VS Code only: its browser does not follow a vscode: link. */
  open(at: OpenRequest): Promise<unknown> {
    return request('/open', { method: 'POST', body: JSON.stringify(at) });
  },
  edge(from: EntityId, to: EntityId, f: EdgeFilter): Promise<EdgeDetail> {
    return request(edgePath(from, to, f));
  },
  issues(q: IssuesQuery): Promise<IssuesResponse> {
    return request(issuesPath(q));
  },
  flow(id: EntityId, direction: 'out' | 'in', kinds?: readonly RelationKind[], depth?: number): Promise<FlowNode> {
    return request(`/flow${qs({ id, direction, kinds, depth })}`);
  },
  path(from: EntityId, to: EntityId, kinds?: readonly RelationKind[]): Promise<PathResult> {
    return request(`/path${qs({ from, to, kinds })}`);
  },
  summary(id: EntityId): Promise<Summary> {
    return request(`/summary${qs({ id })}`);
  },
  table(q: TableQuery): Promise<TableResult> {
    return request(
      `/table${qs({
        kind: q.kind,
        parent: q.parent,
        sort: q.sort,
        dir: q.dir,
        limit: q.limit,
        offset: q.offset,
        q: q.q,
      })}`,
    );
  },
  cycles(): Promise<Cycle[]> {
    return request('/cycles');
  },
  source(file: string, line: number, context = 6): Promise<SourceExcerpt> {
    return request(`/source${qs({ file, line, context })}`);
  },
  /** null when the server has no baseline (an older server answers 404). */
  async diff(): Promise<ModelDiff | null> {
    try {
      return await request<ModelDiff | null>('/diff?none=1');
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) return null;
      throw e;
    }
  },
};

/** The SSE endpoint (EventSource needs a URL, not a fetch). `page`: somebody looks, unlike a program that listens. */
export const EVENTS_URL = `${API_BASE}/events?page`;
