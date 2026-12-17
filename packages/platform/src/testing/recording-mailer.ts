import { assertSendable, type Mailer, type MailMessage } from '../mail/mailer.ts';

/** A mailer that keeps messages in memory instead of sending them. */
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
