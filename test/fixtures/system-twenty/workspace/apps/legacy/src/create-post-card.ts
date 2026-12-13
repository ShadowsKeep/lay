import { type FunctionConfig } from 'twenty-sdk';

import Twenty from '../generated';

export const main = async () => {
  const client = new Twenty();
  await client.mutation({ createPostCard: { __args: { data: {} }, id: true } });
};

export const config: FunctionConfig = {
  universalIdentifier: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  name: 'create-post-card',
  timeoutSeconds: 4,
  triggers: [
    { universalIdentifier: 'r4', type: 'route', path: '/post-card/create', httpMethod: 'GET', isAuthRequired: false },
    { universalIdentifier: 'c2', type: 'cron', pattern: '0 0 1 1 *' },
  ],
};
