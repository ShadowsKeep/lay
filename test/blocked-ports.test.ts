import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { answers, BLOCKED_PORTS, holdPorts } from './setup/hold-blocked-ports.js';

const listening = (host: string, port = 0): Promise<net.Server> =>
  new Promise((resolve, reject) => {
    // whoever only looks whether something answers hangs up at once: not an error here
    const server = net.createServer((socket) => socket.on('error', () => undefined).end('ok'));
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
const portOf = (server: net.Server): number => (server.address() as net.AddressInfo).port;
const close = (server: net.Server): Promise<unknown> => new Promise((resolve) => server.close(resolve));
const couldListenOn = (port: number): Promise<boolean> =>
  listening('127.0.0.1', port).then(
    (server) => close(server).then(() => true),
    () => false,
  );
const said = (port: number): Promise<string> =>
  new Promise((resolve) => {
    let text = '';
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.on('data', (chunk) => (text += chunk));
    socket.on('error', (error) => resolve(error.message));
    socket.on('close', () => resolve(text));
  });

describe('ports fetch refuses to connect to', () => {
  it('are all refused by fetch', async () => {
    for (const port of BLOCKED_PORTS) {
      await expect(fetch(`http://127.0.0.1:${port}/`), String(port)).rejects.toMatchObject({ cause: { message: 'bad port' } });
    }
  });

  // Windows can be set to hand out ports from 1024. A test server given one of these fails every
  // request with "bad port", so the run holds them all until it ends.
  it('cannot be given to a test server while the tests run', { timeout: 30_000 }, async () => {
    const free = async (): Promise<number[]> => {
      const found = [];
      for (const port of BLOCKED_PORTS) if ((await couldListenOn(port)) && !(await answers(port))) found.push(port);
      return found;
    };
    await expect.poll(free, { timeout: 15_000 }).toEqual([]);
  });

  it('are taken as soon as whoever had one lets go', async () => {
    const other = await listening('127.0.0.1');
    const port = portOf(other);
    const release = await holdPorts([port]);
    await close(other);
    await expect.poll(() => couldListenOn(port), { timeout: 5_000 }).toBe(false);
    await release();
    expect(await couldListenOn(port)).toBe(true);
  });

  // Windows lets a second program listen on 127.0.0.1 in front of one listening on every address
  it('stay with a program of yours that already listens there', async () => {
    const other = await listening('0.0.0.0');
    const release = await holdPorts([portOf(other)]);
    expect(await said(portOf(other))).toBe('ok');
    await release();
    await close(other);
  });
});
