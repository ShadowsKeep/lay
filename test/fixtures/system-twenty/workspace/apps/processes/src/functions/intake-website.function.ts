import { defineFunction } from 'twenty-sdk';

export default defineFunction({
  name: 'intake-website',
  handler: async () => undefined,
  triggers: [{ universalIdentifier: 'r2', type: 'route', path: '/acme/intake/website', httpMethod: 'POST', isAuthRequired: false }],
});
