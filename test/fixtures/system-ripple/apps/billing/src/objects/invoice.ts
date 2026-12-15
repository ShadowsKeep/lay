import { defineObject } from 'twenty-sdk/define';

export default defineObject({
  universalIdentifier: '5b3c0a60-0000-4000-8000-000000000001',
  nameSingular: 'invoice',
  namePlural: 'invoices',
  labelSingular: 'Invoice',
  fields: [{ name: 'status', type: 'TEXT' }],
});
