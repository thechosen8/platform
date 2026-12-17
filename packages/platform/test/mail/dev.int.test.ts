import { describe, expect, it } from 'vitest';
import { createDevMailer } from '../../src/mail/dev.ts';
import { verifyEmailMail } from '../../src/mail/templates.ts';

// Runs only against a Mailpit that is already up (deploy/compose.dev.yaml, or a scratch container):
//   MAILPIT_SMTP_PORT=1025 MAILPIT_API_URL=http://127.0.0.1:8025 bun run --filter @chosen8/platform test
const smtpPort = Number(process.env['MAILPIT_SMTP_PORT'] ?? '');
const apiUrl = process.env['MAILPIT_API_URL'];
const hasMailpit = Number.isInteger(smtpPort) && smtpPort > 0 && apiUrl !== undefined && apiUrl.length > 0;

interface MailpitMessage {
  readonly ID: string;
  readonly Subject: string;
  readonly To: ReadonlyArray<{ readonly Address: string }>;
  readonly From: { readonly Address: string };
}

describe.skipIf(!hasMailpit)('development mailer against Mailpit', () => {
  it('delivers a verification mail whose handle contains markup, with both parts, escaped', async () => {
    const recipient = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}@chosen8.example`;
    const content = verifyEmailMail({
      handle: '<b>lumen</b>',
      verifyUrl: 'https://play.chosen8.example/verify/fixture-token',
    });
    const mailer = createDevMailer({ from: 'CHOSEN8 <no-reply@chosen8.example>', port: smtpPort });
    await mailer.send({ to: recipient, ...content });

    const search = await fetch(`${apiUrl}/api/v1/search?query=${encodeURIComponent(`to:${recipient}`)}`);
    const found = ((await search.json()) as { messages: MailpitMessage[] }).messages;
    expect(found).toHaveLength(1);
    const summary = found[0];
    expect(summary?.Subject).toBe(content.subject);
    expect(summary?.From.Address).toBe('no-reply@chosen8.example');

    const full = (await (await fetch(`${apiUrl}/api/v1/message/${summary?.ID}`)).json()) as { Text: string; HTML: string };
    expect(full.Text).toContain('https://play.chosen8.example/verify/fixture-token');
    expect(full.HTML).toContain('&lt;b&gt;lumen&lt;/b&gt;');
    expect(full.HTML).not.toContain('<b>lumen</b>');

    await fetch(`${apiUrl}/api/v1/messages`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ IDs: [summary?.ID] }),
    });
  });
});
