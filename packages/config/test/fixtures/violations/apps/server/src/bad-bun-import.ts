// Violation fixture for FR-010: importing 'bun' outside apps/server/src/runtime/bun.ts
import { serve } from 'bun';

export const badBunImport = serve;
