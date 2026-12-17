import { describe, expect, it } from 'vitest';
import type { SmtpTransport } from '../../src/mail/dev.ts';
import type { MailMessage } from '../../src/mail/mailer.ts';
import {
  createMailerForEnvironment,
  createSmtpMailer,
  MailDeliveryError,
  smtpTransportOptions,
  type SmtpMailerOptions,
  type SmtpTransportOptions,
} from '../../src/mail/smtp.ts';

const MESSAGE: MailMessage = {
  to: 'player@chosen8.example',
  subject: 'Fixture subject',
  text: 'Fixture text',
  html: '<p>Fixture HTML</p>',
};

const FIXTURE_PASSWORD = 'fixture-smtp-password';

const BASE: SmtpMailerOptions = {
  from: 'CHOSEN8 <no-reply@chosen8.example>',
  host: 'mail.chosen8.example',
  port: 587,
  secure: false,
  log: () => {},
};

function fakeTransport(result: 'ok' | Error) {
  const options: SmtpTransportOptions[] = [];
  const sent: unknown[] = [];
  const transport: SmtpTransport = {
    sendMail: async (mail) => {
      sent.push(mail);
      if (result !== 'ok') throw result;
      return {};
    },
  };
  return { options, sent, factory: (transportOptions: SmtpTransportOptions) => (options.push(transportOptions), transport) };
}

describe('smtpTransportOptions: the connection is encrypted before a login is sent (T017)', () => {
  it('with a login on a STARTTLS port: the upgrade is required, not merely used when offered', () => {
    const options = smtpTransportOptions({ ...BASE, user: 'mailer', password: FIXTURE_PASSWORD });
    expect(options.secure).toBe(false);
    expect(options.requireTLS).toBe(true);
    expect(options.auth).toEqual({ user: 'mailer', pass: FIXTURE_PASSWORD });
    expect('ignoreTLS' in options).toBe(false);
  });

  it('with a login and SMTP_SECURE: TLS from the first byte', () => {
    const options = smtpTransportOptions({ ...BASE, port: 465, secure: true, user: 'mailer', password: FIXTURE_PASSWORD });
    expect(options.secure).toBe(true);
    expect(options.auth).toEqual({ user: 'mailer', pass: FIXTURE_PASSWORD });
  });

  it('without a login: no credentials, and the upgrade is still required, so a mail with a link does not go out in clear', () => {
    const options = smtpTransportOptions(BASE);
    expect(options.secure).toBe(false);
    expect('auth' in options).toBe(false);
    expect(options.requireTLS).toBe(true);
    expect(smtpTransportOptions({ ...BASE, requireTls: true }).requireTLS).toBe(true);
    expect('ignoreTLS' in options).toBe(false);
  });

  it('only requireTls: false lets a connection without a login stay in clear (the local Mailpit)', () => {
    const options = smtpTransportOptions({ ...BASE, requireTls: false });
    expect(options.secure).toBe(false);
    expect('requireTLS' in options).toBe(false);
    expect('auth' in options).toBe(false);
    expect('ignoreTLS' in options).toBe(false);
  });

  it('refuses requireTls: false together with a login, whatever else is set', () => {
    expect(() => smtpTransportOptions({ ...BASE, requireTls: false, user: 'mailer', password: FIXTURE_PASSWORD })).toThrow(RangeError);
    expect(() => smtpTransportOptions({ ...BASE, secure: true, requireTls: false, user: 'mailer', password: FIXTURE_PASSWORD })).toThrow(RangeError);
    expect(() => createMailerForEnvironment({ ...BASE, nodeEnv: 'development', requireTls: false, user: 'mailer', password: FIXTURE_PASSWORD })).toThrow(RangeError);
  });

  it('never switches certificate checking off, and does not accept TLS older than 1.2', () => {
    for (const options of [
      smtpTransportOptions(BASE),
      smtpTransportOptions({ ...BASE, secure: true, user: 'mailer', password: FIXTURE_PASSWORD }),
      smtpTransportOptions({ ...BASE, trustedCertificate: 'fixture-pem' }),
    ]) {
      expect(options.tls.rejectUnauthorized).toBe(true);
      expect(options.tls.minVersion).toBe('TLSv1.2');
    }
    expect(smtpTransportOptions({ ...BASE, trustedCertificate: 'fixture-pem' }).tls.ca).toBe('fixture-pem');
  });

  it('refuses half a login, which would otherwise be sent as no login at all', () => {
    expect(() => smtpTransportOptions({ ...BASE, user: 'mailer' })).toThrow(RangeError);
    expect(() => smtpTransportOptions({ ...BASE, password: FIXTURE_PASSWORD })).toThrow(RangeError);
  });

  it('keeps the mail library from reading files or fetching addresses named in a message', () => {
    const options = smtpTransportOptions(BASE);
    expect(options.disableFileAccess).toBe(true);
    expect(options.disableUrlAccess).toBe(true);
  });
});

