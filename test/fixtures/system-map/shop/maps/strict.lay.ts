import { defineMap } from 'lay-map';

export default defineMap({
  strict: true,
  links: [{ from: 'shop-ops', to: 'shipments', kind: 'writes' }],
});
