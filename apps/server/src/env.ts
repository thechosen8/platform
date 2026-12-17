import { z } from 'zod';

export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  SERVER_RUNTIME: z.enum(['bun', 'node']).optional(),
  HOST: z.string().min(1).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  BACKUP_DIR: z.string().min(1).optional(),
});

export type ServerEnv = z.infer<typeof envSchema>;

export type EnvParseResult =
  | { readonly ok: true; readonly data: ServerEnv }
  | { readonly ok: false; readonly invalidKeys: readonly string[] };

/**
 * Validates server environment variables without leaking any values or secrets.
 */
export function parseEnv(raw: Record<string, string | undefined>): EnvParseResult {
  const result = envSchema.safeParse(raw);
  if (result.success) {
    return { ok: true, data: result.data };
  }

  const keys = new Set<string>();
  for (const issue of result.error.issues) {
    const key = issue.path[0];
    if (typeof key === 'string' && key.length > 0) {
      keys.add(key);
    }
  }

  return { ok: false, invalidKeys: [...keys].sort() };
}

/**
 * Loads and validates process.env, exiting non-zero if any required variable
 * is missing or invalid. Logs only variable names, never values.
 */
export function loadEnv(raw: Record<string, string | undefined> = process.env): ServerEnv {
  const parsed = parseEnv(raw);
  if (!parsed.ok) {
    const list = parsed.invalidKeys.length > 0 ? parsed.invalidKeys.join(', ') : 'unknown';
    console.error(`Server startup failed: missing or invalid environment variables: ${list}`);
    process.exit(1);
  }
  return parsed.data;
}
