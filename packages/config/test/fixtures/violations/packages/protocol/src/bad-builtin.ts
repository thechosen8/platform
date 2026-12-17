// Violation fixture: the protocol imports a Node built-in (004 T001).
import { randomBytes } from 'node:crypto';

export const bytes = randomBytes;
