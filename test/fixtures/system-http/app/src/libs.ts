import https from 'node:https';
import got from 'got';
import ky from 'ky';
import { ofetch } from 'ofetch';

const slack = ky.create({ prefixUrl: 'https://hooks.slack.com/services' });
export const notify = () => slack.post('T000/B000');

export const weather = () => got('https://weather.example.net/today');

export const sms = () => ofetch('/2010-04-01/Accounts', { baseURL: 'https://api.twilio.com', method: 'POST' });

export const mail = () => https.request({ hostname: 'api.sendgrid.com', path: '/v3/mail/send', method: 'POST' });
