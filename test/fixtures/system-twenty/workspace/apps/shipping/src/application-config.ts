import { defineApplication } from 'twenty-sdk/define';

import { APP_DISPLAY_NAME, APP_ID } from 'src/constants/universal-identifiers';

export default defineApplication({
  universalIdentifier: APP_ID,
  displayName: APP_DISPLAY_NAME,
  applicationVariables: {
    CARRIER_TOKEN: { universalIdentifier: '55555555-5555-4555-8555-555555555555', isSecret: true },
  },
});
