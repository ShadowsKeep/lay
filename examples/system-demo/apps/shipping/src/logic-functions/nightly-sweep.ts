import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async () => {
  const client = new CoreApiClient();
  const { parcels } = await client.query({ parcels: { edges: { node: { id: true } } } });
  await client.mutation({ createTask: { __args: { data: { title: `Check ${parcels.edges.length} parcels` } }, id: true } });
};

export default defineLogicFunction({
  name: 'nightly-sweep',
  handler,
  cronTriggerSettings: { pattern: '0 3 * * *' },
});
