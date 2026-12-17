// Violation fixture for FR-009: api-client value import from server (only type-only is allowed)
import { createApp } from '../../../apps/server/src/app.ts';

export const badApiClient = createApp;
