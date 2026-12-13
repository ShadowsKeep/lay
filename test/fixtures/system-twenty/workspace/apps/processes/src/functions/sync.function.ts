import { defineFunction } from 'twenty-sdk';

import { upsertRelatedRecord } from '../lib/records';

declare function listRemoteTwentyRecordsPage(options: unknown): Promise<unknown>;
declare function upsertRemoteTwentyRecord(objectPlural: string, data: unknown): Promise<unknown>;

export default defineFunction({
  name: 'sync',
  triggers: [
    { universalIdentifier: 'c1', type: 'cron', pattern: '*/5 * * * *' },
    { universalIdentifier: 'd1', type: 'databaseEvent', eventName: 'opportunity.updated' },
    { universalIdentifier: 'd2', type: 'databaseEvent', eventName: 'invoice.created' },
  ],
  handler: async () => {
    await upsertRelatedRecord('gadgets', 'serial-1');
    await listRemoteTwentyRecordsPage({ objectName: 'companies' });
    await upsertRemoteTwentyRecord('companies', {});
  },
});
