import { defineFunction } from 'twenty-sdk';

// same route as the shipping app: only one of the two can be reached
export default defineFunction({
  name: 'legacy-shippo',
  handler: async () => undefined,
  triggers: [{ universalIdentifier: 'r3', type: 'route', path: '/shippo/webhook', httpMethod: 'POST', isAuthRequired: false }],
});
