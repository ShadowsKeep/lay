/** Default display hints for the well-known node and link kinds. Packs override them per kind. */
import type { KindStyle } from '../types.js';

export const DEFAULT_NODE_STYLES: Readonly<Record<string, KindStyle>> = {
  system: { label: 'system', glyph: 'sys', color: '#8b95a7', description: 'Runtime boundary that groups other nodes' },
  service: { label: 'service', glyph: 'svc', color: '#4f8cff', description: 'Long-running process or container' },
  datastore: { label: 'datastore', glyph: 'db', color: '#c586c0', description: 'Database, cache or bucket' },
  app: { label: 'app', glyph: 'app', color: '#3fb8af', description: 'Installable app, plugin or package inside a system' },
  function: { label: 'function', glyph: 'fn', color: '#e5a44a', description: 'Serverless or logic function, job, worker handler' },
  endpoint: { label: 'endpoint', glyph: 'ep', color: '#57b857', description: 'HTTP route or webhook endpoint' },
  screen: { label: 'screen', glyph: 'scr', color: '#6fc2e8', description: 'UI route, screen or page' },
  layout: { label: 'layout', glyph: 'lyt', color: '#7f9fb5', description: 'Layout wrapping screens' },
  component: { label: 'component', glyph: 'cmp', color: '#56d4c2', description: 'UI component of interest' },
  object: { label: 'object', glyph: 'obj', color: '#d7ba5a', description: 'Data object, collection or table owned by a platform' },
  external: { label: 'external', glyph: 'ext', color: '#e0707a', description: 'Third-party service reached over the network' },
  scheduler: { label: 'scheduler', glyph: 'cron', color: '#b08cf0', description: 'Cron or timer source' },
  queue: { label: 'queue', glyph: 'que', color: '#d98b5f', description: 'Queue, topic or event bus' },
  config: { label: 'config', glyph: 'cfg', color: '#9a9a9a', description: 'Configuration source' },
  library: { label: 'library', glyph: 'lib', color: '#8fbf7f', description: 'Library or UI kit treated as a unit' },
};

export const DEFAULT_LINK_STYLES: Readonly<Record<string, KindStyle>> = {
  'depends-on': { label: 'depends on', color: '#8b95a7', description: 'Start-order or hard runtime dependency' },
  connects: { label: 'connects', color: '#4f8cff', description: 'Network connection to a service or datastore' },
  http: { label: 'http', color: '#57b857', description: 'Outbound HTTP or API call' },
  webhook: { label: 'webhook', color: '#e0707a', description: 'Inbound HTTP that triggers a node' },
  triggers: { label: 'triggers', color: '#b08cf0', description: 'Non-HTTP trigger (cron, database event, queue)' },
  reads: { label: 'reads', color: '#d7ba5a', description: 'Reads data' },
  writes: { label: 'writes', color: '#e5a44a', description: 'Creates, updates or deletes data' },
  emits: { label: 'emits', color: '#d98b5f', description: 'Publishes an event or message' },
  subscribes: { label: 'subscribes', color: '#c586c0', description: 'Consumes an event or message' },
  navigates: { label: 'navigates', color: '#6fc2e8', description: 'UI navigation' },
  renders: { label: 'renders', color: '#56d4c2', description: 'UI composition' },
  uses: { label: 'uses', color: '#9a9a9a', description: 'Generic usage' },
  defines: { label: 'defines', color: '#3fb8af', description: 'Declares another node' },
  extends: { label: 'extends', color: '#7f9fb5', description: 'Extends another node' },
  contains: { label: 'contains', color: '#6b7280', description: 'Explicit containment' },
};
