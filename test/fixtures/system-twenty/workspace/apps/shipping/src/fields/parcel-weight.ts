import { defineField } from 'twenty-sdk/define';

import { PARCEL_OBJECT_ID } from 'src/constants/universal-identifiers';

// a field on the app's own object is part of the definition, not an extension
export default defineField({
  objectUniversalIdentifier: PARCEL_OBJECT_ID,
  name: 'weight',
  type: 'NUMBER',
});
