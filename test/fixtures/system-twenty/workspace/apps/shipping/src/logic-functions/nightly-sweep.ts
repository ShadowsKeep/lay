import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async (table: string) => {
  const client = new CoreApiClient();
  const mutate = (selection: Record<string, unknown>) => client.mutation(selection);
  const { people } = await client.query({ people: { edges: { node: { id: true } } } });
  await client.query({ [table]: { edges: { node: { id: true } } } });
  await mutate({ createTask: { __args: { data: { title: 'Sweep' } }, id: true } });
  return people;
};

export default defineLogicFunction({
  name: 'nightly-sweep',
  handler,
  cronTriggerSettings: { pattern: '0 3 * * *' },
});
