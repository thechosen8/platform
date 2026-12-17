// Violation fixture for SC-008: the engine imports a Node built-in.
import { randomBytes } from 'node:crypto';

export const seed = (): string => randomBytes(32).toString('hex');
