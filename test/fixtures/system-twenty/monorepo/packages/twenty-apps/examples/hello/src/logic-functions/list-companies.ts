import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async () => {
  const client = new CoreApiClient();
  return client.query({ companies: { edges: { node: { id: true } } } });
};

export default defineLogicFunction({
  name: 'list-companies',
  handler,
  toolTriggerSettings: { inputSchema: { type: 'object' } },
});
