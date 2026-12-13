const cache = new Map<string, string>();
const api = { get: (key: string) => key };

export function decoys() {
  cache.get('/api/users');
  api.get('https://api.stripe.com/v1/decoy');
  const axios = { post: (url: string) => url };
  axios.post('https://api.resend.com/decoy');
}

export function shadowed() {
  const fetch = (url: string) => url;
  return fetch('https://decoy.example.com');
}
