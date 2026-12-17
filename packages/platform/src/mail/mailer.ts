/** One message to one recipient. The sender is the mailer's own setting. */
export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/**
 * Sends transactional mail (research R5). `send` resolves when the mail server has accepted the
 * message and rejects otherwise; the caller logs the failure and lets the player ask again
 * (spec FR-031).
 */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** Control characters, line and paragraph separators, and invisible format characters (bidi overrides, zero-width). */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * A bare mailbox: one `@` with something on each side, and none of the characters that let an
 * address header carry more than that (spaces, `,` `;` lists, `<…>` routes and display names,
 * `(…)` comments, `"…"` quoted parts, `:` groups, `\` escapes, `[…]` literals).
 */
const BARE_ADDRESS = /^[^\s@,;:<>()[\]"\\]+@[^\s@,;:<>()[\]"\\]+$/;

/** True for exactly one bare address on one line: what a mail may be sent to or written about. */
export function isOneAddress(value: unknown): value is string {
  return typeof value === 'string' && !UNPRINTABLE.test(value) && BARE_ADDRESS.test(value);
}

/**
 * Refuses a message whose recipient is not one bare address, or whose subject is empty or
 * contains a line break or an invisible character, before it reaches any mail library. Every
 * implementation calls this first.
 */
export function assertSendable(message: MailMessage): void {
  if (!isOneAddress(message.to)) {
    throw new RangeError('mail: the recipient must be one bare address');
  }
  if (typeof message.subject !== 'string' || message.subject.length === 0 || UNPRINTABLE.test(message.subject)) {
    throw new RangeError('mail: the subject must be one line of visible text');
  }
}
