import { intakeShippo } from './jobs/intake.js';
import { defineRoute } from './platform.js';

defineRoute('POST', '/webhooks/shippo', intakeShippo, { from: 'api.shippo.com' });
