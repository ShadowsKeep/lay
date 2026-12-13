import axios from 'axios';
import { getClient, github as gh } from './clients';

export const repos = () => gh.get('/user/repos');

export const removeContact = () => getClient().delete(`/contacts/${7}`);

export class Assistant {
  private client = axios.create({ baseURL: 'https://api.openai.com/v1' });

  complete() {
    return this.client.post('chat/completions', {});
  }
}

export const configured = () => axios({ method: 'put', url: '/v3/contactdb', baseURL: 'https://api.sendgrid.com' });

// a base URL that cannot be known: relative paths on this client reach an unknown server
export const tenant = (base: string) => axios.create({ baseURL: base }).get('/api/users');
