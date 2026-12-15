import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

import { markPaid } from 'src/utils/mark-paid';
import { sendReceipt } from 'src/utils/send-receipt';

const handler = async (notify: (id: string) => Promise<void>) => {
  const client = new CoreApiClient();
  // Only invoices that are still open can be settled.
  const { invoices } = await client.query({
    invoices: {
      __args: { filter: { status: { eq: 'OPEN' } } },
      edges: { node: { id: true, status: true, amountDue: true } },
    },
  });
  const id = invoices.edges[0].node.id;
  await markPaid(client, id);
  await sendReceipt(id);
  await notify(id);
};

export default defineLogicFunction({
  name: 'settle-invoice',
  handler,
  databaseEventTriggerSettings: { eventName: 'invoice.created' },
});
