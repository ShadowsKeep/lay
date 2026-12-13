const { defineMap: declare } = require('lay-map');

module.exports = declare({
  links: [{ from: 'charge-card', to: 'redis', kind: 'connects' }],
});
