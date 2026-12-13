import { db, defineFunction } from '../platform.js';

/**
 * Emails the customer.
 * @lay http Resend -- order updates
 */
export const notifyCustomer = defineFunction('notify-customer', async () => {
  const rows = await db.shipments.findMany();
  await fetch('https://api.resend.com/emails', { method: 'POST', body: JSON.stringify(rows) });
});
