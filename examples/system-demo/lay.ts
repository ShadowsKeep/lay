import { defineMap } from 'lay-map';

export default defineMap({
  name: 'shop',
  links: [
    // exists: the carrier webhook stores what it is told
    { from: 'parcel-webhook', to: 'parcels', kind: 'writes' },
    // planned: nothing posts to Slack yet, so this one fails
    { from: 'nightly-sweep', to: 'hooks.slack.com', kind: 'http', note: 'late parcels go to #shipping' },
  ],
});
