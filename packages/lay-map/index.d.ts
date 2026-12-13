/**
 * Types of a lay user map. See README.md.
 *
 * lay reads map files statically, so every value must be written in the file itself: literals, or `const`s
 * of the same file. Imported values, function calls and environment variables cannot be checked.
 */

/** How recently a live connection must have fired. */
export type LiveWindow = '15m' | '1h' | '24h' | '7d';

/** Link kinds lay's packs use. Other strings work with packs of your own. */
export type LinkKind =
  | 'depends-on'
  | 'connects'
  | 'http'
  | 'webhook'
  | 'triggers'
  | 'reads'
  | 'writes'
  | 'emits'
  | 'subscribes'
  | 'navigates'
  | 'renders'
  | 'uses'
  | 'defines'
  | 'extends'
  | 'contains'
  /** Connected by any route of at most 3 links. */
  | 'reaches'
  | (string & {});

/** Node kinds lay's packs use. Other strings work with packs of your own. */
export type NodeKind =
  | 'system'
  | 'service'
  | 'datastore'
  | 'app'
  | 'function'
  | 'endpoint'
  | 'screen'
  | 'layout'
  | 'component'
  | 'object'
  | 'external'
  | 'scheduler'
  | 'queue'
  | 'config'
  | 'library'
  | (string & {});

/**
 * What a link or flow step names: a key of `nodes`, a node id ("twenty:function:app/intake-shippo") or a
 * name lay detected ("intake-shippo", "Stripe", "shipments", "POST /webhooks/stripe").
 */
export type NodeRef = string;

export interface LiveExpectation {
  /** The connection must have fired this recently. Default: the map's `live.window`. */
  within?: LiveWindow;
  /** At least this many times. Default 1. */
  minCount?: number;
}

/** A short name for a node of your system. */
export interface MapNode {
  /** Only nodes of this kind match. */
  kind?: NodeKind;
  /** What to look for when there is no `match`; also the name shown while the node is not in the code. */
  name?: string;
  /** Node id, name, or pattern with `*`. Several entries are alternatives, tried in order. */
  match?: string | readonly string[];
  /** Only match inside this node. */
  parent?: NodeRef;
}

/** "`from` is connected to `to`". Checked against the code; "inside" counts (an app includes its functions). */
export interface MapLink {
  from: NodeRef;
  to: NodeRef;
  /** Require this kind of link. Without it any detected link from `from` to `to` will do. */
  kind?: LinkKind;
  note?: string;
  /** A missing connection is reported for information only and does not fail the test. */
  optional?: boolean;
  /** Also expect real traffic (`lay test --live`). */
  live?: boolean | LiveExpectation;
}

/** A path through the system; every step must be connected to the next. */
export interface MapFlow {
  name: string;
  steps: readonly NodeRef[];
  /** Every step must be a link of one of these kinds ("reaches" allows a route of up to 3 links). */
  kinds?: readonly LinkKind[];
  /** Also expect real traffic on every step. `correlate`: the same request must pass all of them. */
  live?: boolean | (LiveExpectation & { correlate?: boolean });
}

export interface MapDefinition {
  name?: string;
  nodes?: Readonly<Record<string, MapNode>>;
  links?: readonly MapLink[];
  /** Defaults for the live expectations of this file. */
  live?: { window?: LiveWindow };
  flows?: readonly MapFlow[];
  /** Also warn about detected links between nodes of this map that the map does not declare. */
  strict?: boolean;
}

/** Returns its argument. It exists for type checking and completion. */
export declare function defineMap(map: MapDefinition): MapDefinition;
