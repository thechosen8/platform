import type { Database } from '@chosen8/db/client';
import { handleHolds, profiles } from '@chosen8/db/schema';
import { eq, sql } from 'drizzle-orm';
import { checkHandle, decideHandleClaim, type HandleCheck } from '../handles/validate.ts';
import type { HandleHoldReason } from '../handles/holds.ts';

/** The unique index that settles two claims of one handle made at the same moment. */
const HANDLE_INDEX = 'profiles_handle_lower_uidx';
const UNIQUE_VIOLATION = '23505';

/** True when the database refused a row because another profile has that handle, in any letter case. */
export function isHandleCollision(error: unknown): boolean {
  // The driver's error, or Drizzle's wrapper around it.
  for (let current: unknown = error, depth = 0; current !== null && typeof current === 'object' && depth < 4; depth += 1) {
    const { code, constraint_name: constraint, cause } = current as { code?: unknown; constraint_name?: unknown; cause?: unknown };
    if (code === UNIQUE_VIOLATION) return constraint === HANDLE_INDEX;
    current = cause;
  }
  return false;
}

/**
 * Whether `handle` may be taken now, with the first reason that applies when it may not: invalid,
 * reserved, taken, held (the handle rules of T013, with what the database knows).
 *
 * This is the answer for the request. Two claims at the same moment are settled by the unique
 * index on `lower(handle)`, which the caller's insert meets; `isHandleCollision` recognises it.
 */
export async function checkHandleClaim(db: Database, handle: string, askingUserId?: string): Promise<HandleCheck> {
  const format = checkHandle(handle);
  if (!format.ok) return format;
  const [taken] = await db
    .select({ userId: profiles.userId })
    .from(profiles)
    .where(sql`lower(${profiles.handle}) = ${format.handleLower}`);
  const [hold] = await db.select().from(handleHolds).where(eq(handleHolds.handleLower, format.handleLower));
  return decideHandleClaim(handle, {
    now: new Date(),
    takenByAnother: taken !== undefined && taken.userId !== askingUserId,
    hold: hold === undefined ? undefined : { ...hold, reason: hold.reason as HandleHoldReason },
    askingUserId,
  });
}
