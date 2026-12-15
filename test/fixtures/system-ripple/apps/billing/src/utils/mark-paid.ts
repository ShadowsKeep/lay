import { stamp } from 'src/utils/stamp';

export async function markPaid(client: any, id: string) {
  // Payment cleared, so the reminders can stop.
  await client.mutation({
    updateInvoice: { __args: { id, data: { status: 'PAID', paidAt: stamp() } }, id: true },
  });
  await finish(client, id);
}

// These two call each other on purpose: lay must stop at the loop. Never run, only read.
async function finish(client: any, id: string) {
  await markPaid(client, id);
}
