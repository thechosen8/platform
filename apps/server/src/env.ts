import { isIP } from 'node:net';
import { z } from 'zod';

/** Compose passes an unset optional variable as an empty string; treat that as unset. */
const emptyAsUnset = (value: unknown): unknown => (value === '' ? undefined : value);

const optionalText = z.preprocess(emptyAsUnset, z.string().min(1).optional());

/** A whole number written in digits only: no sign, no `0x`, no exponent, no spaces. */
const digits = (min: number, max: number, fallback: number) =>
  z.preprocess(
    emptyAsUnset,
    z
      .string()
      .regex(/^[0-9]{1,6}$/)
      .default(String(fallback))
      .transform((value) => Number.parseInt(value, 10))
      .pipe(z.number().int().min(min).max(max)),
  );

/** Hosts for which plain http is allowed in ALLOWED_ORIGINS: this machine only. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * One entry of ALLOWED_ORIGINS: exactly what a browser sends in the `Origin` header for an https
 * page (scheme, host and a non-default port; lower case; no path, query, login or wildcard),
 * because the entries are compared with that header as plain strings. Plain http is accepted for
 * this machine only (development and tests).
 */
function isWebOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (value.includes('*') || url.origin !== value) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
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

/** Control characters, line separators and invisible format characters. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** One bare mailbox; the same rule as `isOneAddress` in packages/platform/src/mail/mailer.ts. */
const BARE_ADDRESS = /^[^\s@,;:<>()[\]"\\]+@[^\s@,;:<>()[\]"\\]+$/;
/** A display name: plain text without the characters that mean something in an address header. */
const DISPLAY_NAME = /^[^\s@,;:<>()[\]"\\](?:[^@,;:<>()[\]"\\]*[^\s@,;:<>()[\]"\\])?$/;

/** One sender: `address@host` or `Name <address@host>`, on one line, nothing else. */
function isMailFrom(value: string): boolean {
  if (UNPRINTABLE.test(value)) return false;
  const named = /^(.*) <([^<>]*)>$/.exec(value);
  if (named === null) return BARE_ADDRESS.test(value);
  return DISPLAY_NAME.test(named[1] ?? '') && BARE_ADDRESS.test(named[2] ?? '');
}

/** A host name (letters, digits, `-`, `_`, dots) or an IP address; never an address with a scheme, login, port or path. */
const HOST_LABEL = '[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?';
const HOST_NAME = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*$`);
function isHost(value: string): boolean {
  return isIP(value) !== 0 || (value.length <= 253 && HOST_NAME.test(value));
}

/** A secret left blank or copied from an example file is no secret. */
function isRealSecret(value: string): boolean {
  return value.trim().length > 0 && !/change-me/i.test(value);
}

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
    /**
     * Only `development` and `test`, written exactly so, allow the development mailer; anything
     * else, unset included, is treated as production (feature 003, T017).
     */
    NODE_ENV: optionalText,

    // Live play (feature 004).
    /**
     * Only `1` lets a room be made for a game registered for tools (the reference game). Set in
     * development and in tests; never on the real site (004 research R15).
     */
    ROOM_TOOL_GAMES: z.preprocess(emptyAsUnset, z.string().optional()).transform((value) => value === '1'),
    /** This process among the servers: a segment of the match socket's path and the room directory's value. */
    NODE_ID: z.preprocess(
      emptyAsUnset,
      z
        .string()
        .regex(/^[a-z0-9]{1,16}$/)
        .default('a'),
    ),

    // Accounts (feature 003).
    /** Signs session cookies and tokens. At least 32 characters; a random value. */
    AUTH_SECRET: z.string().min(32).refine(isRealSecret),
    /** Origins allowed to send mutating requests: the web origin first, other clients' later. */
    ALLOWED_ORIGINS: allowedOrigins,
    /** A provider is offered only when both of its values are set. */
    GOOGLE_CLIENT_ID: optionalText,
    GOOGLE_CLIENT_SECRET: optionalText,
    DISCORD_CLIENT_ID: optionalText,
    DISCORD_CLIENT_SECRET: optionalText,
    SMTP_HOST: z.string().refine(isHost),
    SMTP_PORT: digits(1, 65535, 587),
    /** `true`: TLS from the first byte (port 465). `false`: starts in clear and is upgraded with STARTTLS (see SMTP_REQUIRE_TLS). */
    SMTP_SECURE: z.preprocess(
      emptyAsUnset,
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((value) => value === 'true'),
    ),
    /**
     * `true` (default): a connection that starts in clear must be upgraded with STARTTLS before
     * anything is sent. `false`: for a mail server without TLS on the same machine or network
     * (the development Mailpit); refused together with a login.
     */
    SMTP_REQUIRE_TLS: z.preprocess(
      emptyAsUnset,
      z
        .enum(['true', 'false'])
        .default('true')
        .transform((value) => value === 'true'),
    ),
    SMTP_USER: optionalText,
    SMTP_PASSWORD: optionalText,
    MAIL_FROM: z.string().refine(isMailFrom),
    /** Years. Spec FR-030 is open; 16 until the owner decides (research R9). */
    MIN_ACCOUNT_AGE: digits(1, 120, 16),
    TERMS_VERSION: documentVersion,
    PRIVACY_VERSION: documentVersion,

    /** Where the backup service writes (feature 001, story 5); unset: no backup state on health. */
    BACKUP_DIR: optionalText,
  })
  .superRefine((env, ctx) => {
    if (!env.SMTP_REQUIRE_TLS && (env.SMTP_USER !== undefined || env.SMTP_PASSWORD !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['SMTP_REQUIRE_TLS'], message: 'a login is never sent without TLS' });
    }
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
