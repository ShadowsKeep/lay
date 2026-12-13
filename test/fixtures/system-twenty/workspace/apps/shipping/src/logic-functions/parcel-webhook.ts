import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';
import type { RoutePayload } from 'twenty-sdk/logic-function';

import { PARCEL_WEBHOOK_ID } from 'src/constants/universal-identifiers';

const handler = async (event: RoutePayload) => {
  const client = new CoreApiClient();
  const { parcels } = await client.query({
    parcels: { __args: { filter: { trackingNumber: { eq: event.body } } }, edges: { node: { id: true } } },
  });
  await client.mutation({
    updateParcel: { __args: { id: parcels.edges[0].node.id, data: { status: 'MOVING' } }, id: true },
  });
  await fetch('https://api.goshippo.com/tracks/');
  return { ok: true };
};

export default defineLogicFunction({
  universalIdentifier: PARCEL_WEBHOOK_ID,
  name: 'parcel-webhook',
  timeoutSeconds: 30,
  handler,
  httpRouteTriggerSettings: {
    path: '/shippo/webhook',
    httpMethod: 'POST',
    isAuthRequired: false,
  },
});
