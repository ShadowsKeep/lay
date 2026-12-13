import { defineApplication } from 'twenty-sdk/define';
import { VARIABLES } from './variables';

export default defineApplication({
  universalIdentifier: 'app',
  serverVariables: VARIABLES,
});
