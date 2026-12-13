import { defineLogicFunction } from 'twenty-sdk/define';

// called by the other apps of this workspace, not by Stripe
const handler = async (event: { id: string }) => {
  await fetch(`${process.env.TWENTY_API_URL}/rest/opportunities/${event.id}`, { method: 'PATCH', body: '{}' });
};

export default defineLogicFunction({
  name: 'stripe-draft',
  handler,
  httpRouteTriggerSettings: { path: '/stripe-draft', httpMethod: 'POST', isAuthRequired: false },
});
