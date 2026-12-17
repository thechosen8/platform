// Violation fixture for FR-010: importing 'hono/bun' outside apps/server/src/runtime/bun.ts
import { upgradeWebSocket } from 'hono/bun';

export const badHonoBun = upgradeWebSocket;
