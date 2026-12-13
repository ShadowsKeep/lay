export async function charge(id: string) {
  await fetch('https://api.stripe.com/v1/charges', { method: 'POST' });
  return fetch(`https://api.stripe.com/v1/charges/${id}?expand=1`);
}

const RESEND = 'https://api.resend.com';
export const sendMail = () => fetch(`${RESEND}/emails`, { method: 'post', body: '{}' });

export function byPath(path: string) {
  const url = new URL(`https://api.stripe.com${path}`);
  return fetch(url);
}

export const shop = (store: string) => fetch(`https://${store}.myshopify.com/admin/api/graphql.json`, { method: 'POST' });

const upsBase = () => (process.env.UPS_SANDBOX === 'true' ? 'https://wwwcie.ups.com' : 'https://onlinetools.ups.com');
export const label = () => fetch(`${upsBase()}/api/shipments/v1/ship`, { method: 'POST' });

// nothing is known about these targets
export const anywhere = (target: string) => fetch(target);
export const relativeFile = () => fetch(new URL('./data.json', import.meta.url));
