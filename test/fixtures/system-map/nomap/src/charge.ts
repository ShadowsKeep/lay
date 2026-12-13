export async function charge() {
  await fetch('https://api.stripe.com/v1/charges');
}
