export default {
  links: [
    { from: 'sync', to: 'Hooks' },
    { from: 'billing', to: 'Hooks' },
    { from: 'twenty-server', to: 'redis', kind: 'connects' },
  ],
};
