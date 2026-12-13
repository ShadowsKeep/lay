/**
 * A hand-written, realistic lay Model for tests that must not depend on the analyzer.
 *
 * The model describes a small React/TypeScript app ("sample-app") whose source text is
 * spelled out below (`sampleSources()`); every Evidence is derived from those lines, so
 * `evidence.text` is always the trimmed source line and `col` points at the real token.
 *
 * Layout (chunks after the analyzer's collapse rule):
 *   project:.                      sample-app
 *     chunk:src                    src/index.ts (entry)
 *       chunk:src/api              client.ts, users.ts
 *       chunk:src/hooks            useUser.ts
 *       chunk:src/state            store.ts <-> events.ts   (import cycle)
 *       chunk:src/ui/components    "ui/components" (collapsed: src/ui has no files)  Button.tsx, UserCard.tsx
 *     chunk:test                   users.test.ts (tag test)
 *     package:packages/shared      @sample/shared  index.ts (entry)
 *   externals: ext:react, ext:vitest, ext:node:fs (base only)
 *
 * `sampleModelChanged()` is the same app after an edit:
 *   - removed  sym:src/api/client.ts#loadToken (and with it ext:node:fs)
 *   - added    sym:src/api/users.ts#deleteUser, sym:src/hooks/useUser.ts#store
 *   - changed  fetchUser signature (+hash), displayName body (hash), Listener becomes exported,
 *              useUser body (hash)
 *   - new cross-chunk edge: src/hooks -> src/state (useUser.ts imports store.ts, calls Store.setUser)
 *
 * Analyzer issues (Model.issues; every analyzer kind, evidence from the source lines):
 *   both      unresolved-import  UserCard.tsx:4   '../../utils/format'
 *             missing-export     store.ts:2       UserId (from '../api/users')
 *             unresolved-name    UserCard.tsx:16  location;  useUser.ts (line 11 -> 17)  error
 *             missing-member     events.ts:10     this.listeners.add
 *             call-mismatch      index.ts:8       fetchUser(Number(userId))  (TS2345, warn)
 *             undeclared-dependency  users.test.ts:1  vitest (warn)
 *   base      missing-member     client.ts:24     readFileSync(...).strip   (fixed: loadToken is removed)
 *   changed   call-mismatch      users.ts:35      fetchJson(..., { method })  (TS2554, newly broken)
 * Query-derived issues (not stored): import-cycle store <-> events; unused-export loadToken,
 * UserRole (base) / UserRole, deleteUser (changed).
 *
 * Both functions return fresh objects on every call (safe to mutate).
 */
import { createHash } from 'node:crypto';
import type { Entity, EntityId, Evidence, Issue, IssueKind, IssueSeverity, Model, Relation, RelationAttrs, RelationKind, StructureKind, SymbolKind } from '../../src/model/types.js';
import { MODEL_VERSION, compareEvidence, compareIssues, compareStrings, relationId } from '../../src/model/types.js';

export type SampleVariant = 'base' | 'changed';

export const SAMPLE_ROOT = '/fixtures/sample-app';

export const P = {
  CLIENT: 'src/api/client.ts',
  USERS: 'src/api/users.ts',
  USE_USER: 'src/hooks/useUser.ts',
  BUTTON: 'src/ui/components/Button.tsx',
  USER_CARD: 'src/ui/components/UserCard.tsx',
  EVENTS: 'src/state/events.ts',
  STORE: 'src/state/store.ts',
  INDEX: 'src/index.ts',
  SHARED: 'packages/shared/index.ts',
  TEST: 'test/users.test.ts',
} as const;

/** Entity id helpers. */
export const sym = (file: string, qualifiedName: string): EntityId => `sym:${file}#${qualifiedName}`;
export const fileId = (file: string): EntityId => `file:${file}`;
export const ext = (pkg: string): EntityId => `ext:${pkg}`;

