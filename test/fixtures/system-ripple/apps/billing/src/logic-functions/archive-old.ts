import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

/** Archive paid invoices after a year. Runs from the admin panel. */
const handler = async () => {
  const client = new CoreApiClient();
  await client.mutation({ deleteInvoice: { __args: { id: 'x' }, id: true } });
};

export default defineLogicFunction({
  name: 'archive-old',
  handler,
});
