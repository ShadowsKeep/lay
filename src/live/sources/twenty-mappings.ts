/**
 * What the 'twenty' live source reads: which app objects record runs and receipts, how their fields map to
 * observations, and how a function name is tied to an app of the System model.
 *
 * Only the fields a mapping names are ever selected, and a mapping naming a TWENTY_FORBIDDEN_FIELDS entry is
 * rejected. Names end up inside a GraphQL query, so anything that is not a plain identifier is rejected too.
 */
import { compareStrings } from '../../model/types.js';
import type { SystemModel, SystemNode } from '../../system/types.js';
import { CALLER_HOSTS, TWENTY_FORBIDDEN_FIELDS } from '../types.js';
import type { Completeness, TwentyObjectMapping } from '../types.js';

/**
 * Objects that are queried without any configuration. An object that does not exist in the workspace (or has
 * other fields) is skipped: the server's own schema validation is the shape check.
 * Order matters: the first object to report a run wins when two objects describe the same run.
 */
export const DEFAULT_TWENTY_MAPPINGS: readonly TwentyObjectMapping[] = [
  {
    singular: 'jobHeartbeat',
    plural: 'jobHeartbeats',
    kind: 'function-run',
    completeness: 'last-run-only',
    timeField: 'lastRunAt',
    functionField: 'functionName',
    statusField: 'lastStatus',
    failure: ['ERROR'],
    durationField: 'lastDurationMs',
  },
  {
    // Rows other than ERROR are free-form diagnostics, not runs.
    singular: 'jobLog',
    plural: 'jobLogs',
    kind: 'function-run',
    completeness: 'errors-only',
    timeField: 'occurredAt',
    functionField: 'functionName',
    statusField: 'status',
    failure: ['ERROR'],
    durationField: 'durationMs',
    only: { status: 'ERROR' },
  },
  {
    // "source" is "<function>:<step>".
    singular: 'error',
    plural: 'errors',
    kind: 'function-run',
    completeness: 'errors-only',
    timeField: 'occurredAt',
    functionField: 'source',
    functionSeparator: ':',
    failure: 'always',
  },
  {
    singular: 'log',
    plural: 'logs',
    kind: 'function-run',
    completeness: 'lower-bound',
    timeField: 'occurredAt',
    functionField: 'source',
    functionSeparator: ':',
  },
  {
    singular: 'paymentEvent',
    plural: 'paymentEvents',
    kind: 'message',
    completeness: 'lower-bound',
    timeField: 'createdAt',
    statusField: 'handlingStatus',
    failure: ['FAILED'],
    eventField: 'eventType',
    caller: 'stripe',
    only: { deliveredBy: 'WEBHOOK' },
  },
  {
    singular: 'phoneEvent',
    plural: 'phoneEvents',
    kind: 'message',
    completeness: 'lower-bound',
    timeField: 'receivedAt',
    statusField: 'status',
    failure: ['FAILED'],
  },
];

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const KINDS: readonly string[] = ['function-run', 'message'];
const COMPLETENESS: readonly Completeness[] = ['exact', 'lower-bound', 'last-run-only', 'errors-only', 'connect-only'];

export function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

/** Why a mapping (from config, so untrusted in shape) cannot be used; undefined when it can. */
export function twentyMappingProblem(mapping: unknown): string | undefined {
  if (typeof mapping !== 'object' || mapping === null) return 'not an object';
  const m = mapping as Record<string, unknown>;
  if (!isIdentifier(m.singular) || !isIdentifier(m.plural)) return 'singular and plural must be identifiers';
  if (typeof m.kind !== 'string' || !KINDS.includes(m.kind)) return 'kind must be "function-run" or "message"';
  if (!COMPLETENESS.includes(m.completeness as Completeness)) return 'unknown completeness';
  if (m.timeField === undefined) return 'timeField is required';
  if (m.kind === 'function-run' && m.functionField === undefined) return 'functionField is required for function runs';

  const only = m.only ?? {};
  if (typeof only !== 'object' || only === null || Array.isArray(only)) return 'only must be an object';
  if (Object.values(only).some((v) => typeof v !== 'string')) return 'only values must be strings';

  const fields = [m.timeField, m.functionField, m.statusField, m.durationField, m.triggerField, m.eventField, ...Object.keys(only)];
  for (const field of fields) {
    if (field === undefined) continue;
    if (!isIdentifier(field)) return 'field names must be identifiers';
    if (TWENTY_FORBIDDEN_FIELDS.includes(field)) return `field "${field}" is never read (it can hold messages or personal data)`;
  }
  if (m.failure !== undefined && m.failure !== 'always') {
    if (!Array.isArray(m.failure) || m.failure.some((v) => typeof v !== 'string')) return 'failure must be "always" or a list of status values';
  }
  if (m.functionSeparator !== undefined && (typeof m.functionSeparator !== 'string' || m.functionSeparator.length < 1 || m.functionSeparator.length > 3)) {
    return 'functionSeparator must be 1 to 3 characters';
  }
  if (m.caller !== undefined && !(typeof m.caller === 'string' && (Object.hasOwn(CALLER_HOSTS, m.caller) || ['browser', 'cli', 'bot'].includes(m.caller)))) {
    return 'unknown caller';
  }
  if (m.app !== undefined && (typeof m.app !== 'string' || !safeName(m.app))) return 'app must be a plain name';
  return undefined;
}

