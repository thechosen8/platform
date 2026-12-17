// Allowed: the protocol imports zod and its own modules (004 T001).
import { z } from 'zod';
import { Seat } from './own.ts';

export const schema = z.object({ seat: Seat });
