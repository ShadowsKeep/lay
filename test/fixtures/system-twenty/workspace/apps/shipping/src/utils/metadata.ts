import { MetadataApiClient } from 'twenty-client-sdk/metadata';

export const setupChannel = async () => {
  const client = new MetadataApiClient();
  await client.mutation({ createEmailGroupChannel: { __args: { input: {} }, id: true } });
  await client.query({ objects: { __args: { paging: { first: 10 } }, edges: { node: { id: true } } } });
};
