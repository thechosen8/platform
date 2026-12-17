// Which subprotocol the runtime's upgrade names (review of PR #48, finding 5). Run with node or bun;
// prints one JSON line: the status and the `Sec-WebSocket-Protocol` header of two raw upgrades that
// offer a made-up ticket first, one to a route without a `protocol` and one to a route that asks for
// `chosen8.match.v1`.
import { connect } from 'node:net';
import { Hono } from 'hono';
import { detectRuntime, loadAdapter } from '../../src/runtime/load.ts';

const runtime = detectRuntime();
const adapter = await loadAdapter(runtime);

const app = new Hono();
app.get('/plain', adapter.upgradeWebSocket(() => ({})));
app.get('/match', adapter.upgradeWebSocket(() => ({}), { protocol: 'chosen8.match.v1' }));

const handle = await adapter.serve(app, 0);

/** The status line's code and the protocol header of a raw upgrade, read up to the end of the head. */
function upgrade(path: string): Promise<{ status: number; protocol: string | null }> {
  return new Promise((resolve, reject) => {
    const socket = connect(handle.port, '127.0.0.1');
    let head = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('no answer in time'));
    }, 3000);
    socket.on('connect', () => {
      socket.write(
        [
          `GET ${path} HTTP/1.1`,
          `Host: 127.0.0.1:${handle.port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Protocol: ticket.fixture-not-a-ticket, chosen8.match.v1',
          '',
          '',
        ].join('\r\n'),
      );
    });
    socket.on('data', (chunk: Buffer) => {
      head += chunk.toString('latin1');
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) return;
      clearTimeout(timer);
      socket.destroy();
      const lines = head.slice(0, end).split('\r\n');
      const status = Number(lines[0]?.split(' ')[1]);
      const header = lines.find((line) => line.toLowerCase().startsWith('sec-websocket-protocol:'));
      resolve({ status, protocol: header === undefined ? null : header.slice(header.indexOf(':') + 1).trim() });
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

const plain = await upgrade('/plain');
const match = await upgrade('/match');
await handle.close();
console.log(JSON.stringify({ runtime: adapter.name, plain, match }));
process.exit(0);
