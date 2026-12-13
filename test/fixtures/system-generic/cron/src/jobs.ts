import cron from 'node-cron';

const NIGHTLY = '0 2 * * *';

async function purgeSessions() {
  await fetch('https://api.example.com/sessions', { method: 'DELETE' });
}

cron.schedule(NIGHTLY, purgeSessions);
cron.schedule('*/5 * * * *', () => undefined);

export function register(when: string) {
  cron.schedule(when, purgeSessions);
}
