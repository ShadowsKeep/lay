import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async () => ({ received: true });

export default defineLogicFunction({
  name: 'billing-events',
  handler,
  httpRouteTriggerSettings: {
    path: '/billing/events',
    httpMethod: 'POST',
    isAuthRequired: false,
    forwardedRequestHeaders: ['stripe-signature'],
  },
});
