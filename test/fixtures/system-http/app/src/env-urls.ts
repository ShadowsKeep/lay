import axios from 'axios';

export const postSlack = async (text: string) => {
  const webhookUrl = process.env.SLACK_WEBHOOK_URL;
  if (!webhookUrl) return;
  await axios.post(webhookUrl, { text });
};

export const invoice = () => fetch(`${process.env.BILLING_URL}/invoices`, { method: 'POST' });

export const restUsers = () => {
  const apiUrl = process.env.CRM_URL?.replace(/\/$/, '');
  return fetch(`${apiUrl}/rest/users`);
};

export const tick = () => {
  const base = process.env.INTERNAL_URL ?? 'http://server:3000';
  return fetch(`${base}/s/tick`, { method: 'POST' });
};

export const events = () => fetch(`${process.env.STRIPE_API_BASE ?? 'https://api.stripe.com'}/v1/events`);

export const health = () => fetch('http://localhost:4000/healthz');

export const cacheStatus = () => fetch('http://redis-commander:8081/status');

export const graphql = () => axios.create({ baseURL: 'https://api.linear.app/graphql' }).post('', {});

export const deploy = () => fetch(`${(process.env.DEPLOY_URL ?? '').replace(/\/+$/, '')}/metadata`, { method: 'POST' });
