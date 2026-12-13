import { defineMap } from 'lay-map';

const SHIPPO = 'api.shippo.com';

export default defineMap({
  name: 'shop',
  nodes: {
    intake: { kind: 'function', match: 'intake-shippo' },
    shippo: { kind: 'external', match: SHIPPO },
    billing: { kind: 'service', name: 'billing-worker' },
    ops: { match: 'shop-ops' },
  },
  live: { window: '1h' },
  links: [
    { from: 'api', to: 'postgres', kind: 'depends-on' },
    { from: 'intake', to: 'shippo', kind: 'http', live: true },
    { from: 'shippo', to: 'POST /webhooks/shippo', kind: 'webhook', live: { within: '24h', minCount: 3 } },
    { from: 'intake', to: 'shipments', note: 'new rows' },
    { from: 'shippo', to: 'shipments', kind: 'reaches' },
    { from: 'ops', to: 'Resend', kind: 'http' },
    { from: 'charge-card', to: 'postgres', kind: 'writes' },
    { from: 'api', to: 'stripe', optional: true },
    { from: 'billing', to: 'postgres' },
    { from: 'charge-card', to: 'Strype' },
    { from: 'charge-card', to: 'shipp' },
  ],
  flows: [
    { name: 'label', steps: ['shippo', 'POST /webhooks/shippo', 'intake', 'shipments'] },
    { name: 'billing', steps: ['charge-card', 'Stripe', 'shipments'], live: { within: '24h', correlate: true } },
  ],
});
