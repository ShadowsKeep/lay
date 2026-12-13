import { defineLogicFunction } from 'twenty-sdk/define';

export default defineLogicFunction({
  name: 'parcel-webhook',
  httpRouteTriggerSettings: { path: '/shippo/webhook', httpMethod: 'POST', isAuthRequired: false },
});
