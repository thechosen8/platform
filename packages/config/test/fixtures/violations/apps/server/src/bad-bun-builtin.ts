// Violation fixture for FR-010: importing 'bun:*' outside apps/server/src/runtime/bun.ts
import { Database } from 'bun:sqlite';

export const badBunBuiltin = Database;
