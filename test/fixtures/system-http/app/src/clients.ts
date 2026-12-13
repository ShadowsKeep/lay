import axios from 'axios';

const normalize = (value: string) => {
  const trimmed = value.replace(/\/$/, '');
  return trimmed.endsWith('/api/3') ? trimmed : `${trimmed}/api/3`;
};

export const getClient = () => {
  const apiUrl = process.env.CRM_API_URL;
  if (!apiUrl) throw new Error('CRM_API_URL is required');
  const client = axios.create({ baseURL: normalize(apiUrl) });
  return client;
};

export async function syncContacts() {
  const client = getClient();
  await client.get('/contacts');
  await client.post('/contacts', { email: 'a@example.com' });
}

export const github = axios.create({ baseURL: 'https://api.github.com/' });
