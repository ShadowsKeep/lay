import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async (event: { recordId: string }) => {
  await fetch('https://api.goshippo.com/transactions/', { method: 'POST' });
  const client = new CoreApiClient();
  await client.mutation({ updateParcel: { __args: { id: event.recordId, data: { labelled: true } }, id: true } });
};

export default defineLogicFunction({
  name: 'label-on-parcel',
  handler,
  databaseEventTriggerSettings: { eventName: 'parcel.created' },
});
