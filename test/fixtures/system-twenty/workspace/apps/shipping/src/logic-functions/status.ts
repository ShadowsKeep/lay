import { RestApiClient } from 'twenty-client-sdk/rest';
import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async () => new RestApiClient().get('/rest/parcels?limit=10');

export default defineLogicFunction({
  name: 'shipping-status',
  handler,
  httpRouteTriggerSettings: { path: '/shipping/status', httpMethod: 'GET', isAuthRequired: true },
});
