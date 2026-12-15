import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async () => {
  const client = new CoreApiClient();
  await client.mutation({
    updateInvoice: { __args: { id: 'x', data: { updatedNote: 'seen' } }, id: true },
  });
};

export default defineLogicFunction({
  name: 'stamp-updated',
  handler,
  databaseEventTriggerSettings: { eventName: 'invoice.updated' },
});
