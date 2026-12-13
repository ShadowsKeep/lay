import { defineFunction, type RoutePayload } from 'twenty-sdk';

import { assertWebhookSignature } from '../lib/webhookSignature';
import { createTwentyRecord, findFirstTwentyRecord } from '../lib/twentyRestClient';

export const handler = async (event: RoutePayload) => {
  assertWebhookSignature('shopify', event);
  const existing = await findFirstTwentyRecord('people', 'emails.primaryEmail[eq]:"a@b.co"');
  if (!existing) await createTwentyRecord('people', {});
};

export default defineFunction({
  universalIdentifier: '88888888-8888-4888-8888-888888888888',
  name: 'intake-shopify',
  timeoutSeconds: 60,
  handler,
  triggers: [
    { universalIdentifier: 'r1', type: 'route', path: '/acme/intake/shopify', httpMethod: 'POST', isAuthRequired: false },
  ],
});
