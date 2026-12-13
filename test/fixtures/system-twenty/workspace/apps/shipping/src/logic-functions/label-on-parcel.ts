import { defineLogicFunction } from 'twenty-sdk/define';

import { getDataClient } from 'src/utils/twenty-data';

const handler = async () => {
  const data = getDataClient();
  await data.mutation({ createShippingLabel: { __args: { data: {} }, id: true } });
};

export default defineLogicFunction({
  name: 'label-on-parcel',
  handler,
  databaseEventTriggerSettings: { eventName: 'parcel.created' },
});