function sourcesFor(variant: SampleVariant): Record<string, string[]> {
  const changed = variant === 'changed';
  const src: Record<string, string[]> = {};

  src[P.SHARED] = [
    '/** Formats a display name. */',
    'export function formatName(first: string, last: string): string {',
    '  return `${first} ${last}`.trim();',
    '}',
    '',
    "export const VERSION = '1.0.0';",
  ];

  const client = [
    "import { readFileSync } from 'node:fs';",
    '',
    "export const BASE_URL = 'https://api.example.com';",
    '',
    '/** Error thrown when a request fails. */',
    'export class ApiError extends Error {',
    '  constructor(readonly status: number, message: string) {',
    '    super(message);',
    '  }',
    '',
    '  get isClientError(): boolean {',
    '    return this.status >= 400 && this.status < 500;',
    '  }',
    '}',
    '',
    '/** Fetches JSON from the API. */',
    'export async function fetchJson<T>(path: string): Promise<T> {',
    '  const res = await fetch(BASE_URL + path);',
    '  if (!res.ok) throw new ApiError(res.status, res.statusText);',
    '  return (await res.json()) as T;',
    '}',
    '',
    'export function loadToken(): string {',
    "  return readFileSync('.token', 'utf8').strip();",
    '}',
  ];
  if (changed) {
    client[0] = '// HTTP helpers shared by the API modules.';
    client.length = 21; // loadToken removed
  }
  src[P.CLIENT] = client;

  const users = [
    "import { fetchJson, ApiError } from './client';",
    "import { formatName } from '@sample/shared';",
    '',
    'export enum Role {',
    "  Admin = 'admin',",
    "  Member = 'member',",
    '}',
    '',
    'export type UserRole = `${Role}`;',
    '',
    '/** A user record. */',
    'export interface User {',
    '  id: string;',
    '  firstName: string;',
    '  lastName: string;',
    '  role: Role;',
    '}',
    '',
    '/** Loads one user by id. */',
    'export async function fetchUser(id: string): Promise<User> {',
    '  try {',
    '    return await fetchJson<User>(`/users/${id}`);',
    '  } catch (err) {',
    '    if (err instanceof ApiError && err.isClientError) throw err;',
    "    throw new Error('network');",
    '  }',
    '}',
    '',
    'export function displayName(user: User): string {',
    '  return formatName(user.firstName, user.lastName);',
    '}',
  ];
  if (changed) {
    users[19] = 'export async function fetchUser(id: string, opts?: { signal?: AbortSignal }): Promise<User> {';
    users[29] = '  return formatName(user.firstName, user.lastName).toUpperCase();';
    users.push('', '/** Deletes a user. */', 'export async function deleteUser(id: string): Promise<void> {', "  await fetchJson<void>(`/users/${id}`, { method: 'DELETE' });", '}');
  }
  src[P.USERS] = users;

  src[P.USE_USER] = changed
    ? [
        "import { useEffect, useState } from 'react';",
        "import { fetchUser, type User } from '../api/users';",
        "import { createStore } from '../state/store';",
        '',
        'const store = createStore();',
        '',
        '/** Loads a user, tracks loading state and publishes it to the store. */',
        'export function useUser(id: string): { user?: User; loading: boolean } {',
        '  const [user, setUser] = useState<User>();',
        '  const [loading, setLoading] = useState(true);',
        '  useEffect(() => {',
        '    fetchUser(id).then((u) => {',
        '      setUser(u);',
        '      store.setUser(u);',
        '    }).finally(() => setLoading(false));',
        '  }, [id]);',
        '  return { user, loading, error };',
        '}',
      ]
    : [
        "import { useEffect, useState } from 'react';",
        "import { fetchUser, type User } from '../api/users';",
        '',
        '/** Loads a user and tracks loading state. */',
        'export function useUser(id: string): { user?: User; loading: boolean } {',
        '  const [user, setUser] = useState<User>();',
        '  const [loading, setLoading] = useState(true);',
        '  useEffect(() => {',
        '    fetchUser(id).then(setUser).finally(() => setLoading(false));',
        '  }, [id]);',
        '  return { user, loading, error };',
        '}',
      ];

  src[P.BUTTON] = [
    "import { memo, type ReactNode } from 'react';",
    '',
    'export interface ButtonProps {',
    '  label: string;',
    '  onPress?: () => void;',
    '  icon?: ReactNode;',
    '}',
    '',
    '/** A pressable button. */',
    'export const Button = memo(function Button({ label, onPress }: ButtonProps) {',
    '  return <button onClick={onPress}>{label}</button>;',
    '});',
  ];

  src[P.USER_CARD] = [
    "import { Button } from './Button';",
    "import { useUser } from '../../hooks/useUser';",
    "import { displayName } from '../../api/users';",
    "import { formatDate } from '../../utils/format';",
    'export interface UserCardProps {',
    '  userId: string;',
    '}',
    '',
    "/** Shows a user's name with a refresh button. */",
    'export function UserCard({ userId }: UserCardProps) {',
    '  const { user, loading } = useUser(userId);',
    '  if (loading || !user) return <span>Loading...</span>;',
    '  return (',
    '    <div>',
    '      <h2>{displayName(user)}</h2>',
    '      <Button label="Refresh" onPress={() => location.reload()} />',
    '    </div>',
    '  );',
    '}',
    '',
    'export default UserCard;',
  ];

  src[P.EVENTS] = [
    "import type { Store } from './store';",
    '',
    changed ? 'export type Listener = (store: Store) => void;' : 'type Listener = (store: Store) => void;',
    '',
    '/** Minimal publish/subscribe bus. */',
    'export class EventBus {',
    '  private listeners: Listener[] = [];',
    '',
    '  subscribe(listener: Listener): () => void {',
    '    this.listeners.add(listener);',
    '    return () => this.unsubscribe(listener);',
    '  }',
    '',
    '  unsubscribe(listener: Listener): void {',
    '    this.listeners = this.listeners.filter((l) => l !== listener);',
    '  }',
    '',
    '  protected emit(store: Store): void {',
    '    for (const l of this.listeners) l(store);',
    '  }',
    '}',
  ];

  src[P.STORE] = [
    "import { EventBus } from './events';",
    "import type { User, UserId } from '../api/users';",
    '',
    'export interface Disposable {',
    '  dispose(): void;',
    '}',
    '',
    '/** Holds the current user and notifies subscribers. */',
    'export class Store extends EventBus implements Disposable {',
    '  private user: User | undefined;',
    '',
    '  get current(): User | undefined {',
    '    return this.user;',
    '  }',
    '',
    '  setUser(user: User): void {',
    '    this.user = user;',
    '    this.emit(this);',
    '  }',
    '',
    '  dispose(): void {',
    '    this.user = undefined;',
    '  }',
    '}',
    '',
    'export const createStore = (): Store => new Store();',
  ];

  src[P.INDEX] = [
    "import { createStore } from './state/store';",
    "import { fetchUser } from './api/users';",
    "export { UserCard } from './ui/components/UserCard';",
    '',
    '/** Boots the app: creates the store and loads the first user. */',
    'export async function main(userId: string): Promise<void> {',
    '  const store = createStore();',
    '  const user = await fetchUser(Number(userId));',
    '  store.setUser(user);',
    '}',
  ];

  src[P.TEST] = [
    "import { describe, expect, it } from 'vitest';",
    "import { fetchUser, displayName, Role } from '../src/api/users';",
    '',
    "describe('users', () => {",
    "  it('formats a display name', () => {",
    changed
      ? "    expect(displayName({ id: '1', firstName: 'Ada', lastName: 'Lovelace', role: Role.Admin })).toBe('ADA LOVELACE');"
      : "    expect(displayName({ id: '1', firstName: 'Ada', lastName: 'Lovelace', role: Role.Admin })).toBe('Ada Lovelace');",
    '  });',
    '',
    "  it('exposes fetchUser', () => {",
    "    expect(typeof fetchUser).toBe('function');",
    '  });',
    '});',
  ];

  return src;
}

