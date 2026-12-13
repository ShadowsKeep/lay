import { RestApiClient } from 'twenty-client-sdk/rest';
import { defineFrontComponent } from 'twenty-sdk/define';

import { PANEL_ID } from 'src/constants/universal-identifiers';

const Panel = () => {
  const load = async () => {
    await new RestApiClient().get('/s/shipping/status');
    await new RestApiClient().post('/s/shipping/not-declared', {});
  };
  return <button onClick={load}>Refresh</button>;
};

export default defineFrontComponent({
  universalIdentifier: PANEL_ID,
  name: 'shipping-panel',
  component: Panel,
});
