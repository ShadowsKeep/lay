import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';
import type { RoutePayload } from 'twenty-sdk/logic-function';

const handler = async (event: RoutePayload) => {
  const client = new CoreApiClient();
  await client.mutation({ createParcel: { __args: { data: { trackingNumber: event.body } }, id: true } });
  await fetch('https://api.goshippo.com/tracks/', { method: 'POST' });
  return { ok: true };
};

export default defineLogicFunction({
  name: 'parcel-webhook',
  handler,
  httpRouteTriggerSettings: { path: '/shippo/webhook', httpMethod: 'POST', isAuthRequired: false },
});
