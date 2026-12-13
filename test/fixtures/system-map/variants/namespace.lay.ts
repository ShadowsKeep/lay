import * as lay from 'lay-map';

export default lay.defineMap({
  nodes: {
    billingSync: { match: 'sync', parent: 'billing' },
    crmSync: { match: 'sync', parent: 'crm' },
  },
  links: [
    { from: 'billingSync', to: 'Hooks', kind: 'http' },
    { from: 'crmSync', to: 'Hooks', kind: 'http' },
    { from: 'billing', to: 'billing' },
    { from: 'billing', to: 'Hooks', kind: 'http', nte: 'typo' },
  ],
  flows: [{ name: 'short', steps: ['billing'] }],
});
