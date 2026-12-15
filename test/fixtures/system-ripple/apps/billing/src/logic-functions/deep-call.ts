import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

import { step1 } from 'src/utils/deep';

const handler = async () => {
  await step1(new CoreApiClient());
};

export default defineLogicFunction({
  name: 'deep-call',
  handler,
  databaseEventTriggerSettings: { eventName: 'invoice.created' },
});
