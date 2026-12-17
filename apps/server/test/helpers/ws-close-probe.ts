import { Hono } from 'hono';
import { detectRuntime, loadAdapter } from '../../src/runtime/load.ts';

const runtime = detectRuntime();
const adapter = await loadAdapter(runtime);

const app = new Hono();
app.get(
  '/ws',
  adapter.upgradeWebSocket(() => ({
    onMessage(evt, ws) {
      if (typeof evt.data === 'string') {
        ws.send(evt.data);
      }
    },
  })),
);

const handle = await adapter.serve(app, 0);
const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);

await new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('WebSocket did not open in time')), 3000);
  ws.addEventListener('open', () => {
    clearTimeout(timer);
    resolve();
  });
  ws.addEventListener('error', () => {
    clearTimeout(timer);
    reject(new Error('WebSocket connection error'));
  });
});

// Close the server while the WebSocket client is still connected.
await handle.close();
console.log(`CLOSED_OK:${adapter.name}`);
process.exit(0);
