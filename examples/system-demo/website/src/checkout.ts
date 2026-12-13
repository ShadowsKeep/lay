export async function pay(amount: number): Promise<void> {
  await fetch('https://api.stripe.com/v1/payment_intents', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.STRIPE_API_KEY}` },
    body: new URLSearchParams({ amount: String(amount) }),
  });
}

/** Tell the CRM app about a parcel the shop just handed to the carrier. */
export async function announceParcel(trackingNumber: string): Promise<void> {
  await fetch(`${process.env.TWENTY_URL}/s/shippo/webhook`, { method: 'POST', body: trackingNumber });
}
