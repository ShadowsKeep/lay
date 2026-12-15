import { defineLogicFunction } from 'twenty-sdk/define';

const handler = async () => {};

export default defineLogicFunction({
  name: 'audit-all',
  handler,
  databaseEventTriggerSettings: { eventName: 'invoice.updated' },
});
