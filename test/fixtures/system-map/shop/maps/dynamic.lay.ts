import { defineMap } from 'lay-map';
import { HOST } from '../src/platform.js';

const more = () => [];

export default defineMap({
  links: [
    { from: 'charge-card', to: HOST },
    ...more(),
    { form: 'charge-card', to: 'Stripe' },
    { from: 'charge-card', to: 'Stripe' },
  ],
});
