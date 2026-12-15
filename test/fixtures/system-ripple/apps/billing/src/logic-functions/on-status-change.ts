import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async () => {
  const client = new CoreApiClient();
  await client.query({ invoices: { edges: { node: { id: true, status: true } } } });
};

export default defineLogicFunction({
  name: 'on-status-change',
  handler,
  databaseEventTriggerSettings: { eventName: 'invoice.updated', updatedFields: ['status'] },
});
