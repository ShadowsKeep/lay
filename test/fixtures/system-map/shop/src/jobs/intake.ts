import { db, defineFunction } from '../platform.js';

// @lay writes shipments
export const intakeShippo = defineFunction('intake-shippo', async (input: { id: string }) => {
  const res = await fetch(`https://api.shippo.com/shipments/${input.id}`);
  await db.shipments.create(await res.json());
  // @lay reads shipments
  return res.ok;
});

export const help = '// @lay writes nothing, this is a string';
