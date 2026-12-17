import { z } from 'zod';

/** Compose passes an unset optional variable as an empty string; treat that as unset. */
const emptyAsUnset = (value: unknown): unknown => (value === '' ? undefined : value);

const optionalText = z.preprocess(emptyAsUnset, z.string().min(1).optional());

/**
 * One entry of ALLOWED_ORIGINS: exactly what a browser sends in the `Origin` header for an http or
 * https page (scheme, host and a non-default port; lower case; no path, query, login or wildcard),
 * because the entries are compared with that header as plain strings.
 */
function isWebOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && !value.includes('*') && url.origin === value;
}

const allowedOrigins = z
  .string()
  .transform((value) => [
    ...new Set(
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ])
  .pipe(z.array(z.string().refine(isWebOrigin)).min(1));

/** One sender: `address@host` or `Name <address@host>`, on one line. */
const MAIL_FROM_PATTERN = /^(?:[^<>@,\r\n]+ <[^\s<>@,]+@[^\s<>@,]+>|[^\s<>@,]+@[^\s<>@,]+)$/;

/** A terms or privacy version label, stored with each acceptance. */
const documentVersion = z.preprocess(
  emptyAsUnset,
  z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .default('draft-1'),
);

/** [variable, the variable it must come with]: neither or both. */
const PAIRS = [
  ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET'],
  ['SMTP_USER', 'SMTP_PASSWORD'],
] as const;

export const envSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    SERVER_RUNTIME: z.enum(['bun', 'node']).optional(),
    HOST: z.string().min(1).optional(),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

    // Accounts (feature 003).
    /** Signs session cookies and tokens. At least 32 characters; a random value. */
    AUTH_SECRET: z.string().min(32),
    /** Origins allowed to send mutating requests: the web origin first, other clients' later. */
    ALLOWED_ORIGINS: allowedOrigins,
    /** A provider is offered only when both of its values are set. */
    GOOGLE_CLIENT_ID: optionalText,
    GOOGLE_CLIENT_SECRET: optionalText,
    DISCORD_CLIENT_ID: optionalText,
    DISCORD_CLIENT_SECRET: optionalText,
    SMTP_HOST: z.string().regex(/^\S+$/),
    SMTP_PORT: z.preprocess(emptyAsUnset, z.coerce.number().int().min(1).max(65535).default(587)),
    /** `true`: TLS from the first byte (port 465). `false`: plain, upgraded when the server offers it. */
    SMTP_SECURE: z.preprocess(
      emptyAsUnset,
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((value) => value === 'true'),
    ),
    SMTP_USER: optionalText,
    SMTP_PASSWORD: optionalText,
    MAIL_FROM: z.string().regex(MAIL_FROM_PATTERN),
    /** Years. Spec FR-030 is open; 16 until the owner decides (research R9). */
    MIN_ACCOUNT_AGE: z.preprocess(emptyAsUnset, z.coerce.number().int().min(1).max(120).default(16)),
    TERMS_VERSION: documentVersion,
    PRIVACY_VERSION: documentVersion,
  })
  .superRefine((env, ctx) => {
    for (const [first, second] of PAIRS) {
      const hasFirst = env[first] !== undefined;
      const hasSecond = env[second] !== undefined;
      if (hasFirst !== hasSecond) {
        ctx.addIssue({ code: 'custom', path: [hasFirst ? second : first], message: 'set both or neither' });
      }
    }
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