/** An app name usable as ObservationSource.service: 1..120 chars, no control characters, no e-mail address. */
export function safeName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  if (name.length < 1 || name.length > 120 || /[\u0000-\u001f\u007f@]/.test(name)) return undefined;
  return name;
}

// ---------------------------------------------------------------------------------------------
// The System model, reduced to what the adapter needs
// ---------------------------------------------------------------------------------------------

export interface TwentyFunctionRef {
  /** Declared function name. */
  name?: string;
  /** App node name. */
  app?: string;
  /** universalIdentifier. */
  functionId?: string;
}

export interface TwentySystemIndex {
  /**
   * The function a ledger row names. Unique across apps wins, then the one inside `preferredApp`; otherwise
   * empty: a guessed app would attribute runs to the wrong function.
   */
  function(name: string, preferredApp?: string): TwentyFunctionRef;
  functionById(universalIdentifier: string): TwentyFunctionRef | undefined;
  /** App node name for an app's display name (actor names on records), else the input. */
  appName(displayName: string): string;
}

const attrString = (node: SystemNode, key: string): string | undefined => {
  const value = node.attrs?.[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

const isTwentyNode = (node: SystemNode): boolean => node.pack === 'twenty' || node.id.startsWith('twenty:');

export function indexTwentySystem(system: SystemModel | undefined): TwentySystemIndex {
  const byId = new Map<string, SystemNode>((system?.nodes ?? []).map((n) => [n.id, n]));
  const appOf = (node: SystemNode): string | undefined => {
    let current: SystemNode | undefined = node;
    for (let depth = 0; current && depth < 16; depth += 1) {
      if (current.kind === 'app') return safeName(current.name);
      current = current.parent === undefined ? undefined : byId.get(current.parent);
    }
    return undefined;
  };

  const byName = new Map<string, TwentyFunctionRef[]>();
  const byIdentifier = new Map<string, TwentyFunctionRef>();
  const displayNames = new Map<string, string>();
  for (const node of system?.nodes ?? []) {
    if (!isTwentyNode(node)) continue;
    if (node.kind === 'app') {
      const name = safeName(node.name);
      const display = attrString(node, 'displayName');
      if (name && display) displayNames.set(display.toLowerCase(), name);
    }
    if (node.kind !== 'function') continue;
    const ref: TwentyFunctionRef = { name: node.name };
    const app = appOf(node);
    const functionId = attrString(node, 'universalIdentifier');
    if (app) ref.app = app;
    if (functionId) {
      ref.functionId = functionId;
      byIdentifier.set(functionId, ref);
    }
    const list = byName.get(node.name);
    if (list) list.push(ref);
    else byName.set(node.name, [ref]);
  }

  return {
    function(name, preferredApp) {
      const all = byName.get(name) ?? [];
      if (all.length === 1) return all[0]!;
      const inApp = preferredApp === undefined ? [] : all.filter((f) => f.app === preferredApp);
      return inApp.length === 1 ? inApp[0]! : {};
    },
    functionById: (id) => byIdentifier.get(id),
    appName: (display) => displayNames.get(display.toLowerCase()) ?? display,
  };
}

// ---------------------------------------------------------------------------------------------
// Detection from the scanned apps (defineObject)
// ---------------------------------------------------------------------------------------------

/**
 * Mappings for the objects the scanned apps define: the known ones (with the defining app), and by shape any
 * "<x>ErrorLog" (error ledger) or "<x>Heartbeat". Field names are checked when the object node lists them
 * (attrs.fields); otherwise the server's schema validation rejects a wrong shape at query time.
 */
export function detectTwentyMappings(system: SystemModel): TwentyObjectMapping[] {
  const byId = new Map<string, SystemNode>(system.nodes.map((n) => [n.id, n]));
  const definers = new Map<string, Set<string>>();
  for (const link of system.links) {
    if (link.kind !== 'defines') continue;
    const from = byId.get(link.from);
    const app = from?.kind === 'app' ? safeName(from.name) : undefined;
    if (!app) continue;
    const set = definers.get(link.to) ?? new Set<string>();
    set.add(app);
    definers.set(link.to, set);
  }

  const found = new Map<string, TwentyObjectMapping>();
  for (const node of system.nodes) {
    if (node.kind !== 'object' || !isTwentyNode(node)) continue;
    const singular = [attrString(node, 'nameSingular'), node.id.startsWith('twenty:object:') ? node.id.slice('twenty:object:'.length) : undefined, node.name].find(
      isIdentifier,
    );
    if (!singular) continue;
    const declaredPlural = attrString(node, 'namePlural');
    const apps = [...(definers.get(node.id) ?? [])];
    const app = apps.length === 1 ? apps[0] : undefined;
    const listed = node.attrs?.fields;
    const has = (...fields: string[]): boolean => !Array.isArray(listed) || fields.every((f) => listed.includes(f));

    const known = DEFAULT_TWENTY_MAPPINGS.find((m) => m.singular === singular);
    let mapping: TwentyObjectMapping | undefined;
    if (known) {
      mapping = { ...known, plural: declaredPlural ?? known.plural };
    } else if (singular.endsWith('ErrorLog') && has('functionName', 'occurredAt')) {
      mapping = {
        singular,
        plural: declaredPlural ?? `${singular}s`,
        kind: 'function-run',
        completeness: 'errors-only',
        timeField: 'occurredAt',
        functionField: 'functionName',
        failure: 'always',
        ...(has('triggerKind') ? { triggerField: 'triggerKind' } : {}),
      };
    } else if (singular.endsWith('Heartbeat') && has('functionName', 'lastRunAt', 'lastStatus')) {
      mapping = {
        singular,
        plural: declaredPlural ?? `${singular}s`,
        kind: 'function-run',
        completeness: 'last-run-only',
        timeField: 'lastRunAt',
        functionField: 'functionName',
        statusField: 'lastStatus',
        failure: ['ERROR'],
        ...(has('lastDurationMs') ? { durationField: 'lastDurationMs' } : {}),
      };
    }
    if (!mapping || twentyMappingProblem(mapping) !== undefined) continue;
    // A heartbeat table is shared: other apps write into it, so the defining app is not the runner.
    if (app && mapping.completeness !== 'last-run-only' && singular !== 'jobLog') mapping.app = app;
    found.set(mapping.plural, mapping);
  }
  return [...found.values()].sort((a, b) => compareStrings(a.plural, b.plural));
}

/**
 * Defaults, then detected objects, then configured ones; a later entry with the same plural replaces the
 * earlier one in place. replaceDefaults leaves only the configured objects.
 */
export function resolveTwentyMappings(
  detected: readonly TwentyObjectMapping[],
  configured: readonly unknown[],
  replaceDefaults: boolean,
): { mappings: TwentyObjectMapping[]; rejected: string[] } {
  const byPlural = new Map<string, TwentyObjectMapping>();
  if (!replaceDefaults) for (const m of [...DEFAULT_TWENTY_MAPPINGS, ...detected]) byPlural.set(m.plural, m);
  const rejected: string[] = [];
  configured.forEach((entry, index) => {
    const problem = twentyMappingProblem(entry);
    const mapping = entry as TwentyObjectMapping;
    const label = isIdentifier(mapping?.plural) ? mapping.plural : `#${index + 1}`;
    if (problem) rejected.push(`${label}: ${problem}`);
    else byPlural.set(mapping.plural, mapping);
  });
  return { mappings: [...byPlural.values()], rejected };
}
