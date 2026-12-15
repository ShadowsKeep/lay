import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

import { createTwentyRecord } from 'src/utils/records';

const handler = async (row: Record<string, unknown>, column: string) => {
  const client = new CoreApiClient();
  await client.mutation({
    createInvoice: { __args: { data: { ...row, [column]: 1, number: 'A-1' } }, id: true },
  });
  await createTwentyRecord('invoices', { number: 'A-2', status: 'OPEN' });
};

export default defineLogicFunction({
  name: 'bulk-import',
  handler,
});
