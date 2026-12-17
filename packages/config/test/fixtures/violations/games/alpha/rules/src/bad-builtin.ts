// Violation fixture for FR-009: game rules importing a Node built-in
import { readFileSync } from 'node:fs';

export const badBuiltin = readFileSync;
