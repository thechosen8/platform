// Allowed (SC-008): the engine imports its own modules.
import { now } from './impure.ts';

export const same = now;
