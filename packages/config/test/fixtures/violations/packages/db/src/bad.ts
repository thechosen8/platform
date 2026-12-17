// Violation fixture for FR-009: non-api-client package importing an app
import { createApp } from '../../../apps/server/src/app.ts';

export const badDb = createApp;
