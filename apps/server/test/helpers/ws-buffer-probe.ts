// What the runtime adapter reads of a real socket (specs/004-live-play/tasks.md T037; ruling on PR
// #48): its unsent data under backpressure, and its idle timeout. Run with node or bun; prints one
// JSON line.
//
// - `buffered`: a raw client completes the upgrade and stops reading. The server sends 64 KB text
//   messages, pausing so the runtime writes what the kernel takes, until the adapter's
//   `bufferedAmount` passes 1 MB after a pause (or 64 MB have been sent). Then the
//   client reads again, and the probe waits until `bufferedAmount` is back under 16 KB.
// - `idle`: a raw client completes the upgrade and never answers a protocol ping. The probe measures
//   how long the server keeps it. Then, where the idle timeout is short enough to wait for (Node), a
//   WebSocket client, which answers pings by itself, stays open for three idle timeouts.
import { randomBytes } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';
import { detectRuntime, loadAdapter } from '../../src/runtime/load.ts';

const LIMIT = 1024 * 1024;
const DRAINED = 16 * 1024;
const runtime = detectRuntime();
// Bun takes whole seconds and at least 8.
const idleTimeoutMs = runtime === 'bun' ? 8_000 : 1_000;
const adapter = await loadAdapter(runtime, { maxPayloadBytes: 16 * 1024, perMessageDeflate: true, idleTimeoutMs });

let flooded: WSContext | null = null;
let floodOpened: () => void = () => {};
const floodOpen = new Promise<void>((resolve) => {
  floodOpened = resolve;
});
const idleClosed: Array<() => void> = [];

const app = new Hono();
app.get(
  '/flood',
  adapter.upgradeWebSocket(() => ({
    onOpen: (_event, ws) => {
      flooded = ws;
      floodOpened();
    },
  })),
);
app.get(
  '/idle',
  adapter.upgradeWebSocket(() => ({
    onClose: () => {
      for (const wake of idleClosed.splice(0)) wake();
    },
  })),
);

const handle = await adapter.serve(app, 0);

/** A raw upgrade; resolves with the socket once the 101 head has been read. */
function rawUpgrade(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(handle.port, '127.0.0.1');
    let head = '';
    const timer = setTimeout(() => reject(new Error('no upgrade in time')), 5000);
    const onData = (chunk: Buffer): void => {
      head += chunk.toString('latin1');
      if (!head.includes('\r\n\r\n')) return;
      clearTimeout(timer);
      socket.off('data', onData);
      if (!head.startsWith('HTTP/1.1 101')) reject(new Error(`no upgrade: ${head.split('\r\n')[0]}`));
      else resolve(socket);
    };
    socket.on('data', onData);
    socket.on('error', reject);
    socket.on('connect', () => {
      socket.write(
        [
          `GET ${path} HTTP/1.1`,
          `Host: 127.0.0.1:${handle.port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          '',
          '',
        ].join('\r\n'),
      );
    });
  });
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Backpressure.
const flood = await rawUpgrade('/flood');
flood.pause();
await floodOpen;
const ws = flooded as unknown as WSContext;
const chunk = randomBytes(48 * 1024).toString('base64');
let sent = 0;
let most = 0;
// Counted only after a pause in which the runtime has written all the kernel takes: what is left is
// what a client that does not read keeps unsent.
while (most <= LIMIT && sent < 64 * LIMIT) {
  for (let i = 0; i < 8; i += 1) {
    ws.send(chunk);
    sent += chunk.length;
  }
  await wait(5);
  most = Math.max(most, adapter.bufferedAmount(ws));
}
flood.on('data', () => {});
flood.resume();
let drained = false;
for (let i = 0; i < 200; i += 1) {
  if (adapter.bufferedAmount(ws) <= DRAINED) {
    drained = true;
    break;
  }
  await wait(25);
}
flood.destroy();

// The idle timeout: a client that answers no ping.
const quiet = await rawUpgrade('/idle');
quiet.on('data', () => {});
const started = Date.now();
const closedAt = await Promise.race([
  new Promise<number>((resolve) => {
    idleClosed.push(() => resolve(Date.now()));
    quiet.once('close', () => resolve(Date.now()));
  }),
  wait(idleTimeoutMs * 3).then(() => -1),
]);
quiet.destroy();

// A client that answers pings stays (only where the wait is short).
let kept: boolean | null = null;
if (idleTimeoutMs <= 2_000) {
  const client = new WebSocket(`ws://127.0.0.1:${handle.port}/idle`);
  await new Promise<void>((resolve, reject) => {
    client.addEventListener('open', () => resolve());
    client.addEventListener('error', () => reject(new Error('the client did not open')));
  });
  let closed = false;
  client.addEventListener('close', () => {
    closed = true;
  });
  await wait(idleTimeoutMs * 3);
  kept = !closed;
  client.close();
}

await handle.close();
console.log(
  JSON.stringify({
    runtime: adapter.name,
    exceeded: most > LIMIT,
    sentMb: Math.round(sent / LIMIT),
    drained,
    idleTimeoutMs,
    idleClosedMs: closedAt === -1 ? null : closedAt - started,
    kept,
  }),
);
process.exit(0);
