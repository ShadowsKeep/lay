import { defineApplication } from 'twenty-sdk/define';

import { APP_ID } from 'src/constants/universal-identifiers';

export default defineApplication({
  universalIdentifier: APP_ID,
  displayName: 'Shipping',
});
