import net from 'node:net';

// The ports from 1024 up that fetch refuses to connect to.
export const BLOCKED_PORTS = [1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080];

// Vitest global setup. Windows can be set to hand out ports from 1024, and a test server given one of
// these then fails every request. The system gives nobody a port that is taken, so holding them covers
// the test files and the programs they start alike.
export default async function holdBlockedPorts(): Promise<() => Promise<void>> {
  return holdPorts(BLOCKED_PORTS);
}

// Holds each port until the returned function is called. One that another program, or another test run,
// has now is taken when it lets go.
export async function holdPorts(ports: number[]): Promise<() => Promise<void>> {
  const held = new Map<number, net.Server>();
  const take = async (): Promise<void> => {
    await Promise.all(
      ports
        .filter((port) => !held.has(port))
        .map(async (port) => {
          const server = await hold(port);
          if (server) held.set(port, server);
        }),
    );
  };
  let taking = take();
  await taking;
  const again = setInterval(() => (taking = taking.then(take)), 500).unref();
  return async () => {
    clearInterval(again);
    await taking;
    await Promise.all([...held.values()].map((server) => new Promise((resolve) => server.close(resolve))));
  };
}

async function hold(port: number): Promise<net.Server | undefined> {
  // Windows would let this listen in front of a program that has the port, and take its connections
  if (await answers(port)) return undefined;
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.destroy());
    server.once('error', () => resolve(undefined));
    server.listen(port, '127.0.0.1', () => resolve(server.unref()));
  });
}

// Whether something accepts a connection there. A closed port takes Windows seconds to refuse.
export const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (yes: boolean): void => {
      socket.destroy();
      resolve(yes);
    };
    socket.setTimeout(200, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
