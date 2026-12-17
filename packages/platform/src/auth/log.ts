/** Writes one line to the server's log. */
export type LogLine = (line: string) => void;

const MAX_TEXT = 300;

function errorSummary(value: unknown): { name: string; code?: string } | undefined {
  if (!(value instanceof Error)) return undefined;
  const code = (value as { code?: unknown }).code;
  return { name: value.name, ...(typeof code === 'string' ? { code } : {}) };
}

/**
 * The authentication library's logger, reduced to what is safe to keep: the level, the library's
 * own message text, and for each error its name and code. The other arguments are dropped, and so
 * are an error's message and stack: the library passes request data, users and database errors
 * there, which can hold an email address, a token or a password hash.
 */
export function createLibraryLogger(log: LogLine) {
  return {
    level: 'warn' as const,
    disableColors: true,
    log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, ...args: unknown[]): void => {
      const errors = args.map(errorSummary).filter((entry) => entry !== undefined);
      log(
        JSON.stringify({
          level,
          msg: 'auth_library',
          text: String(message).slice(0, MAX_TEXT),
          ...(errors.length > 0 ? { errors } : {}),
        }),
      );
    },
  };
}
