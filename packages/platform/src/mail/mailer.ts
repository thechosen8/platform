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

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const ONE_ADDRESS = /^[^\s,;]+@[^\s,;]+$/;

/**
 * Refuses a message whose recipient is not a single address or whose recipient or subject contains
 * a line break, before it reaches any mail library. Every implementation calls this first.
 */
export function assertSendable(message: MailMessage): void {
  if (CONTROL.test(message.to) || !ONE_ADDRESS.test(message.to)) {
    throw new RangeError('mail: the recipient must be one address on one line');
  }
  if (CONTROL.test(message.subject) || message.subject.length === 0) {
    throw new RangeError('mail: the subject must be one line');
  }
}

/** A mailer that keeps messages in memory instead of sending them. For tests. */
export interface RecordingMailer extends Mailer {
  readonly sent: readonly MailMessage[];
}

export function createRecordingMailer(): RecordingMailer {
  const sent: MailMessage[] = [];
  return {
    sent,
    send: async (message) => {
      assertSendable(message);
      sent.push({ ...message });
    },
  };
}