describe('createSmtpMailer', () => {
  it('sends to one address as an object, from the configured sender', async () => {
    const fake = fakeTransport('ok');
    await createSmtpMailer(BASE, fake.factory).send(MESSAGE);
    expect(fake.sent).toEqual([
      { from: BASE.from, to: { name: '', address: MESSAGE.to }, subject: MESSAGE.subject, text: MESSAGE.text, html: MESSAGE.html },
    ]);
  });

  it('refuses a recipient that is more than one address before anything reaches the mail library', async () => {
    const fake = fakeTransport('ok');
    const mailer = createSmtpMailer(BASE, fake.factory);
    await expect(mailer.send({ ...MESSAGE, to: 'a@chosen8.example, b@chosen8.example' })).rejects.toThrow(RangeError);
    expect(fake.sent).toEqual([]);
  });

  it('logs a failed delivery as one line and rejects, so the player can ask again (FR-031)', async () => {
    const lines: string[] = [];
    const failure = Object.assign(new Error('Invalid login: 535 denied'), { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' });
    const fake = fakeTransport(failure);
    const mailer = createSmtpMailer({ ...BASE, user: 'mailer', password: FIXTURE_PASSWORD, log: (line) => lines.push(line) }, fake.factory);

    const attempt = mailer.send(MESSAGE);
    await expect(attempt).rejects.toBeInstanceOf(MailDeliveryError);
    await attempt.catch((err: unknown) => expect((err as MailDeliveryError).code).toBe('EAUTH'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({ level: 'error', msg: 'mail_delivery_failed', code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' });
  });

  it('puts no login, recipient or message text into the log line or the error', async () => {
    const lines: string[] = [];
    const failure = Object.assign(new Error(`rejected ${MESSAGE.to} with ${FIXTURE_PASSWORD} for mailer`), {
      code: 'EENVELOPE',
      response: `550 no such user ${MESSAGE.to}`,
    });
    const mailer = createSmtpMailer({ ...BASE, user: 'mailer', password: FIXTURE_PASSWORD, log: (line) => lines.push(line) }, fakeTransport(failure).factory);
    const err = (await mailer.send(MESSAGE).then(() => new Error('was delivered'), (caught: unknown) => caught)) as Error;
    const text = `${lines.join('\n')}\n${String(err)}\n${err.stack ?? ''}\n${JSON.stringify(err)}`;
    for (const secret of [FIXTURE_PASSWORD, MESSAGE.to, MESSAGE.text, 'Fixture HTML']) expect(text).not.toContain(secret);
    expect((err as { cause?: unknown }).cause).toBeUndefined();
  });

  it('logs a failure that has no code as unknown', async () => {
    const lines: string[] = [];
    const mailer = createSmtpMailer({ ...BASE, log: (line) => lines.push(line) }, fakeTransport(new Error('odd')).factory);
    await expect(mailer.send(MESSAGE)).rejects.toBeInstanceOf(MailDeliveryError);
    expect(JSON.parse(lines[0] ?? '')).toEqual({ level: 'error', msg: 'mail_delivery_failed', code: 'unknown' });
  });
});

describe('createMailerForEnvironment: which mailer runs', () => {
  const settings = { ...BASE, host: '127.0.0.1', port: 1025 };

  it('never selects the development mailer in production, whatever the other settings', () => {
    expect(createMailerForEnvironment({ ...settings, nodeEnv: 'production' }).kind).toBe('smtp');
    expect(createMailerForEnvironment({ ...settings, nodeEnv: 'production', host: 'mailpit' }).kind).toBe('smtp');
  });

  it('treats an unset or unknown environment as production', () => {
    for (const nodeEnv of [undefined, '', 'prod', 'staging', 'Production', 'DEVELOPMENT', ' development']) {
      expect(createMailerForEnvironment({ ...settings, nodeEnv }).kind, String(nodeEnv)).toBe('smtp');
    }
  });

  it('selects the development mailer only for development or test, without a login and without TLS', () => {
    expect(createMailerForEnvironment({ ...settings, nodeEnv: 'development' }).kind).toBe('development');
    expect(createMailerForEnvironment({ ...settings, nodeEnv: 'test' }).kind).toBe('development');
  });

  it('uses the SMTP mailer in development as soon as a login or TLS is configured, so a login never goes out in clear', () => {
    expect(createMailerForEnvironment({ ...settings, nodeEnv: 'development', user: 'mailer', password: FIXTURE_PASSWORD }).kind).toBe('smtp');
    expect(createMailerForEnvironment({ ...settings, nodeEnv: 'test', secure: true }).kind).toBe('smtp');
  });
});
