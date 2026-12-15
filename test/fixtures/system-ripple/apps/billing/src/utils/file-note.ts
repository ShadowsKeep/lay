import { CoreApiClient } from 'twenty-client-sdk/core';

export async function fileNote() {
  const client = new CoreApiClient();
  await client.mutation({ createNote: { __args: { data: { title: 'filed' } }, id: true } });
}
