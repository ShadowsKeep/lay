import { defineFunction } from '../platform.js';

export const chargeCard = defineFunction('charge-card', async () => {
  // @lay emits audit-queue
  await fetch('https://api.stripe.com/v1/charges');
});
