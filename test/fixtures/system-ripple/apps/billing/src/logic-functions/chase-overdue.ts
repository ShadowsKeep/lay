import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async () => {
  const client = new CoreApiClient();
  const { invoices } = await client.query({
    invoices: {
      __args: { filter: { status: { eq: 'OPEN' }, dueDate: { lt: 'today' } } },
      edges: { node: { id: true, dueDate: true } },
    },
  });
  // Remind the customer once per overdue invoice.
  await client.mutation({
    updateInvoice: { __args: { id: invoices.edges[0].node.id, data: { reminderSentAt: new Date().toISOString() } }, id: true },
  });
};

export default defineLogicFunction({
  name: 'chase-overdue',
  handler,
  cronTriggerSettings: { pattern: '0 9 * * 1-5' },
});