/** The source lines the sample model was "analyzed" from, keyed by POSIX relative path. */
export function sampleSources(variant: SampleVariant = 'base'): Record<string, string[]> {
  return sourcesFor(variant);
}

function sha12(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 12);
}

interface SymSpec {
  file: string;
  /** Qualified name: "Name" or "Class.method". */
  q: string;
  kind: SymbolKind;
  start: number;
  end: number;
  exported?: boolean;
  signature: string;
  doc?: string;
  tags?: string[];
}

/** [line, needle, nth occurrence of needle on that line (0-based, default 0)] */
type Site = [number, string, number?];

function build(variant: SampleVariant): Model {
  const changed = variant === 'changed';
  const src = sourcesFor(variant);
  const entities: Entity[] = [];
  const relations: Relation[] = [];

  // ---- structure -------------------------------------------------------------------------
  const structure: Array<{ id: EntityId; kind: StructureKind; name: string; file: string; parent?: EntityId }> = [
    { id: 'project:.', kind: 'project', name: 'sample-app', file: '' },
    { id: 'chunk:src', kind: 'chunk', name: 'src', file: 'src', parent: 'project:.' },
    { id: 'chunk:src/api', kind: 'chunk', name: 'api', file: 'src/api', parent: 'chunk:src' },
    { id: 'chunk:src/hooks', kind: 'chunk', name: 'hooks', file: 'src/hooks', parent: 'chunk:src' },
    { id: 'chunk:src/state', kind: 'chunk', name: 'state', file: 'src/state', parent: 'chunk:src' },
    { id: 'chunk:src/ui/components', kind: 'chunk', name: 'ui/components', file: 'src/ui/components', parent: 'chunk:src' },
    { id: 'chunk:test', kind: 'chunk', name: 'test', file: 'test', parent: 'project:.' },
    { id: 'package:packages/shared', kind: 'package', name: '@sample/shared', file: 'packages/shared', parent: 'project:.' },
  ];
  const files: Array<{ path: string; parent: EntityId; tags?: string[] }> = [
    { path: P.INDEX, parent: 'chunk:src', tags: ['entry'] },
    { path: P.CLIENT, parent: 'chunk:src/api' },
    { path: P.USERS, parent: 'chunk:src/api' },
    { path: P.USE_USER, parent: 'chunk:src/hooks' },
    { path: P.STORE, parent: 'chunk:src/state' },
    { path: P.EVENTS, parent: 'chunk:src/state' },
    { path: P.BUTTON, parent: 'chunk:src/ui/components' },
    { path: P.USER_CARD, parent: 'chunk:src/ui/components' },
    { path: P.TEST, parent: 'chunk:test', tags: ['test'] },
    { path: P.SHARED, parent: 'package:packages/shared', tags: ['entry'] },
  ];

  const parentOf = new Map<EntityId, EntityId | undefined>();
  for (const s of structure) parentOf.set(s.id, s.parent);
  const locOf = new Map<EntityId, number>();
  for (const f of files) {
    const loc = src[f.path].length;
    let cur: EntityId | undefined = f.parent;
    while (cur) {
      locOf.set(cur, (locOf.get(cur) ?? 0) + loc);
      cur = parentOf.get(cur);
    }
  }
  for (const s of structure) {
    const e: Entity = { id: s.id, kind: s.kind, name: s.name, file: s.file, loc: locOf.get(s.id) ?? 0 };
    if (s.parent) e.parent = s.parent;
    entities.push(e);
  }
  for (const f of files) {
    const lines = src[f.path];
    const e: Entity = {
      id: fileId(f.path),
      kind: 'file',
      name: f.path.slice(f.path.lastIndexOf('/') + 1),
      parent: f.parent,
      file: f.path,
      hash: sha12(lines.join('\n') + '\n'),
      loc: lines.length,
    };
    if (f.tags) e.tags = [...f.tags].sort(compareStrings);
    entities.push(e);
  }

  // ---- symbols ---------------------------------------------------------------------------
  const syms: SymSpec[] = [
    // packages/shared/index.ts
    { file: P.SHARED, q: 'formatName', kind: 'function', start: 2, end: 4, exported: true, signature: 'function formatName(first: string, last: string): string', doc: 'Formats a display name.' },
    { file: P.SHARED, q: 'VERSION', kind: 'variable', start: 6, end: 6, exported: true, signature: 'const VERSION: "1.0.0"' },
    // src/api/client.ts
    { file: P.CLIENT, q: 'BASE_URL', kind: 'variable', start: 3, end: 3, exported: true, signature: 'const BASE_URL: "https://api.example.com"' },
    { file: P.CLIENT, q: 'ApiError', kind: 'class', start: 6, end: 14, exported: true, signature: 'class ApiError extends Error', doc: 'Error thrown when a request fails.' },
    { file: P.CLIENT, q: 'ApiError.constructor', kind: 'method', start: 7, end: 9, signature: 'constructor(readonly status: number, message: string)' },
    { file: P.CLIENT, q: 'ApiError.isClientError', kind: 'method', start: 11, end: 13, signature: 'get isClientError(): boolean' },
    { file: P.CLIENT, q: 'fetchJson', kind: 'function', start: 17, end: 21, exported: true, signature: 'async function fetchJson<T>(path: string): Promise<T>', doc: 'Fetches JSON from the API.', tags: ['async'] },
    // src/api/users.ts
    { file: P.USERS, q: 'Role', kind: 'enum', start: 4, end: 7, exported: true, signature: 'enum Role' },
    { file: P.USERS, q: 'UserRole', kind: 'type', start: 9, end: 9, exported: true, signature: 'type UserRole = `${Role}`' },
    { file: P.USERS, q: 'User', kind: 'interface', start: 12, end: 17, exported: true, signature: 'interface User', doc: 'A user record.' },
    {
      file: P.USERS,
      q: 'fetchUser',
      kind: 'function',
      start: 20,
      end: 27,
      exported: true,
      signature: changed
        ? 'async function fetchUser(id: string, opts?: { signal?: AbortSignal }): Promise<User>'
        : 'async function fetchUser(id: string): Promise<User>',
      doc: 'Loads one user by id.',
      tags: ['async'],
    },
    { file: P.USERS, q: 'displayName', kind: 'function', start: 29, end: 31, exported: true, signature: 'function displayName(user: User): string' },
    // src/hooks/useUser.ts
    changed
      ? { file: P.USE_USER, q: 'useUser', kind: 'hook', start: 8, end: 18, exported: true, signature: 'function useUser(id: string): { user?: User; loading: boolean }', doc: 'Loads a user, tracks loading state and publishes it to the store.' }
      : { file: P.USE_USER, q: 'useUser', kind: 'hook', start: 5, end: 12, exported: true, signature: 'function useUser(id: string): { user?: User; loading: boolean }', doc: 'Loads a user and tracks loading state.' },
    // src/ui/components/Button.tsx
    { file: P.BUTTON, q: 'ButtonProps', kind: 'interface', start: 3, end: 7, exported: true, signature: 'interface ButtonProps' },
    { file: P.BUTTON, q: 'Button', kind: 'component', start: 10, end: 12, exported: true, signature: 'const Button: React.MemoExoticComponent<({ label, onPress }: ButtonProps) => JSX.Element>', doc: 'A pressable button.' },
    // src/ui/components/UserCard.tsx
    { file: P.USER_CARD, q: 'UserCardProps', kind: 'interface', start: 5, end: 7, exported: true, signature: 'interface UserCardProps' },
    { file: P.USER_CARD, q: 'UserCard', kind: 'component', start: 10, end: 19, exported: true, signature: 'function UserCard({ userId }: UserCardProps)', doc: "Shows a user's name with a refresh button.", tags: ['default-export'] },
    // src/state/events.ts
    { file: P.EVENTS, q: 'Listener', kind: 'type', start: 3, end: 3, exported: changed, signature: 'type Listener = (store: Store) => void' },
    { file: P.EVENTS, q: 'EventBus', kind: 'class', start: 6, end: 21, exported: true, signature: 'class EventBus', doc: 'Minimal publish/subscribe bus.' },
    { file: P.EVENTS, q: 'EventBus.subscribe', kind: 'method', start: 9, end: 12, signature: 'subscribe(listener: Listener): () => void' },
    { file: P.EVENTS, q: 'EventBus.unsubscribe', kind: 'method', start: 14, end: 16, signature: 'unsubscribe(listener: Listener): void' },
    { file: P.EVENTS, q: 'EventBus.emit', kind: 'method', start: 18, end: 20, signature: 'protected emit(store: Store): void' },
    // src/state/store.ts
    { file: P.STORE, q: 'Disposable', kind: 'interface', start: 4, end: 6, exported: true, signature: 'interface Disposable' },
    { file: P.STORE, q: 'Store', kind: 'class', start: 9, end: 24, exported: true, signature: 'class Store extends EventBus implements Disposable', doc: 'Holds the current user and notifies subscribers.' },
    { file: P.STORE, q: 'Store.current', kind: 'method', start: 12, end: 14, signature: 'get current(): User | undefined' },
    { file: P.STORE, q: 'Store.setUser', kind: 'method', start: 16, end: 19, signature: 'setUser(user: User): void' },
    { file: P.STORE, q: 'Store.dispose', kind: 'method', start: 21, end: 23, signature: 'dispose(): void' },
    { file: P.STORE, q: 'createStore', kind: 'function', start: 26, end: 26, exported: true, signature: 'const createStore: () => Store' },
    // src/index.ts
    { file: P.INDEX, q: 'main', kind: 'function', start: 6, end: 10, exported: true, signature: 'async function main(userId: string): Promise<void>', doc: 'Boots the app: creates the store and loads the first user.', tags: ['async'] },
  ];
  if (!changed) {
    syms.push({ file: P.CLIENT, q: 'loadToken', kind: 'function', start: 23, end: 25, exported: true, signature: 'function loadToken(): string' });
  } else {
    syms.push(
      { file: P.USERS, q: 'deleteUser', kind: 'function', start: 34, end: 36, exported: true, signature: 'async function deleteUser(id: string): Promise<void>', doc: 'Deletes a user.', tags: ['async'] },
      { file: P.USE_USER, q: 'store', kind: 'variable', start: 5, end: 5, exported: false, signature: 'const store: Store' },
    );
  }

  for (const s of syms) {
    const lines = src[s.file];
    if (!lines || s.end > lines.length || s.start < 1 || s.end < s.start) throw new Error(`sample-model: bad range for ${s.file}#${s.q}`);
    const dot = s.q.indexOf('.');
    const isMember = dot > 0;
    const startLine = lines[s.start - 1];
    const e: Entity = {
      id: sym(s.file, s.q),
      kind: s.kind,
      name: isMember ? s.q.slice(dot + 1) : s.q,
      parent: isMember ? sym(s.file, s.q.slice(0, dot)) : fileId(s.file),
      file: s.file,
      range: {
        start: { line: s.start, col: startLine.length - startLine.trimStart().length + 1 },
        end: { line: s.end, col: lines[s.end - 1].length + 1 },
      },
    };
    if (!isMember) e.exported = s.exported ?? false;
    e.signature = s.signature;
    if (s.doc) e.doc = s.doc;
    e.hash = sha12(lines.slice(s.start - 1, s.end).join('\n').replace(/\s+/g, ' ').trim());
    e.loc = s.end - s.start + 1;
    if (s.tags) e.tags = [...s.tags].sort(compareStrings);
    entities.push(e);
  }

  const externals = changed ? ['react', 'vitest'] : ['node:fs', 'react', 'vitest'];
  for (const pkg of externals) entities.push({ id: ext(pkg), kind: 'external', name: pkg });

  // ---- relations -------------------------------------------------------------------------
  const fileOf = (id: EntityId): string => {
    if (id.startsWith('file:')) return id.slice(5);
    if (id.startsWith('sym:')) return id.slice(4, id.indexOf('#'));
    throw new Error(`sample-model: relation source must be a file or symbol: ${id}`);
  };
  const seen = new Set<string>();
  const rel = (kind: RelationKind, from: EntityId, to: EntityId, sites: Site[], attrs?: RelationAttrs): void => {
    const id = relationId(kind, from, to);
    if (seen.has(id)) throw new Error(`sample-model: duplicate relation ${id}`);
    seen.add(id);
    const file = fileOf(from);
    const lines = src[file];
    const evidence: Evidence[] = sites.map(([line, needle, nth = 0]) => {
      const text = lines[line - 1];
      if (text === undefined) throw new Error(`sample-model: ${file}:${line} out of range (${id})`);
      let idx = -1;
      for (let i = 0; i <= nth; i++) {
        idx = text.indexOf(needle, idx + 1);
        if (idx < 0) throw new Error(`sample-model: "${needle}"#${nth} not found at ${file}:${line} (${id})`);
      }
      return { file, line, col: idx + 1, text: text.trim().slice(0, 200) };
    });
    evidence.sort(compareEvidence);
    const r: Relation = { id, kind, from, to, evidence };
    if (attrs) r.attrs = attrs;
    relations.push(r);
  };
  const TYPE: RelationAttrs = { typeOnly: true };

  // packages/shared/index.ts
  rel('exports', fileId(P.SHARED), sym(P.SHARED, 'formatName'), [[2, 'formatName']]);
  rel('exports', fileId(P.SHARED), sym(P.SHARED, 'VERSION'), [[6, 'VERSION']]);

  // src/api/client.ts
  if (!changed) {
    rel('imports', fileId(P.CLIENT), ext('node:fs'), [[1, "'node:fs'"]]);
    rel('calls', sym(P.CLIENT, 'loadToken'), ext('node:fs'), [[24, 'readFileSync']]);
    rel('exports', fileId(P.CLIENT), sym(P.CLIENT, 'loadToken'), [[23, 'loadToken']]);
  }
  rel('references', sym(P.CLIENT, 'fetchJson'), sym(P.CLIENT, 'BASE_URL'), [[18, 'BASE_URL']]);
  rel('calls', sym(P.CLIENT, 'fetchJson'), sym(P.CLIENT, 'ApiError'), [[19, 'ApiError']]);
  rel('exports', fileId(P.CLIENT), sym(P.CLIENT, 'BASE_URL'), [[3, 'BASE_URL']]);
  rel('exports', fileId(P.CLIENT), sym(P.CLIENT, 'ApiError'), [[6, 'ApiError']]);
  rel('exports', fileId(P.CLIENT), sym(P.CLIENT, 'fetchJson'), [[17, 'fetchJson']]);

  // src/api/users.ts
  rel('imports', fileId(P.USERS), fileId(P.CLIENT), [[1, "'./client'"]]);
  rel('imports', fileId(P.USERS), fileId(P.SHARED), [[2, "'@sample/shared'"]]);
  rel('references', sym(P.USERS, 'UserRole'), sym(P.USERS, 'Role'), [[9, 'Role', 1]], TYPE);
  rel('references', sym(P.USERS, 'User'), sym(P.USERS, 'Role'), [[16, 'Role']], TYPE);
  rel('references', sym(P.USERS, 'fetchUser'), sym(P.USERS, 'User'), [[20, 'User', 1], [22, 'User']], TYPE);
  rel('calls', sym(P.USERS, 'fetchUser'), sym(P.CLIENT, 'fetchJson'), [[22, 'fetchJson']]);
  rel('references', sym(P.USERS, 'fetchUser'), sym(P.CLIENT, 'ApiError'), [[24, 'ApiError']]);
  rel('references', sym(P.USERS, 'fetchUser'), sym(P.CLIENT, 'ApiError.isClientError'), [[24, 'isClientError']]);
  rel('references', sym(P.USERS, 'displayName'), sym(P.USERS, 'User'), [[29, 'User']], TYPE);
  rel('calls', sym(P.USERS, 'displayName'), sym(P.SHARED, 'formatName'), [[30, 'formatName']]);
  rel('exports', fileId(P.USERS), sym(P.USERS, 'Role'), [[4, 'Role']]);
  rel('exports', fileId(P.USERS), sym(P.USERS, 'UserRole'), [[9, 'UserRole']]);
  rel('exports', fileId(P.USERS), sym(P.USERS, 'User'), [[12, 'User']]);
  rel('exports', fileId(P.USERS), sym(P.USERS, 'fetchUser'), [[20, 'fetchUser']]);
  rel('exports', fileId(P.USERS), sym(P.USERS, 'displayName'), [[29, 'displayName']]);
  if (changed) {
    rel('calls', sym(P.USERS, 'deleteUser'), sym(P.CLIENT, 'fetchJson'), [[35, 'fetchJson']]);
    rel('exports', fileId(P.USERS), sym(P.USERS, 'deleteUser'), [[34, 'deleteUser']]);
  }

  // src/hooks/useUser.ts
  rel('imports', fileId(P.USE_USER), ext('react'), [[1, "'react'"]]);
  rel('imports', fileId(P.USE_USER), fileId(P.USERS), [[2, "'../api/users'"]]);
  if (changed) {
    rel('imports', fileId(P.USE_USER), fileId(P.STORE), [[3, "'../state/store'"]]);
    rel('calls', sym(P.USE_USER, 'store'), sym(P.STORE, 'createStore'), [[5, 'createStore']]);
    rel('calls', sym(P.USE_USER, 'useUser'), ext('react'), [[9, 'useState'], [10, 'useState'], [11, 'useEffect']]);
    rel('calls', sym(P.USE_USER, 'useUser'), sym(P.USERS, 'fetchUser'), [[12, 'fetchUser']]);
    rel('calls', sym(P.USE_USER, 'useUser'), sym(P.STORE, 'Store.setUser'), [[14, 'setUser']]);
    rel('references', sym(P.USE_USER, 'useUser'), sym(P.USE_USER, 'store'), [[14, 'store']]);
    rel('references', sym(P.USE_USER, 'useUser'), sym(P.USERS, 'User'), [[8, 'User', 1], [9, 'User', 1]], TYPE);
    rel('exports', fileId(P.USE_USER), sym(P.USE_USER, 'useUser'), [[8, 'useUser']]);
  } else {
    rel('calls', sym(P.USE_USER, 'useUser'), ext('react'), [[6, 'useState'], [7, 'useState'], [8, 'useEffect']]);
    rel('calls', sym(P.USE_USER, 'useUser'), sym(P.USERS, 'fetchUser'), [[9, 'fetchUser']]);
    rel('references', sym(P.USE_USER, 'useUser'), sym(P.USERS, 'User'), [[5, 'User', 1], [6, 'User', 1]], TYPE);
    rel('exports', fileId(P.USE_USER), sym(P.USE_USER, 'useUser'), [[5, 'useUser']]);
  }

  // src/ui/components/Button.tsx
  rel('imports', fileId(P.BUTTON), ext('react'), [[1, "'react'"]]);
  rel('references', sym(P.BUTTON, 'ButtonProps'), ext('react'), [[6, 'ReactNode']], TYPE);
  rel('calls', sym(P.BUTTON, 'Button'), ext('react'), [[10, 'memo']]);
  rel('references', sym(P.BUTTON, 'Button'), sym(P.BUTTON, 'ButtonProps'), [[10, 'ButtonProps']], TYPE);
  rel('exports', fileId(P.BUTTON), sym(P.BUTTON, 'ButtonProps'), [[3, 'ButtonProps']]);
  rel('exports', fileId(P.BUTTON), sym(P.BUTTON, 'Button'), [[10, 'Button']]);

  // src/ui/components/UserCard.tsx
  rel('imports', fileId(P.USER_CARD), fileId(P.BUTTON), [[1, "'./Button'"]]);
  rel('imports', fileId(P.USER_CARD), fileId(P.USE_USER), [[2, "'../../hooks/useUser'"]]);
  rel('imports', fileId(P.USER_CARD), fileId(P.USERS), [[3, "'../../api/users'"]]);
  rel('references', sym(P.USER_CARD, 'UserCard'), sym(P.USER_CARD, 'UserCardProps'), [[10, 'UserCardProps']], TYPE);
  rel('calls', sym(P.USER_CARD, 'UserCard'), sym(P.USE_USER, 'useUser'), [[11, 'useUser']]);
  rel('calls', sym(P.USER_CARD, 'UserCard'), sym(P.USERS, 'displayName'), [[15, 'displayName']]);
  rel('renders', sym(P.USER_CARD, 'UserCard'), sym(P.BUTTON, 'Button'), [[16, 'Button']]);
  rel('exports', fileId(P.USER_CARD), sym(P.USER_CARD, 'UserCardProps'), [[5, 'UserCardProps']]);
  rel('exports', fileId(P.USER_CARD), sym(P.USER_CARD, 'UserCard'), [[10, 'UserCard'], [21, 'UserCard']]);

  // src/state/events.ts
  rel('imports', fileId(P.EVENTS), fileId(P.STORE), [[1, "'./store'"]], TYPE);
  rel('references', sym(P.EVENTS, 'Listener'), sym(P.STORE, 'Store'), [[3, 'Store']], TYPE);
  rel('references', sym(P.EVENTS, 'EventBus'), sym(P.EVENTS, 'Listener'), [[7, 'Listener']], TYPE);
  rel('references', sym(P.EVENTS, 'EventBus.subscribe'), sym(P.EVENTS, 'Listener'), [[9, 'Listener']], TYPE);
  rel('calls', sym(P.EVENTS, 'EventBus.subscribe'), sym(P.EVENTS, 'EventBus.unsubscribe'), [[11, 'unsubscribe']]);
  rel('references', sym(P.EVENTS, 'EventBus.unsubscribe'), sym(P.EVENTS, 'Listener'), [[14, 'Listener']], TYPE);
  rel('references', sym(P.EVENTS, 'EventBus.emit'), sym(P.STORE, 'Store'), [[18, 'Store']], TYPE);
  rel('exports', fileId(P.EVENTS), sym(P.EVENTS, 'EventBus'), [[6, 'EventBus']]);
  if (changed) rel('exports', fileId(P.EVENTS), sym(P.EVENTS, 'Listener'), [[3, 'Listener']]);

  // src/state/store.ts
  rel('imports', fileId(P.STORE), fileId(P.EVENTS), [[1, "'./events'"]]);
  rel('imports', fileId(P.STORE), fileId(P.USERS), [[2, "'../api/users'"]], TYPE);
  rel('extends', sym(P.STORE, 'Store'), sym(P.EVENTS, 'EventBus'), [[9, 'EventBus']]);
  rel('implements', sym(P.STORE, 'Store'), sym(P.STORE, 'Disposable'), [[9, 'Disposable']]);
  rel('references', sym(P.STORE, 'Store'), sym(P.USERS, 'User'), [[10, 'User']], TYPE);
  rel('references', sym(P.STORE, 'Store.current'), sym(P.USERS, 'User'), [[12, 'User']], TYPE);
  rel('references', sym(P.STORE, 'Store.setUser'), sym(P.USERS, 'User'), [[16, 'User', 1]], TYPE);
  rel('calls', sym(P.STORE, 'Store.setUser'), sym(P.EVENTS, 'EventBus.emit'), [[18, 'emit']]);
  rel('calls', sym(P.STORE, 'createStore'), sym(P.STORE, 'Store'), [[26, 'Store', 2]]);
  rel('references', sym(P.STORE, 'createStore'), sym(P.STORE, 'Store'), [[26, 'Store', 1]], TYPE);
  rel('exports', fileId(P.STORE), sym(P.STORE, 'Disposable'), [[4, 'Disposable']]);
  rel('exports', fileId(P.STORE), sym(P.STORE, 'Store'), [[9, 'Store']]);
  rel('exports', fileId(P.STORE), sym(P.STORE, 'createStore'), [[26, 'createStore']]);

  // src/index.ts
  rel('imports', fileId(P.INDEX), fileId(P.STORE), [[1, "'./state/store'"]]);
  rel('imports', fileId(P.INDEX), fileId(P.USERS), [[2, "'./api/users'"]]);
  rel('imports', fileId(P.INDEX), fileId(P.USER_CARD), [[3, "'./ui/components/UserCard'"]], { reexport: true });
  rel('calls', sym(P.INDEX, 'main'), sym(P.STORE, 'createStore'), [[7, 'createStore']]);
  rel('calls', sym(P.INDEX, 'main'), sym(P.USERS, 'fetchUser'), [[8, 'fetchUser']]);
  rel('calls', sym(P.INDEX, 'main'), sym(P.STORE, 'Store.setUser'), [[9, 'setUser']]);
  rel('exports', fileId(P.INDEX), sym(P.INDEX, 'main'), [[6, 'main']]);
  rel('exports', fileId(P.INDEX), sym(P.USER_CARD, 'UserCard'), [[3, 'UserCard']]);

  // test/users.test.ts (top-level code => from = file)
  rel('imports', fileId(P.TEST), ext('vitest'), [[1, "'vitest'"]]);
  rel('imports', fileId(P.TEST), fileId(P.USERS), [[2, "'../src/api/users'"]]);
  rel('calls', fileId(P.TEST), ext('vitest'), [[4, 'describe'], [5, 'it'], [6, 'expect'], [9, 'it'], [10, 'expect']]);
  rel('calls', fileId(P.TEST), sym(P.USERS, 'displayName'), [[6, 'displayName']]);
  rel('references', fileId(P.TEST), sym(P.USERS, 'Role'), [[6, 'Role']]);
  rel('references', fileId(P.TEST), sym(P.USERS, 'fetchUser'), [[10, 'fetchUser']]);

  // ---- analyzer issues -------------------------------------------------------------------
  interface IssueSpec {
    kind: IssueKind;
    severity: IssueSeverity;
    file: string;
    site: Site;
    scope: EntityId;
    target: string;
    message: string;
    related?: EntityId;
    code?: number;
    source: Issue['source'];
  }
  const useUserReturn = changed ? 17 : 11;
  const specs: IssueSpec[] = [
    { kind: 'unresolved-import', severity: 'error', file: P.USER_CARD, site: [4, "'../../utils/format'"], scope: fileId(P.USER_CARD), target: '../../utils/format', message: "Cannot find module '../../utils/format'", source: 'syntax' },
    { kind: 'missing-export', severity: 'error', file: P.STORE, site: [2, 'UserId'], scope: fileId(P.STORE), target: 'UserId', related: fileId(P.USERS), code: 2305, message: "Module '../api/users' has no exported member 'UserId'.", source: 'syntax' },
    { kind: 'unresolved-name', severity: 'error', file: P.USER_CARD, site: [16, 'location'], scope: sym(P.USER_CARD, 'UserCard'), target: 'location', code: 2304, message: "Cannot find name 'location'.", source: 'typecheck' },
    { kind: 'unresolved-name', severity: 'error', file: P.USE_USER, site: [useUserReturn, 'error'], scope: sym(P.USE_USER, 'useUser'), target: 'error', code: 2304, message: "Cannot find name 'error'.", source: 'typecheck' },
    { kind: 'missing-member', severity: 'error', file: P.EVENTS, site: [10, 'add'], scope: sym(P.EVENTS, 'EventBus.subscribe'), target: 'this.listeners.add', code: 2339, message: "Property 'add' does not exist on type 'Listener[]'.", source: 'typecheck' },
    { kind: 'call-mismatch', severity: 'warn', file: P.INDEX, site: [8, 'Number(userId)'], scope: sym(P.INDEX, 'main'), target: 'fetchUser', related: sym(P.USERS, 'fetchUser'), code: 2345, message: "Argument of type 'number' is not assignable to parameter of type 'string'.", source: 'typecheck' },
    { kind: 'undeclared-dependency', severity: 'warn', file: P.TEST, site: [1, "'vitest'"], scope: fileId(P.TEST), target: 'vitest', related: ext('vitest'), message: "Package 'vitest' is imported but not declared in package.json", source: 'syntax' },
  ];
  if (!changed) {
    specs.push({ kind: 'missing-member', severity: 'error', file: P.CLIENT, site: [24, 'strip'], scope: sym(P.CLIENT, 'loadToken'), target: "readFileSync('.token', 'utf8').strip", code: 2339, message: "Property 'strip' does not exist on type 'string'.", source: 'typecheck' });
  } else {
    specs.push({ kind: 'call-mismatch', severity: 'error', file: P.USERS, site: [35, "{ method: 'DELETE' }"], scope: sym(P.USERS, 'deleteUser'), target: 'fetchJson', related: sym(P.CLIENT, 'fetchJson'), code: 2554, message: 'Expected 1 arguments, but got 2.', source: 'typecheck' });
  }
  const issues: Issue[] = [];
  const occurrences = new Map<string, number>();
  const located = specs.map((sp) => {
    const [line, needle, nth = 0] = sp.site;
    const text = src[sp.file][line - 1];
    if (text === undefined) throw new Error(`sample-model: issue site ${sp.file}:${line} out of range`);
    let idx = -1;
    for (let i = 0; i <= nth; i++) {
      idx = text.indexOf(needle, idx + 1);
      if (idx < 0) throw new Error(`sample-model: issue needle "${needle}" not found at ${sp.file}:${line}`);
    }
    return { sp, line, col: idx + 1, text: text.trim().slice(0, 200) };
  });
  located.sort((a, b) => compareStrings(a.sp.file, b.sp.file) || a.line - b.line || a.col - b.col);
  for (const { sp, line, col, text } of located) {
    const prefix = `${sp.kind}|${sp.file}|${sp.scope}|${sp.target}`;
    const n = occurrences.get(prefix) ?? 0;
    occurrences.set(prefix, n + 1);
    const issue = { id: `${prefix}|${n}`, kind: sp.kind, severity: sp.severity, message: sp.message, file: sp.file, line, col, text, scope: sp.scope, target: sp.target } as Issue;
    if (sp.related !== undefined) issue.related = sp.related;
    if (sp.code !== undefined) issue.code = sp.code;
    issue.source = sp.source;
    issues.push(issue);
  }
  issues.sort(compareIssues);

  entities.sort((a, b) => compareStrings(a.id, b.id));
  relations.sort((a, b) => compareStrings(a.id, b.id));

  return {
    version: MODEL_VERSION,
    tool: { name: 'lay', version: '0.1.0' },
    root: SAMPLE_ROOT,
    rootName: 'sample-app',
    generatedAt: changed ? '2026-12-11T10:00:00.000Z' : '2026-12-01T10:00:00.000Z',
    source: changed ? 'working tree' : 'git:main',
    tsconfigs: ['tsconfig.json'],
    entities,
    relations,
    diagnostics: [{ level: 'info', message: 'program: tsconfig.json (10 files)' }],
    issues,
    typecheck: { enabled: true, files: 10, ms: changed ? 95 : 120 },
    dependenciesInstalled: true,
  };
}

/** The sample app as committed on "main". Fresh object on every call. */
export function sampleModel(): Model {
  return build('base');
}

/** The sample app after an edit (see file header). Fresh object on every call. */
export function sampleModelChanged(): Model {
  return build('changed');
}
