import { defineObject } from 'twenty-sdk/define';

import { PARCEL_OBJECT_ID } from 'src/constants/universal-identifiers';

export default defineObject({
  universalIdentifier: PARCEL_OBJECT_ID,
  nameSingular: 'parcel',
  namePlural: 'parcels',
  labelSingular: 'Parcel',
  fields: [{ name: 'trackingNumber', type: 'TEXT' }],
});
