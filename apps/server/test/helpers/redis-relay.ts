import { connect, createServer, type Socket } from 'node:net';

/**
 * A relay to the Redis at `target` on a loopback port of its own. Closing it ends every connection
 * through it and takes no new one: for the server that uses it, Redis has gone away.
 */
export async function relayTo(target: string): Promise<{ url: string; close(): Promise<void> }> {
  const { hostname, port } = new URL(target);
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(Number(port || 6379), hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    }
    client.pipe(upstream);
    upstream.pipe(client);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (typeof address !== 'object' || address === null) throw new Error('no port for the relay');
  let closed = false;
  return {
    url: `redis://127.0.0.1:${address.port}`,
    close: async () => {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Waits until `ask`, a request to a route the limiter counts, is answered 200: the server's first
 * connection through the relay is up. Until then the limiter cannot count and refuses (it fails
 * closed), so a test that makes an account or a guest first and only then closes the relay would
 * otherwise get a 503 before the relay was ever closed (seen on Bun in CI).
 */
export async function untilCounting(ask: () => Promise<Response>, timeoutMs = 15_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const answer = await ask();
    if (answer.status === 200) return;
    if (Date.now() > until) throw new Error(`the server could not reach Redis through the relay: ${answer.status}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
