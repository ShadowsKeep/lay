import { defineLogicFunction } from 'twenty-sdk/define';

import { pickHandler } from 'src/utils/pick-handler';
import { traced } from 'src/utils/traced';

const handler = async () => {
  await traced('opaque', pickHandler());
};

export default defineLogicFunction({
  name: 'opaque-sync',
  handler,
});
