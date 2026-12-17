// Run by smtp.wire.test.ts and smtp.int.test.ts under Node and under Bun: sends one message with
// the SMTP mailer and prints the outcome as one JSON line. The settings come from SMTP_PROBE, so
// nothing secret is on the command line.
import { createSmtpMailer, MailDeliveryError, type SmtpMailerOptions } from '../../src/mail/smtp.ts';

interface ProbeInput {
  readonly options: Omit<SmtpMailerOptions, 'log'>;
  readonly to: string;
  readonly subject: string;
}

const input = JSON.parse(process.env['SMTP_PROBE'] ?? '{}') as ProbeInput;
const logs: string[] = [];
const mailer = createSmtpMailer({ ...input.options, log: (line) => logs.push(line) });

const runtime = typeof (process.versions as Record<string, string | undefined>)['bun'] === 'string' ? 'bun' : 'node';
let outcome: { ok: boolean; code?: string };
try {
  await mailer.send({ to: input.to, subject: input.subject, text: 'Probe text', html: '<p>Probe HTML</p>' });
  outcome = { ok: true };
} catch (err) {
  outcome = { ok: false, code: err instanceof MailDeliveryError ? err.code : 'not-a-delivery-error' };
}
console.log(JSON.stringify({ runtime, ...outcome, logs }));
process.exit(0);
