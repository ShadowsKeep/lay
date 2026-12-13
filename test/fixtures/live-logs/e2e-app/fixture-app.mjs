// A tiny app for the preload end-to-end test. Two HTTP servers, only 127.0.0.1, no dependencies.
// Every "SECRET" string below must never leave this process through lay.
import http from 'node:http';
import { Worker } from 'node:worker_threads';

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const get = (options) =>
  new Promise((resolve) => {
    const request = http.get(options, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    request.on('error', (error) => resolve(error.code));
  });
const secretHeaders = { authorization: 'Bearer SECRET_BEARER', cookie: 'session=SECRET_COOKIE', 'x-api-key': 'SECRET_KEY' };

const downstream = http.createServer((req, res) => {
  res.statusCode = req.url.startsWith('/missing') ? 404 : req.url.startsWith('/boom') ? 500 : 200;
  res.end('SECRET_RESPONSE_BODY');
});
const downstreamPort = await listen(downstream);
const B = `http://127.0.0.1:${downstreamPort}`;

const api = http.createServer(async (req, res) => {
  if (req.url.startsWith('/slow')) return void setTimeout(() => res.end('late'), 600);
  if (req.url.startsWith('/orders/')) {
    // What Express would set on a matched route.
    req.baseUrl = '/orders';
    req.route = { path: '/:orderId' };
    await (await fetch(`${B}/rest/people/8f14e45f-ceea-467e-bd5d-2bfc9b0a1a11?token=SECRET_TOKEN&email=a@b.com`, { headers: secretHeaders })).text();
    await get({ host: '127.0.0.1', port: downstreamPort, path: '/users/john-smith?q=SECRET_QUERY', headers: secretHeaders });
  }
  res.end('ok');
});
const apiPort = await listen(api);
const A = `http://127.0.0.1:${apiPort}`;

await (
  await fetch(`${A}/orders/12345?coupon=SECRET_COUPON`, {
    method: 'POST',
    body: 'SECRET_REQUEST_BODY',
    headers: { 'user-agent': 'Stripe/1.0 (+https://stripe.com/docs/webhooks)', ...secretHeaders },
  })
).text();
await (await fetch(`${B}/missing/jane@example.com`)).text();
await (await fetch(`${B}/boom`)).text();

const dead = http.createServer();
const deadPort = await listen(dead);
await new Promise((resolve) => dead.close(resolve));
await fetch(`http://127.0.0.1:${deadPort}/refused?x=SECRET_REFUSED`).catch(() => {});
await get(`http://127.0.0.1:${deadPort}/refused-http?x=SECRET_REFUSED`);

// The caller gives up first: a failed call on one side, an aborted request on the other.
await fetch(`${A}/slow`, { signal: AbortSignal.timeout(60) }).catch(() => {});

await new Promise((resolve) => {
  const worker = new Worker(`fetch(${JSON.stringify(`${B}/from-worker`)}).then((r) => r.text())`, { eval: true });
  worker.on('exit', resolve);
});

await new Promise((resolve) => setTimeout(resolve, 100));
for (const server of [api, downstream]) {
  server.closeAllConnections();
  server.close();
}
process.stdout.write(`${JSON.stringify({ apiPort, downstreamPort, deadPort, pid: process.pid })}\n`);
